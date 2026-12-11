import asyncio
import json
import os
import re
import time
from dataclasses import dataclass, replace
from pathlib import Path

import httpx


GPT_MODELS = (
    "gpt-6", "gpt-6-mini", "gpt-5.4", "gpt-5-4", "gpt-5-6-mini", "gpt-5-6",
    "gpt-5-5-mini", "gpt-5-5", "gpt-5-3-mini",
)
DUCK_CATALOG_TIMEOUT = 60
DUCK_REPLY_TIMEOUT = 170
CLAUDE_TOTAL_TIMEOUT = 270
CLAUDE_FAMILIES = ("haiku", "sonnet", "opus")
DUCK_SNAPSHOT = json.loads(Path(__file__).with_name("duck-models.json").read_text())
CLAUDE_RETRY_CODES = {
    "model_unavailable", "model_mismatch", "provider_timeout",
    "provider_unavailable", "provider_rate_limit",
}
DISPLAY_NAMES = {
    "gpt-6": "GPT-6", "gpt-6-mini": "GPT-6 Mini",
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
    supports_token_cap: bool = True
    reports_requested_model: bool = False

    @property
    def uses_duck(self):
        return self.id == "claude" or self.id.startswith("duck/")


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
            Provider("claude", "Claude automático", "Anthropic · Duck.ai",
                     duck_base, "", duck_key, supports_token_cap=False, reports_requested_model=True),
            Provider("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek · OVHcloud",
                     "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", "DeepSeek-V4.1-Flash-1017",
                     aliases=("deepseek/DeepSeek-V4.1-Flash-1017",)),
            Provider("nemotron-3.5-lightning", "Nemotron 3.5 Lightning", "NVIDIA · Kilo Gateway",
                     "https://ai-gateway.kilo.ai/api/v1", "nvidia/nemotron-3.5-lightning:free",
                     aliases=("nvidia/nemotron-3.5-lightning",)),
        ]
    }


def claude_id(model):
    return model.rsplit("/", 1)[-1].casefold().replace(".", "-")


