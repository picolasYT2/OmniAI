import asyncio
import json
import os
import time
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class Provider:
    id: str
    name: str
    owner: str
    base: str
    model: str
    key: str = ""
    aliases: tuple = ()
    catalog_required: bool = False
    supports_token_cap: bool = True
    requires_actual_model: bool = False

    def matches(self, model):
        return isinstance(model, str) and model.casefold() in {
            name.casefold() for name in (self.model, *self.aliases)
        }


def env(name, default=""):
    return os.getenv(name, default).strip()


def providers():
    return {
        item.id: item for item in [
            Provider("gemini-guest", "Gemini invitado", "Google · Avasz / HanaokaYuzu",
                     env("GEMINI_GUEST_URL", "http://127.0.0.1:8085/v1"),
                     "gemini-auto", env("GEMINI_GUEST_KEY"), supports_token_cap=False),
            Provider("chatgpt", "ChatGPT", "OpenAI · chatgpt-proxy",
                     env("CHATGPT_PROXY_URL", "https://chatgpt-proxy-chi-five.vercel.app/v1"),
                     env("CHATGPT_PROXY_MODEL", "gpt-5-6"), env("CHATGPT_PROXY_KEY"),
                     catalog_required=True, supports_token_cap=False, requires_actual_model=True),
            Provider("claude-haiku-5.5", "Claude Haiku 5.5", "Anthropic · Duck.ai",
                     env("DUCKAPI_URL"), "claude-haiku-5-5", env("DUCKAPI_KEY"),
                     ("anthropic/claude-haiku-5.5", "claude-haiku-5.5"),
                     catalog_required=True, supports_token_cap=False),
            Provider("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek · OVHcloud",
                     env("OVH_BASE_URL", "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1"),
                     "DeepSeek-V4.1-Flash-1017", env("OVH_API_KEY"),
                     ("deepseek/DeepSeek-V4.1-Flash-1017",)),
            Provider("nemotron-3.5-lightning", "Nemotron 3.5 Lightning", "NVIDIA · Kilo Gateway",
                     env("KILO_BASE_URL", "https://ai-gateway.kilo.ai/api/v1"),
                     "nvidia/nemotron-3.5-lightning:free", env("KILO_API_KEY"),
                     ("nvidia/nemotron-3.5-lightning",)),
        ]
    }


class ProviderError(Exception):
    def __init__(self, message, code="provider_unavailable", status=502):
        super().__init__(message)
        self.code = code
        self.status = status


class Gateway:
    def __init__(self, client):
        self.client = client
        self.catalogs = {}
        self.states = {}
        self.slots = {key: asyncio.Semaphore(2) for key in providers()}

    async def request(self, provider, path, data=None):
        headers = {"Accept": "application/json"}
        if provider.key:
            headers["Authorization"] = f"Bearer {provider.key}"
        try:
            async with asyncio.timeout(12 if data is None else 95):
                async with self.client.stream(
                    "GET" if data is None else "POST",
                    provider.base.rstrip("/") + path,
                    headers=headers, json=data,
                ) as response:
                    if response.status_code == 429:
                        raise ProviderError("El proveedor alcanzó su límite de consultas.",
                                            "provider_rate_limit", 429)
                    if response.status_code != 200:
                        status = response.status_code
                        if status == 404:
                            raise ProviderError("El proveedor no tiene disponible este modelo o ruta.",
                                                "model_unavailable", 503)
                        if status in (401, 403):
                            raise ProviderError(f"El proveedor rechazó el acceso (HTTP {status}).",
                                                "provider_access_denied", 503)
                        raise ProviderError(f"El proveedor devolvió HTTP {status}.")
                    raw = bytearray()
                    async for chunk in response.aiter_bytes():
                        raw.extend(chunk)
                        if len(raw) > 2_000_000:
                            raise ProviderError("El proveedor devolvió una respuesta demasiado grande.")
                    result = json.loads(raw)
                    if not isinstance(result, dict):
                        raise ValueError("expected object")
                    return result, response.headers
        except (TimeoutError, httpx.TimeoutException) as exc:
            raise ProviderError("El proveedor tardó demasiado en responder.",
                                "provider_timeout", 504) from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise ProviderError("El proveedor no respondió con datos válidos.") from exc

    async def check_model(self, provider):
        cached = self.catalogs.get(provider.id)
        if cached and cached[0] > time.monotonic():
            model = cached[1]
        else:
            payload, _ = await self.request(provider, "/models")
            entries = payload.get("data")
            if not isinstance(entries, list):
                raise ProviderError("El catálogo del proveedor no es válido.")
            model = next((entry["id"] for entry in entries
                          if isinstance(entry, dict) and provider.matches(entry.get("id"))), None)
            self.catalogs[provider.id] = (time.monotonic() + 60, model)
        if not model:
            raise ProviderError(f"{provider.name} no figura en el catálogo del proveedor.",
                                "model_unavailable", 503)
        return model

    def record(self, provider, state, detail):
        self.states[provider.id] = {
            "status": state, "detail": detail, "checked_at": int(time.time())
        }

    def describe(self, provider):
        state = self.states.get(provider.id)
        if not provider.base:
            state = {"status": "unconfigured", "detail": "Falta conectar el servicio backend."}
        elif not state:
            state = {"status": "untested", "detail": "Todavía no hay una prueba de inferencia."}
        return {"id": provider.id, "name": provider.name, "provider": provider.owner, **state}

    async def complete(self, provider, payload):
        if not provider.base:
            raise ProviderError("Falta conectar el servicio backend.", "provider_unconfigured", 503)
        slot = self.slots[provider.id]
        if slot.locked():
            raise ProviderError("Hay dos consultas en curso para este proveedor. Probá de nuevo.",
                                "provider_busy", 503)
        async with slot:
            try:
                model = await self.check_model(provider) if provider.catalog_required else provider.model
                upstream = {**payload, "model": model, "stream": False}
                if not provider.supports_token_cap:
                    upstream.pop("max_tokens")
                result, headers = await self.request(provider, "/chat/completions", upstream)
                actual_model = (headers.get("x-actual-model") or headers.get("x-upstream-model")
                                or result.get("actual_model"))
                if not provider.matches(result.get("model")) or (actual_model and not provider.matches(actual_model)):
                    raise ProviderError("El proveedor no confirmó el modelo solicitado.",
                                        "model_mismatch", 502)
                if provider.requires_actual_model and not actual_model:
                    raise ProviderError("El proxy de ChatGPT no informa qué modelo generó la respuesta.",
                                        "model_unverified", 502)
                choices = result.get("choices")
                if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                    raise ProviderError("El proveedor devolvió una respuesta vacía.")
                message = choices[0].get("message")
                content = message.get("content") if isinstance(message, dict) else None
                if not isinstance(content, str) or not content.strip():
                    raise ProviderError("El proveedor no devolvió texto utilizable.")
            except ProviderError as exc:
                self.record(provider, exc.code, str(exc))
                raise
        self.record(provider, "available", "El proveedor respondió con el modelo solicitado.")
        return result, content
