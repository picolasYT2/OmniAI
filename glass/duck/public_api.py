"""Expose the authenticated DuckAI relay and its current public model catalog."""
import asyncio
import json
import logging
import os
from secrets import compare_digest
from urllib.error import URLError
from urllib.request import Request, urlopen

from starlette.datastructures import Headers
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


async def get_session(model):
    # Free Render instances cannot retain an independent Chrome process per model.
    for previous in tuple(upstream._sessions):
        if previous != model:
            await upstream._sessions.pop(previous).close()
    return await get_upstream_session(model)


upstream.get_session = get_session


def public_catalog():
    request = Request("https://duckduckgo.com/duckchat/v1/models", headers={"Accept": "application/json"})
    with urlopen(request, timeout=12) as response:
        data = json.loads(response.read(256_000))
    return data.get("models") or []


async def current_catalog():
    catalog = await upstream.get_catalog()
    if not catalog:
        try:
            catalog = await asyncio.to_thread(public_catalog)
        except (URLError, TimeoutError, ValueError):
            return []
    note_live_models(catalog)
    data = []
    for model in catalog:
        model_id = model.get("id")
        if not isinstance(model_id, str):
            continue
        tiers = model.get("accessTier") or []
        access = next((tier for tier in ("free", "plus", "pro") if tier in tiers), "restricted")
        data.append({"id": model_id, "display_name": model.get("name") or model_id, "access": access})
    return data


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
        data = await current_catalog()
        if not data:
            await JSONResponse({"error": {"code": "duck_catalog_unavailable"}}, status_code=503)(
                scope, receive, send
            )
        else:
            await JSONResponse({"object": "list", "data": data})(scope, receive, send)
        return
    async with chat_lock:
        await upstream.app(scope, receive, send)