def claude_priority(model):
    family = claude_id(model).split("-")[1]
    return CLAUDE_FAMILIES.index(family) if family in CLAUDE_FAMILIES else len(CLAUDE_FAMILIES)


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
        self.duck_lock = asyncio.Lock()
        self.duck_cache = None
        self.slots = {
            key: asyncio.Semaphore(1 if key in ("chatgpt", "claude", "deepseek-v4.1-flash") else 2)
            for key in providers()
        }

    async def request(self, provider, path, data=None):
        headers = {"Accept": "application/json"}
        if provider.key:
            headers["Authorization"] = f"Bearer {provider.key}"
        if provider.uses_duck:
            timeout = DUCK_CATALOG_TIMEOUT if data is None else DUCK_REPLY_TIMEOUT
        else:
            timeout = 25 if data is None else 80
        try:
            async with asyncio.timeout(timeout):
                async with self.client.stream(
                    "GET" if data is None else "POST",
                    provider.base.rstrip("/") + path,
                    headers=headers, json=data, timeout=httpx.Timeout(timeout, connect=8),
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
                    if provider.uses_duck and status in (502, 503):
                        if data is None:
                            raise ProviderError("DuckAPI no pudo leer el catálogo gratuito de Duck.ai.",
                                                "provider_unavailable", 503)
                        try:
                            error = json.loads(await response.aread()).get("error", {}).get("code")
                        except (AttributeError, ValueError):
                            error = None
                        if error == "duck_connection_failed":
                            raise ProviderError("DuckAPI no pudo conectarse a Duck.ai desde Render.",
                                                "duck_connection_failed", 503)
                        if error == "duck_generation_timeout":
                            raise ProviderError("Duck.ai aceptó la consulta, pero agotó el tiempo de respuesta.",
                                                "provider_timeout", 504)
                        if error == "duck_access_restricted":
                            raise ProviderError("Duck.ai requiere acceso adicional para esta consulta.",
                                                "provider_access_denied", 503)
                        raise ProviderError("DuckAPI no recibió una respuesta del modelo.",
                                            "provider_unavailable", 502)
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

    async def duck_catalog(self, provider):
        async with self.duck_lock:
            if self.duck_cache and self.duck_cache[0] > time.monotonic():
                return self.duck_cache[1:]
            try:
                if not provider.base:
                    raise ProviderError("Falta conectar DuckAPI.", "provider_unconfigured", 503)
                result, _ = await self.request(provider, "/models")
                entries = result.get("data")
                if not isinstance(entries, list) or not entries:
                    raise ProviderError("DuckAPI devolvió un catálogo vacío.")
                models = [
                    {"id": entry["id"], "name": entry.get("display_name") or entry["id"], "access": entry["access"]}
                    for entry in entries if isinstance(entry, dict) and isinstance(entry.get("id"), str)
                    and entry.get("access") in ("free", "plus", "pro", "restricted", "paid")
                ]
                if not models:
                    raise ProviderError("DuckAPI devolvió un catálogo inválido.")
            except ProviderError as error:
                last_models = self.duck_cache[1] if self.duck_cache else DUCK_SNAPSHOT
                self.duck_cache = (time.monotonic() + 30, last_models, error)
            else:
                error = None if result.get("live", True) else ProviderError(
                    "Duck.ai todavía no respondió a la actualización.", "duck_catalog_cached", 503)
                self.duck_cache = (time.monotonic() + (90 if error else 120), models, error)
            return self.duck_cache[1:]

    def duck_provider(self, template, entry):
        return replace(template, id="duck/" + entry["id"], name=entry["name"],
                       owner="Duck.ai", model=entry["id"])

    async def model_candidates(self, provider):
        if provider.uses_duck:
            entries, _ = await self.duck_catalog(provider)
            if provider.id != "claude":
                entry = next((entry for entry in entries if entry["id"] == provider.model), None)
                if not entry:
                    raise ProviderError("El modelo ya no figura en el catálogo de Duck.ai.",
                                        "model_unavailable", 503)
                if entry["access"] != "free":
                    raise ProviderError("Este modelo requiere una suscripción de Duck.ai.",
                                        "duck_subscription_required", 403)
                return (provider.model,)
            models = [entry["id"] for entry in entries if entry["access"] == "free"
                      and claude_id(entry["id"]).startswith("claude-")]
            if not models:
                raise ProviderError("Duck.ai no ofrece un Claude gratuito en este momento.",
                                    "model_unavailable", 503)
            return sorted(set(models), key=claude_priority)

        cached = self.catalogs.get(provider.id)
        if cached and cached[0] > time.monotonic():
            return cached[1]
        payload, _ = await self.request(provider, "/models")
        entries = payload.get("data")
        if not isinstance(entries, list):
            raise ProviderError("El catálogo del proveedor no es válido.")
        eligible = {entry["id"].casefold(): entry["id"] for entry in entries
                    if isinstance(entry, dict) and isinstance(entry.get("id"), str)}
        candidates = tuple(eligible[model] for model in provider.model_preferences if model in eligible)[:1]
        if not candidates:
            raise ProviderError(f"{provider.name} no figura en el catálogo del proveedor.",
                                "model_unavailable", 503)
        self.catalogs[provider.id] = (time.monotonic() + 60, candidates)
        return candidates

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

    async def infer_model(self, provider, payload, model):
        upstream = {**payload, "model": model, "stream": False}
        if not provider.supports_token_cap:
            upstream.pop("max_tokens")
        if provider.id == "gemini-guest":
            upstream["temporary_chat"] = True
        result, headers = await self.request(provider, "/chat/completions", upstream)
        actual = headers.get("x-actual-model") or headers.get("x-upstream-model") or result.get("actual_model")
        reported = actual or result.get("model")
        accepted = {model.casefold(), *(alias.casefold() for alias in provider.aliases)}
        if actual and provider.id == "chatgpt":
            accepted.update(provider.model_preferences)
        matches = isinstance(reported, str) and reported.casefold() in accepted
        if provider.uses_duck and claude_id(model).startswith("claude-") and isinstance(reported, str):
            matches = claude_id(reported) == claude_id(model)
        if not matches:
            raise ProviderError("El proveedor no confirmó el modelo solicitado.", "model_mismatch", 502)
        choices = result.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise ProviderError("El proveedor devolvió una respuesta vacía.")
        message = choices[0].get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip():
            raise ProviderError("El proveedor no devolvió texto utilizable.")
        return result, content, reported, not provider.reports_requested_model or bool(actual)

    async def infer(self, provider, payload):
        if provider.id != "claude":
            candidates = (await self.model_candidates(provider)
                          if provider.model_preferences or provider.uses_duck else (provider.model,))
            return await self.infer_model(provider, payload, candidates[0])

        try:
            async with asyncio.timeout(CLAUDE_TOTAL_TIMEOUT):
                candidates = await self.model_candidates(provider)
                previous = self.states.get(provider.id, {}).get("actual_model")
                if previous:
                    candidates = sorted(candidates, key=lambda model: claude_id(model) != claude_id(previous))
                for attempt, model in enumerate(candidates, start=1):
                    try:
                        return await self.infer_model(provider, payload, model)
                    except ProviderError as exc:
                        if exc.code not in CLAUDE_RETRY_CODES or attempt == len(candidates):
                            raise
        except TimeoutError as exc:
            raise ProviderError("Claude no respondió dentro de los 4 minutos y 30 segundos de espera.",
                                "provider_timeout", 504) from exc

    async def complete(self, provider, payload):
        if not provider.base:
            raise ProviderError("Falta conectar el servicio backend.", "provider_unconfigured", 503)
        slot = self.slots["claude" if provider.uses_duck else provider.id]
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
        if provider.id == "claude":
            match = re.fullmatch(r"claude-([a-z]+)-(\d+)-(\d+)(?:-\d{8})?", claude_id(model))
            if match:
                family, major, minor = match.groups()
                label = f"Claude {family.title()} {major}.{minor}"
        detail = "El proveedor respondió con el modelo indicado."
        if not verified:
            detail = "El proxy respondió y reportó este ID. El modelo ejecutado no se pudo confirmar."
        self.record(provider, "available" if verified else "reported_model", detail,
                    actual_model=model, model_label=label)
        if provider.id == "chatgpt" or provider.uses_duck:
            result["served_model"] = model
        result["x_omniai"] = {"provider": provider.owner, "reported_model": model, "model_verified": verified}
        return result, content
