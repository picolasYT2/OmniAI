import ipaddress
import json
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from providers import Gateway, ProviderError, providers
from store import CHAT_DAILY, IP_DAILY, ISSUE_DAILY, KEY_DAILY, Store


class APIError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


def day_number():
    return int(time.time()) // 86400


def client_address(request):
    peer = request.client.host if request.client else ""
    raw = peer
    if os.getenv("RENDER") == "true" and request.headers.get("rndr-id"):
        raw = request.headers.get("true-client-ip", "")
    try:
        address = ipaddress.ip_address(raw)
        return str(getattr(address, "ipv4_mapped", None) or address)
    except ValueError:
        return "unknown"


@asynccontextmanager
async def lifespan(app):
    async with httpx.AsyncClient(timeout=httpx.Timeout(90, connect=8), trust_env=False) as client:
        app.state.gateway = Gateway(client)
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
store = Store()
catalog = providers()
model_aliases = {"claude-haiku": "claude", "claude-haiku-5.5": "claude"}
http_routes = {
    "/v1/models", "/v1/chat/completions", "/api/chat", "/api/keys", "/api/status", "/api/duck/models"
}


def error_response(exc):
    return JSONResponse(
        {"error": {"message": str(exc), "type": exc.code, "code": exc.code}},
        status_code=exc.status,
    )


@app.exception_handler(APIError)
@app.exception_handler(ProviderError)
async def application_error(request, exc):
    return error_response(exc)


@app.middleware("http")
async def limit_requests(request, call_next):
    headers = {}
    if request.url.path in http_routes:
        request.state.day = day_number()
        request.state.ip = store.ip_digest(client_address(request))
        try:
            remaining = await run_in_threadpool(store.charge_ip, request.state.ip, request.state.day)
        except Exception as exc:
            print(f"Storage error: {type(exc).__name__}", flush=True)
            remaining = -1
        if remaining == -1:
            response = error_response(APIError(503, "storage_unavailable", "El almacén de cuotas no está disponible."))
        elif remaining is None:
            response = error_response(APIError(429, "ip_limit", "Esta IP alcanzó las 5000 solicitudes del día."))
        else:
            headers["X-IP-RateLimit-Remaining"] = str(remaining)
            response = await call_next(request)
        headers["Cache-Control"] = "no-store"
        headers["X-IP-RateLimit-Limit"] = str(IP_DAILY)
        headers["X-RateLimit-Reset"] = str((request.state.day + 1) * 86400)
        if response.status_code == 429 and getattr(request.state, "local_limit", remaining is None):
            headers["Retry-After"] = str(max(1, (request.state.day + 1) * 86400 - int(time.time())))
    else:
        response = await call_next(request)
    response.headers.update(headers)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self'; "
        "img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    )
    return response


@app.get("/healthz")
async def health():
    return {"status": "ok"}


@app.get("/api/status")
async def status(request: Request):
    gateway = request.app.state.gateway
    return {"models": [gateway.describe(provider) for provider in catalog.values()],
            "limits": {"ip": IP_DAILY, "key": KEY_DAILY, "chat": CHAT_DAILY, "issuance": ISSUE_DAILY}}


@app.get("/api/duck/models")
async def duck_models(request: Request):
    gateway = request.app.state.gateway
    entries, error = await gateway.duck_catalog(catalog["claude"])
    models = []
    for entry in entries:
        provider = gateway.duck_provider(catalog["claude"], entry)
        state = gateway.describe(provider)
        if entry["access"] != "free":
            state.update(status="duck_subscription_required", detail="Requiere un plan de Duck.ai.")
        models.append({**state, "access": entry["access"]})
    return {"models": models, "live": error is None, "error": str(error) if error else None}


def bearer(request):
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer":
        return ""
    return token


async def storage(function, *arguments):
    try:
        return await run_in_threadpool(function, *arguments)
    except Exception as exc:
        print(f"Storage error: {type(exc).__name__}", flush=True)
        raise APIError(503, "storage_unavailable", "El almacén de cuotas no está disponible.") from exc


async def require_key(request):
    key = await storage(store.authenticate, bearer(request))
    if not key:
        raise APIError(401, "invalid_api_key", "Enviá una clave API válida en Authorization: Bearer.")
    return key


@app.post("/api/keys", status_code=201)
async def issue_key(request: Request):
    token = await storage(store.issue_key, request.state.ip, request.state.day)
    if not token:
        request.state.local_limit = True
        raise APIError(429, "key_creation_limit", "Esta IP alcanzó el límite diario de creación de claves.")
    return {"key": token, "daily_quota": KEY_DAILY, "base_url": "/v1"}


@app.get("/v1/models")
async def list_models(request: Request):
    await require_key(request)
    gateway = request.app.state.gateway
    entries, error = await gateway.duck_catalog(catalog["claude"])
    available = list(catalog.values())
    if error is None:
        available.extend(gateway.duck_provider(catalog["claude"], entry)
                         for entry in entries if entry["access"] == "free")
    return {"object": "list", "data": [
        {"id": provider.id, "object": "model", "created": 0, "owned_by": provider.owner}
        for provider in available
    ]}


