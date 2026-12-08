import asyncio
import json
import os
import re
import time
from dataclasses import dataclass

import httpx


GPT_MODELS = ("gpt-5.4", "gpt-5-4", "gpt-5-6-mini", "gpt-5-6", "gpt-5-5-mini", "gpt-5-5", "gpt-5-3-mini")
HAIKU_MODELS = (
    "claude-haiku-5-5", "claude-haiku-5.5", "anthropic/claude-haiku-5.5",
    "claude-haiku-4-5", "claude-haiku-4.5", "anthropic/claude-haiku-4.5",
)
DISPLAY_NAMES = {
    "gpt-5-6-mini": "GPT-5.6 Luna Mini", "gpt-5-6": "GPT-5.6 Luna",
    "gpt-5-5-mini": "GPT-5.5 Mini", "gpt-5-5": "GPT-5.5",
    "gpt-5-3-mini": "GPT-5.3 Mini", "gpt-5.4": "GPT-5.4", "gpt-5-4": "GPT-5.4",
    "deepseek-flash": "DeepSeek V4.1 Flash", "deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash",
}


@dataclass(frozen=True)
class Provider:
    id: str
    name: str
    owner: str
    base: str
    model: str
    key: str = ""
    aliases: tuple = ()
    model_preferences: tuple = ()
    free_catalog_only: bool = False
    supports_token_cap: bool = True
    reports_requested_model: bool = False


