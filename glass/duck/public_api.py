"""Expose the authenticated DuckAI relay and its current public model catalog."""
import asyncio
import json
import logging
import os
import time
from pathlib import Path
from secrets import compare_digest
from urllib.error import URLError
from urllib.request import Request, urlopen

from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

api_key = os.environ.get("DUCKAI_API_KEY", "").strip()
if not api_key:
    raise RuntimeError("DUCKAI_API_KEY must be configured")

import main as upstream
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
    # Free Render instances cannot retain an independent Chrome process per model.
    for previous in tuple(upstream._sessions):
        if previous != model:
            await upstream._sessions.pop(previous).close()
    return await get_upstream_session(model)


upstream.get_session = get_session


def public_catalog():
    for host in ("duckduckgo.com", "improving.duckduckgo.com"):
        request = Request(f"https://{host}/duckchat/v1/models", headers={"Accept": "application/json"})
        try:
            with urlopen(request, timeout=6) as response:
                data = json.loads(response.read(256_000))
            if isinstance(data, dict) and data.get("models"):
                return data["models"]
        except (URLError, TimeoutError, ValueError):
            continue
    return []


async def current_catalog():
    global last_catalog, catalog_expiry, catalog_live
    async with catalog_lock:
        if time.monotonic() < catalog_expiry:
            return last_catalog, catalog_live
        catalog = await upstream.get_catalog() or await asyncio.to_thread(public_catalog)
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
    return JSONResponse({"error": {"code": code}}, status_code=exc.status_code)


upstream.app.add_exception_handler(HTTPException, relay_http_error)


async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        await upstream.app(scope, receive, send)
        return
    if scope["type"] != "http":
        return
    endpoint = (scope["method"], scope["path"])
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