async def read_chat(request):
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > 80_000:
            raise APIError(413, "request_too_large", "El cuerpo supera los 80 KB.")
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError) as exc:
        raise APIError(400, "invalid_json", "Enviá un cuerpo JSON válido.") from exc
    if not isinstance(body, dict) or not isinstance(body.get("model"), str):
        raise APIError(400, "invalid_request", "Indicá el identificador de un modelo.")
    model = body["model"]
    provider = catalog.get(model_aliases.get(model, model))
    if provider is None and model.startswith("duck/"):
        gateway = request.app.state.gateway
        entries, error = await gateway.duck_catalog(catalog["claude"])
        if error:
            raise error
        entry = next((entry for entry in entries if entry["id"] == model[5:]), None)
        if entry and entry["access"] != "free":
            raise APIError(403, "duck_subscription_required", "Este modelo requiere una suscripción de Duck.ai.")
        if entry:
            provider = gateway.duck_provider(catalog["claude"], entry)
    if provider is None:
        raise APIError(404, "model_not_found", "Ese modelo no está en el catálogo de OmniAI.")
    messages = body.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= 40:
        raise APIError(400, "invalid_messages", "Enviá entre 1 y 40 mensajes de texto.")
    clean = []
    for message in messages:
        if (not isinstance(message, dict) or message.get("role") not in ("user", "system", "assistant", "developer")
                or not isinstance(message.get("content"), str)):
            raise APIError(400, "invalid_messages", "Cada mensaje necesita un rol válido y contenido de texto.")
        role = "system" if message["role"] == "developer" else message["role"]
        clean.append({"role": role, "content": message["content"]})
    if not any(m["role"] == "user" and m["content"].strip() for m in clean):
        raise APIError(400, "invalid_messages", "Agregá al menos un mensaje de usuario con texto.")
    stream = body.get("stream", False)
    max_tokens = body.get("max_completion_tokens", body.get("max_tokens", 1024))
    if type(stream) is not bool or type(max_tokens) is not int or not 1 <= max_tokens <= 4096:
        raise APIError(400, "invalid_options", "Usá stream booleano y un límite de entre 1 y 4096 tokens.")
    if body.get("n", 1) != 1 or body.get("tools") or body.get("response_format"):
        raise APIError(400, "unsupported_options", "La API ofrece una respuesta de chat de texto por solicitud.")
    options = body.get("stream_options") or {}
    if not isinstance(options, dict):
        raise APIError(400, "invalid_options", "stream_options debe ser un objeto.")
    return provider, {"messages": clean, "max_tokens": max_tokens}, stream, options.get("include_usage") is True


def sse(result, content, include_usage):
    chunk = {key: result[key] for key in ("id", "created", "model")}
    chunk["object"] = "chat.completion.chunk"
    for delta, finish in [({"role": "assistant", "content": content}, None),
                          ({}, result["choices"][0]["finish_reason"])]:
        frame = {**chunk, "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if include_usage:
            frame["usage"] = None
        yield f"data: {json.dumps(frame, ensure_ascii=False)}\n\n"
    if include_usage and "usage" in result:
        yield f'data: {json.dumps({**chunk, "choices": [], "usage": result["usage"]})}\n\n'
    yield "data: [DONE]\n\n"


@app.post("/api/chat")
@app.post("/v1/chat/completions")
async def complete(request: Request):
    key = await require_key(request) if request.url.path.startswith("/v1") else None
    provider, payload, stream, include_usage = await read_chat(request)
    gateway = request.app.state.gateway
    if not provider.base:
        raise ProviderError("Falta conectar el servicio backend.", "provider_unconfigured", 503)
    remaining = await storage(store.charge_chat, request.state.ip, request.state.day, key)
    if remaining is None:
        request.state.local_limit = True
        raise APIError(429, "quota_exceeded", "Se agotó la cuota diaria de chat.")
    result, content = await gateway.complete(provider, payload)
    result["model"] = result.pop("served_model", provider.id)
    result["object"] = "chat.completion"
    result.setdefault("created", int(time.time()))
    result.setdefault("id", f"chatcmpl-{os.urandom(12).hex()}")
    result["choices"] = [{
        "index": 0, "message": {"role": "assistant", "content": content},
        "finish_reason": result["choices"][0].get("finish_reason") or "stop",
    }]
    headers = {"X-RateLimit-Remaining": str(remaining), "X-RateLimit-Limit": str(KEY_DAILY if key else CHAT_DAILY)}
    if stream:
        return StreamingResponse(sse(result, content, include_usage),
                                 media_type="text/event-stream", headers=headers)
    return JSONResponse(result, headers=headers)


app.mount("/", StaticFiles(directory=Path(__file__).parent / "public", html=True))