def providers():
    duck_base = os.getenv("DUCKAPI_URL", "").strip()
    duck_key = os.getenv("DUCKAPI_KEY", "").strip()
    return {
        item.id: item for item in [
            Provider("gemini-guest", "Gemini invitado", "Google · Avasz / HanaokaYuzu",
                     "http://127.0.0.1:8085/v1", "gemini-auto", supports_token_cap=False),
            Provider("chatgpt", "ChatGPT invitado", "OpenAI · chatgpt-proxy",
                     "https://chatgpt-proxy-chi-five.vercel.app/v1", "",
                     model_preferences=GPT_MODELS, supports_token_cap=False, reports_requested_model=True),
            Provider("claude-haiku", "Claude Haiku", "Anthropic · Duck.ai",
                     duck_base, "", duck_key, model_preferences=HAIKU_MODELS,
                     free_catalog_only=True, supports_token_cap=False),
            Provider("claude-haiku-5.5", "Claude Haiku 5.5", "Anthropic · Duck.ai",
                     duck_base, "", duck_key, model_preferences=HAIKU_MODELS[:3],
                     free_catalog_only=True, supports_token_cap=False),
            Provider("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek · OVHcloud",
                     "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", "DeepSeek-V4.1-Flash-1017",
                     aliases=("deepseek/DeepSeek-V4.1-Flash-1017",)),
            Provider("nemotron-3.5-lightning", "Nemotron 3.5 Lightning", "NVIDIA · Kilo Gateway",
                     "https://ai-gateway.kilo.ai/api/v1", "nvidia/nemotron-3.5-lightning:free",
                     aliases=("nvidia/nemotron-3.5-lightning",)),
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
        self.slots = {
            key: asyncio.Semaphore(1 if key in ("chatgpt", "deepseek-v4.1-flash") else 2)
            for key in providers()
        }

    async def request(self, provider, path, data=None):
        headers = {"Accept": "application/json"}
        if provider.key:
            headers["Authorization"] = f"Bearer {provider.key}"
        try:
            async with asyncio.timeout(25 if data is None else 80):
                async with self.client.stream(
                    "GET" if data is None else "POST",
                    provider.base.rstrip("/") + path,
                    headers=headers, json=data,
                ) as response:
                    status = response.status_code
                    if status == 429:
                        raise ProviderError("El proveedor alcanzó su límite de consultas.",
                                            "provider_rate_limit", 429)
                    if status in (408, 504):
                        raise ProviderError("El proveedor tardó demasiado en responder.",
                                            "provider_timeout", 504)
                    if status == 404:
                        raise ProviderError("El proveedor no tiene disponible este modelo o ruta.",
                                            "model_unavailable", 503)
                    if status in (401, 403):
                        raise ProviderError(f"El proveedor rechazó el acceso (HTTP {status}).",
                                            "provider_access_denied", 503)
                    if status != 200:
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
            return cached[1]
        payload, _ = await self.request(provider, "/models")
        entries = payload.get("data")
        if not isinstance(entries, list):
            raise ProviderError("El catálogo del proveedor no es válido.")
        eligible = {
            entry["id"].casefold(): entry["id"] for entry in entries
            if isinstance(entry, dict) and isinstance(entry.get("id"), str)
            and (not provider.free_catalog_only or entry.get("access") == "free")
        }
        for model_id in provider.model_preferences:
            if model_id in eligible:
                model = eligible[model_id]
                self.catalogs[provider.id] = (time.monotonic() + 60, model)
                return model
        raise ProviderError(f"{provider.name} no figura en el catálogo gratuito del proveedor.",
                            "model_unavailable", 503)

    def record(self, provider, state, detail, **extra):
        self.states[provider.id] = {
            "status": state, "detail": detail, "checked_at": int(time.time()), **extra,
        }

    def describe(self, provider):
        state = self.states.get(provider.id)
        if not provider.base:
            state = {"status": "unconfigured", "detail": "Falta conectar el servicio backend."}
        elif not state:
            state = {"status": "untested", "detail": "Todavía no hay una prueba de inferencia."}
        return {"id": provider.id, "name": provider.name, "provider": provider.owner, **state}

    async def infer(self, provider, payload):
        model = await self.check_model(provider) if provider.model_preferences else provider.model
        upstream = {**payload, "model": model, "stream": False}
        if not provider.supports_token_cap:
            upstream.pop("max_tokens")
        if provider.id == "gemini-guest":
            upstream["temporary_chat"] = True
        result, headers = await self.request(provider, "/chat/completions", upstream)
        actual = headers.get("x-actual-model") or headers.get("x-upstream-model") or result.get("actual_model")
        reported = actual or result.get("model")
        accepted = {model.casefold(), *(alias.casefold() for alias in provider.aliases)}
        if provider.id.startswith("claude-haiku"):
            version = re.sub(r"[^\d]", "", model)
            accepted.update(alias for alias in HAIKU_MODELS if re.sub(r"[^\d]", "", alias) == version)
        if actual and provider.reports_requested_model:
            accepted.update(provider.model_preferences)
        if not isinstance(reported, str) or reported.casefold() not in accepted:
            raise ProviderError("El proveedor no confirmó el modelo solicitado.", "model_mismatch", 502)
        choices = result.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise ProviderError("El proveedor devolvió una respuesta vacía.")
        message = choices[0].get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip():
            raise ProviderError("El proveedor no devolvió texto utilizable.")
        return result, content, reported, not provider.reports_requested_model or bool(actual)

    async def complete(self, provider, payload):
        if not provider.base:
            raise ProviderError("Falta conectar el servicio backend.", "provider_unconfigured", 503)
        slot = self.slots["claude-haiku"] if provider.id.startswith("claude-haiku") else self.slots[provider.id]
        if slot.locked():
            raise ProviderError("El proveedor ya tiene consultas en curso. Probá de nuevo.",
                                "provider_busy", 503)
        async with slot:
            try:
                result, content, model, verified = await self.infer(provider, payload)
            except ProviderError as exc:
                self.record(provider, exc.code, str(exc))
                raise
        label = DISPLAY_NAMES.get(model.casefold(), model)
        if provider.id.startswith("claude-haiku"):
            version = re.sub(r"[^\d]", "", model)
            label = f"Claude Haiku {version[0]}.{version[1]}" if len(version) == 2 else model
        detail = "El proveedor respondió con el modelo indicado."
        if not verified:
            detail = "El proxy respondió y reportó este ID. El modelo ejecutado no se pudo confirmar."
        self.record(provider, "available" if verified else "reported_model", detail,
                    actual_model=model, model_label=label, provider=provider.owner)
        if provider.id == "chatgpt" or provider.id == "claude-haiku":
            result["served_model"] = model
        result["x_omniai"] = {"provider": provider.owner, "reported_model": model, "model_verified": verified}
        return result, content
