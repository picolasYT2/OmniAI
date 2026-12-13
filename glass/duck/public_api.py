"""Expose the authenticated DuckAI relay and its current public model catalog."""
import asyncio
import json
import logging
import os
import time
from pathlib import Path
from secrets import compare_digest
from urllib.request import Request, urlopen

from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

api_key = os.environ.get("DUCKAI_API_KEY", "").strip()
if not api_key:
    raise RuntimeError("DUCKAI_API_KEY must be configured")

# Upstream still defaults to the retired gpt-5.6-luna at startup.
os.environ.setdefault("DUCKAI_MODEL", "gpt-6-luna")
import main as upstream
import duckai
from duckai import note_live_models

# The upstream chat route logs a snippet of the prompt at INFO.
logging.getLogger().setLevel(logging.WARNING)
for name in list(logging.Logger.manager.loggerDict):
    if name not in {"uvicorn", "uvicorn.error", "uvicorn.access"}:
        logging.getLogger(name).setLevel(logging.WARNING)

chat_lock = asyncio.Lock()
get_upstream_session = upstream.get_session
catalog_lock = asyncio.Lock()
last_catalog = [
    {"id": model["id"], "display_name": model["name"], "access": model["access"]}
    for model in json.loads(Path(__file__).with_name("duck-models.json").read_text())
]
catalog_expiry = 0
catalog_live = False
note_live_models(last_catalog)


async def get_session(model):
    if model not in {m["id"] for m in last_catalog if m["access"] == "free"}:
        raise HTTPException(status_code=403, detail="Unavailable model")
    # Free Render instances cannot retain an independent Chrome process per model.
    for previous in tuple(upstream._sessions):
        if previous != model:
            await upstream._sessions.pop(previous).close()
    return await get_upstream_session(model)


upstream.get_session = get_session


log = logging.getLogger(__name__)
CHAT_URLS = ("https://duck.ai/", "https://duckduckgo.com/?q=Duck.ai&ia=chat")
catalog_hosts = ("duck.ai", "duckduckgo.com", "improving.duckduckgo.com")
last_working = CHAT_URLS[0]
retry_at = 0
last_chat = {"status": "untested", "checked_at": None}


async def open_chat(self):
    # Retry only page navigation, never a submitted message.
    global last_working, retry_at
    if time.monotonic() < retry_at:
        raise duckai.DuckAIError("Page.goto temporarily unavailable")
    await self._ensure_ready()
    for url in sorted(CHAT_URLS, key=lambda item: item != last_working):
        page = await self.ctx.new_page()
        try:
            response = await page.goto(url, wait_until="domcontentloaded", timeout=18000)
            if not response or not response.ok:
                log.warning("Chat navigation %s HTTP %s", url, response.status if response else 0)
                if response and response.status in (401, 403, 429):
                    raise duckai.DuckAIError("ERR_CHALLENGE")
                continue
            self._page_opened_at = asyncio.get_running_loop().time()
            await self._wait_warm(page)
            if not await page.query_selector("textarea"):
                log.warning("Chat composer unavailable on %s", url)
                continue
            last_working = url
            self.page = page
            self._last_prompt = None
            return page
        except duckai.DuckAIError:
            raise
        except Exception as exc:
            log.warning("Chat navigation %s failed (%s)", url, type(exc).__name__)
        finally:
            if self.page is not page:
                await page.close()
    retry_at = time.monotonic() + 15
    raise duckai.DuckAIError("Page.goto failed on both chat pages")


async def strict_stream(self, prompt, timeout=120, rewrite=None):
    # The pinned upstream retries rejected rewrites using the default model.
    # Fail closed instead and verify the model was set before returning text.
    async with self._lock:
        if not rewrite or rewrite.get("model") != self.model:
            raise duckai.DuckAIError("missing model selection")
        seen = False
        try:
            async for event in self._iter_events(prompt, timeout, rewrite):
                if event.get("model") and event["model"] != self.model:
                    raise duckai.DuckAIError("model mismatch")
                if event.get("message"):
                    if not seen and not await self.page.evaluate("() => window.__duckai.rewriteApplied"):
                        raise duckai.DuckAIError("model selection failed")
                    seen = seen or bool(event["message"].strip())
                    yield event["message"]
        except duckai._RewriteRejected as exc:
            raise duckai.DuckAIError("ERR_CHALLENGE") from exc
        finally:
            duckai._REWRITE_OK = True
        if not seen:
            raise duckai.DuckAIError("empty reply")
        last_chat.update(status="ok", checked_at=int(time.time()))


