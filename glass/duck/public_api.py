"""Serve only routes used by OmniAI and require an explicit backend secret."""
import logging
import os

from starlette.responses import JSONResponse

if not os.environ.get("DUCKAI_API_KEY"):
    raise RuntimeError("DUCKAI_API_KEY must be configured")

from main import app as duckapi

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
    await duckapi(scope, receive, send)
