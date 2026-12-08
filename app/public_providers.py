"""Public inference adapters. Provider URLs and request headers are server-owned."""
import asyncio
from contextlib import aclosing
from dataclasses import dataclass
import json
import time
import httpx
from .session_auth import ProviderError

@dataclass(frozen=True)
class PublicModel:
    title: str
    model: str
    url: str = ''
    family: str = ''
    beta_key: str = ''

MODELS = {
    'gemini/guest': PublicModel('Gemini · Invitado', 'guest'),
    'chatgpt/auto': PublicModel('ChatGPT · Auto', 'auto', 'https://chatgpt-proxy-chi-five.vercel.app/v1/chat/completions'),
    'deepseek/DeepSeek-V4.1-Flash-1017': PublicModel('DeepSeek V4.1 Flash', 'DeepSeek-V4.1-Flash-1017', 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions', 'deepseek'),
    'nvidia/nemotron-3.5-lightning:free': PublicModel('NVIDIA Nemotron 3.5 Lightning', 'nvidia/nemotron-3.5-lightning:free', 'https://ai-gateway.kilo.ai/api/v1/chat/completions'),
    'claude/claude-haiku-4-5': PublicModel('Claude Haiku 4.5', 'claude-haiku-4-5', 'https://api.openapis.online/openai/v1/chat/completions', 'claude-haiku-4-5', 'admin'),
}
AUTO = 'auto'
TEMPORARY = {408, 429, 500, 502, 503, 504}
GEMINI_FAILURE = 'i encountered an error doing what you asked. could you try again?'

async def checked_gemini(stream):
    pending = ''
    checking = True
    async with aclosing(stream):
        async for delta in stream:
            if not checking:
                yield delta
                continue
            pending += delta
            if GEMINI_FAILURE.startswith(' '.join(pending.casefold().split())) and len(pending) < 512:
                continue
            checking = False
            yield pending
    if checking:
        if ' '.join(pending.casefold().split()) == GEMINI_FAILURE:
            raise ProviderError('Gemini invitado no pudo generar esta respuesta. Reintentá o usá Automático.',502)
        if pending.strip():
            yield pending

def upstream_error(name, status, detail=''):
    note = str(detail).lower()
    if 'maintenance' in note or 'mantenimiento' in note:
        return ProviderError(f'{name}: en mantenimiento.', 503)
    if status in (402,429) or 'quota' in note or 'rate_limit' in note:
        return ProviderError(f'{name}: cuota agotada o límite temporal.', 429)
    if status in (401,403):
        return ProviderError(f'{name}: acceso invitado bloqueado o requiere autenticación.', status)
    if status in (404,410):
        return ProviderError(f'{name}: modelo o endpoint no disponible.', 404)
    if status in (408,504):
        return ProviderError(f'{name}: se agotó el tiempo de espera.', 504)
    if 500 <= status <= 599:
        return ProviderError(f'{name}: servicio temporalmente no disponible (HTTP {status}).', 503)
    return ProviderError(f'{name}: el proveedor rechazó la solicitud (HTTP {status}).', 400 if status in (400,422) else 502)

class PublicProviders:
    def __init__(self, http, timeout):
        self.http = http
        self.timeout = min(timeout, 35)
        self.health = {}
        self.gemini_lock = asyncio.Lock()

    def record(self, model, state, detail):
        self.health[model] = (state, detail, time.time())

    def reports(self):
        out = []
        for key, spec in MODELS.items():
            provider = key.split('/')[0]
            state, detail, checked = self.health.get(key, ('unknown', 'Sin prueba reciente.', None))
            out.append(dict(id=provider, name=spec.title, model_id=key, configured=True, state=state, detail=detail, checked_at=checked))
        return out

    def catalog(self):
        return [dict(id=AUTO,object='model',created=0,owned_by='omni',name='Automático')] + [
            dict(id=key,object='model',created=0,owned_by=key.split('/')[0],name=spec.title)
            for key,spec in MODELS.items()
        ]

    async def gemini(self, messages):
        from gemini_webapi import GeminiClient
        async with self.gemini_lock:
            client = GeminiClient(None, None)
            try:
                await client.init(timeout=15, auto_refresh=False, anonymous_only=True, impersonate=None)
                prompt = messages[0]['content'] if len(messages)==1 and messages[0]['role']=='user' else '\n\n'.join(f"[{m['role']}]\n{m['content']}" for m in messages)
                async for part in client.generate_content_stream(prompt, temporary=True):
                    if part.text_delta:
                        yield part.text_delta
            finally:
                await client.close()

    async def upstream(self, spec, body):
        headers = {'Accept':'text/event-stream, application/json'}
        if spec.beta_key:
            headers['Authorization'] = 'Bearer ' + spec.beta_key
        payload = dict(model=spec.model, messages=body['messages'], stream=True)
        if body.get('max_tokens') is not None:
            payload['max_tokens'] = body['max_tokens']
        if body.get('temperature') is not None:
            payload['temperature'] = body['temperature']
        verified = not spec.family
        staged = []
        def parse(data):
            nonlocal verified
            if not isinstance(data,dict):
                raise ProviderError(f'{spec.title}: formato de respuesta inválido.',502)
            if data.get('error'):
                e = data['error']
                code = e.get('code') if isinstance(e,dict) else None
                raise upstream_error(spec.title,code if isinstance(code,int) else 502,e)
            model = data.get('model')
            if spec.family and model:
                if not isinstance(model,str) or spec.family not in model.casefold():
                    raise ProviderError(f'{spec.title}: el modelo devuelto no corresponde al solicitado.',502)
                verified = True
            for choice in data.get('choices') or []:
                payload = choice.get('delta') or choice.get('message') or {}
                value = payload.get('content')
                if isinstance(value,str) and value:
                    staged.append(value)
            if not verified:
                if sum(map(len, staged)) > 65536:
                    raise ProviderError(f'{spec.title}: no informó el modelo de respuesta.',502)
                return []
            result = staged[:]
            staged.clear()
            return result

        async with self.http.stream('POST',spec.url,headers=headers,json=payload,timeout=self.timeout,follow_redirects=False) as res:
            if not res.is_success:
                detail = ''
                async for part in res.aiter_bytes(chunk_size=1024):
                    detail = part[:1024].decode(errors='ignore')
                    break
                raise upstream_error(spec.title,res.status_code,detail)
            if 'text/event-stream' in res.headers.get('content-type',''):
                finished = False
                async for line in res.aiter_lines():
                    if not line.startswith('data:'):
                        continue
                    value = line[5:].strip()
                    if value == '[DONE]':
                        finished = True
                        break
                    data = json.loads(value)
                    for text in parse(data):
                        yield text
                    finished = finished or any(c.get('finish_reason') for c in data.get('choices') or [])
                if not finished:
                    raise ProviderError(f'{spec.title}: el stream se cortó antes de terminar.',502)
            else:
                raw = bytearray()
                async for part in res.aiter_bytes(chunk_size=8192):
                    raw.extend(part)
                    if len(raw)>1024*1024:
                        raise ProviderError(f'{spec.title}: respuesta demasiado grande.',502)
                for text in parse(json.loads(raw)):
                    yield text
            if not verified:
                raise ProviderError(f'{spec.title}: no informó el modelo de respuesta.',502)

    async def stream_one(self, key, body):
        spec = MODELS[key]
        seen = False
        try:
            if body.get('thinking') or body.get('search'):
                raise ProviderError(f'{spec.title}: no admite thinking o search en esta integración.',400)
            if key == 'gemini/guest' and any(body.get(k) is not None for k in ('temperature','max_tokens')):
                raise ProviderError('Gemini invitado no admite temperature ni max_tokens.',400)
            upstream = checked_gemini(self.gemini(body['messages'])) if key == 'gemini/guest' else self.upstream(spec,body)
            # Bound the whole attempt, including providers that keep a stream open.
            deadline = time.monotonic() + self.timeout
            async with aclosing(upstream):
                while True:
                    try:
                        async with asyncio.timeout(max(0, deadline-time.monotonic())):
                            part = await anext(upstream)
                    except StopAsyncIteration:
                        break
                    seen = True
                    yield part
            if not seen:
                raise ProviderError(f'{spec.title}: respuesta vacía.',502)
        except (TimeoutError,httpx.TimeoutException):
            error = upstream_error(spec.title,504)
        except ProviderError as exc:
            error = exc
        except Exception as exc:
            kind = type(exc).__name__.lower()
            status = 429 if any(x in kind for x in ('blocked','quota','usage')) else 401 if 'auth' in kind else 504 if 'timeout' in kind else 502
            error = upstream_error(spec.title,status)
        else:
            self.record(key,'reachable','Respondió una consulta.')
            return
        if error.code != 400:
            self.record(key,'error',error.message)
        raise error from None

    async def route(self, body, selected):
        key = body['model']
        if key != AUTO:
            selected['model'] = key
            async with aclosing(self.stream_one(key,body)) as chunks:
                async for text in chunks:
                    yield text
            return
        candidates = [key for key in MODELS if key != 'chatgpt/auto'] + ['chatgpt/auto']
        recent = time.time()-90
        candidates = [key for key in candidates if not (self.health.get(key) and self.health[key][0]=='error' and self.health[key][2]>recent)]
        if not candidates:
            raise ProviderError('Automático: todos los proveedores fallaron recientemente. Volvé a probar desde el panel o esperá 90 segundos.',503)
        errors = []
        for key in candidates:
            emitted = False
            try:
                async with aclosing(self.stream_one(key,body)) as chunks:
                    async for text in chunks:
                        selected['model'] = key
                        emitted = True
                        yield text
                return
            except ProviderError as exc:
                if emitted or exc.code not in TEMPORARY | {401,403,404}:
                    raise
                errors.append(exc.message)
        raise ProviderError('Automático: ' + ' '.join(errors),503)
