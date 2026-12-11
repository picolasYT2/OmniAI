"""Serve only routes used by OmniAI and require an explicit backend secret."""
import logging
import os
from secrets import compare_digest

from starlette.datastructures import Headers

from starlette.responses import JSONResponse

api_key = os.environ.get("DUCKAI_API_KEY", "").strip()
if not api_key:
    raise RuntimeError("DUCKAI_API_KEY must be configured")

from main import app as duckapi, get_catalog

# The upstream chat route logs a snippet of the prompt at INFO.
logging.getLogger().setLevel(logging.WARNING)
for name in list(logging.Logger.manager.loggerDict):
    if name not in {"uvicorn", "uvicorn.error", "uvicorn.access"}:
        logging.getLogger(name).setLevel(logging.WARNING)


async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        await duckapi(scope, receive, send)
        return
    if scope["type"] != "http":
        return
    if (scope["method"], scope["path"]) not in {
        ("GET", "/health"),
        ("GET", "/v1/models"),
        ("POST", "/v1/chat/completions"),
    }:
        await JSONResponse({"error": "Not found"}, status_code=404)(scope, receive, send)
        return
    if scope["path"] == "/v1/models":
        authorization = Headers(scope=scope).get("authorization", "")
        if not compare_digest(authorization.encode(), f"Bearer {api_key}".encode()):
            await JSONResponse({"error": "Unauthorized"}, status_code=401)(scope, receive, send)
            return
        if not await get_catalog():
            await JSONResponse({"error": {"code": "duck_catalog_unavailable"}}, status_code=503)(
                scope, receive, send
            )
            return
    await duckapi(scope, receive, send)