duckai._BrowserSession._open_warmed_page = open_chat
duckai._BrowserSession.send_stream_ui = strict_stream


def fetch_catalog(host):
    request = Request(f"https://{host}/duckchat/v1/models", headers={"Accept": "application/json"})
    try:
        with urlopen(request, timeout=5) as response:
            data = json.loads(response.read(256_000))
        if isinstance(data, dict) and isinstance(data.get("models"), list):
            return data["models"]
    except (OSError, ValueError) as exc:
        log.warning("Catalog %s failed (%s)", host, type(getattr(exc, "reason", exc)).__name__)
    return []


async def public_catalog():
    tasks = [asyncio.create_task(asyncio.to_thread(fetch_catalog, h)) for h in catalog_hosts]
    try:
        for result in asyncio.as_completed(tasks):
            models = await result
            if models:
                return models
        return []
    finally:
        for task in tasks:
            task.cancel()


async def current_catalog():
    global last_catalog, catalog_expiry, catalog_live
    async with catalog_lock:
        if time.monotonic() < catalog_expiry:
            return last_catalog, catalog_live
        catalog = await public_catalog()
        data = []
        for model in catalog:
            if not isinstance(model, dict) or not isinstance(model.get("id"), str):
                continue
            model_id = model["id"]
            tiers = model.get("accessTier") or []
            access = next((tier for tier in ("free", "plus", "pro") if tier in tiers), "restricted")
            data.append({"id": model_id, "display_name": model.get("name") or model_id, "access": access})
        if data:
            last_catalog = data
            note_live_models(last_catalog)
        catalog_live = bool(data)
        catalog_expiry = time.monotonic() + (120 if catalog_live else 90)
        return last_catalog, catalog_live


async def relay_http_error(request, exc):
    detail = str(exc.detail)
    code = "duck_response_failed"
    if exc.status_code == 502:
        if "Page.goto" in detail or "net::ERR_" in detail:
            code = "duck_connection_failed"
        elif "timed out" in detail.casefold():
            code = "duck_generation_timeout"
        elif "ERR_CHALLENGE" in detail:
            code = "duck_access_restricted"
        logging.getLogger(__name__).warning("Duck.ai chat failed: %s", code)
    if exc.status_code >= 500 or exc.status_code == 429:
        last_chat.update(status=code if exc.status_code != 429 else "rate_limited", checked_at=int(time.time()))
    return JSONResponse({"error": {"code": code}}, status_code=exc.status_code)


upstream.app.add_exception_handler(HTTPException, relay_http_error)


async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        await upstream.app(scope, receive, send)
        return
    if scope["type"] != "http":
        return
    endpoint = (scope["method"], scope["path"])
    if endpoint in {("GET", "/"), ("HEAD", "/")}:
        await JSONResponse({"service": "omniai-glass-duck", "last_chat": last_chat,
                            "catalog": "live" if catalog_live and time.monotonic() < catalog_expiry else "cached"},
                           headers={"Cache-Control": "no-store"})(scope, receive, send)
        return
    if endpoint == ("GET", "/health"):
        await upstream.app(scope, receive, send)
        return
    if endpoint not in {("GET", "/v1/models"), ("POST", "/v1/chat/completions")}:
        await JSONResponse({"error": "Not found"}, status_code=404)(scope, receive, send)
        return
    authorization = Headers(scope=scope).get("authorization", "")
    if not compare_digest(authorization.encode(), f"Bearer {api_key}".encode()):
        await JSONResponse({"error": "Unauthorized"}, status_code=401)(scope, receive, send)
        return
    if endpoint == ("GET", "/v1/models"):
        data, live = await current_catalog()
        await JSONResponse({"object": "list", "data": data, "live": live})(scope, receive, send)
        return
    async with chat_lock:
        await upstream.app(scope, receive, send)
