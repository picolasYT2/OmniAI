import asyncio
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path
import httpx
from starlette.concurrency import iterate_in_threadpool, run_in_threadpool
from .config import ROOT
from .session_auth import ProviderError, QwenOAuth, DeepSeekSessionAuth

sys.path.insert(0, str(ROOT / 'vendor/gemini/src'))
sys.path.insert(0, str(ROOT / 'vendor/deepseek'))

def transcript(messages):
    # Stateless replay: never share upstream conversation ids among API keys.
    return '\n\n'.join(f"[{m['role'].upper()}]\n{m['content']}" for m in messages)

class Providers:
    def __init__(self, settings, store=None):
        self.settings = settings
        self.gemini = None
        self.gemini_lock = asyncio.Lock()
        self.model_cache = []
        self.http = httpx.AsyncClient(timeout=httpx.Timeout(settings.timeout,connect=15), follow_redirects=False)
        self.process = None
        self.qwen_key = os.getenv('QWEN_UPSTREAM_KEY', '')
        self.qwen_url = os.getenv('QWEN_BASE_URL', '').rstrip('/')
        self.deepseek_url = os.getenv('DEEPSEEK_BASE_URL','').rstrip('/')
        self.deepseek_key = os.getenv('DEEPSEEK_UPSTREAM_KEY','')
        self.deepseek_lock = asyncio.Lock()
        self.qwen_oauth = QwenOAuth(self.http,os.environ['QWEN_REFRESH_TOKEN'],store) if os.getenv('QWEN_REFRESH_TOKEN') and not self.qwen_url else None
        self.deepseek_auth = DeepSeekSessionAuth(self.http)
    async def start(self):
        binary = os.getenv('QWEN_BINARY','/usr/local/bin/qwen2api')
        if not self.qwen_url and not self.qwen_oauth and os.getenv('QWEN_ACCOUNT_1') and Path(binary).exists():
            self.qwen_key = secrets.token_urlsafe(32)
            # Do not expose unrelated provider or database secrets to the subprocess.
            env = {k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','SSL_CERT_FILE','HTTP_PROXY','HTTPS_PROXY','NO_PROXY') or k.startswith('QWEN_ACCOUNT_')}
            env.update(PORT='7861', ADMIN_KEY=secrets.token_urlsafe(32), QWEN_API_KEY=self.qwen_key,
                       DATA_DIR=str(Path(self.settings.data_dir)/'qwen'), LOGS_DIR=str(Path(self.settings.data_dir)/'qwen-logs'))
            try:
                self.process = subprocess.Popen([binary],env=env,cwd=str(ROOT),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            except OSError:
                return
            self.qwen_url = 'http://127.0.0.1:7861/v1'
            for _ in range(40):
                if self.process.poll() is not None:
                    break
                try:
                    if (await self.http.get('http://127.0.0.1:7861/healthz',timeout=1)).is_success:
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(.25)
    async def close(self):
        if self.gemini:
            await self.gemini.close()
        await self.http.aclose()
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                await asyncio.to_thread(self.process.wait, 8)
            except subprocess.TimeoutExpired:
                self.process.kill()
                await asyncio.to_thread(self.process.wait)
    def status(self):
        return [
            dict(id='gemini',name='Gemini',configured=bool(os.getenv('GEMINI_SECURE_1PSID')),source='HanaokaYuzu/Gemini-API',requirement='GEMINI_SECURE_1PSID y GEMINI_SECURE_1PSIDTS'),
            dict(id='qwen',name='Qwen',configured=bool(self.qwen_url or self.qwen_oauth),source='QwenLM/qwen-code (OAuth) / YuJunZhiXue/qwen2API',requirement='QWEN_REFRESH_TOKEN (OAuth), QWEN_ACCOUNT_1 o QWEN_BASE_URL'),
            dict(id='deepseek',name='DeepSeek',configured=bool(self.deepseek_url or os.getenv('DEEPSEEK_SESSION_JSON') or os.getenv('DEEPSEEK_DS_SESSION_ID') or os.getenv('DEEPSEEK_USER_TOKEN')),source='sums001/Deepseek-API',requirement='DEEPSEEK_DS_SESSION_ID (+ DEEPSEEK_USER_TOKEN si se requiere), DEEPSEEK_SESSION_JSON o DEEPSEEK_BASE_URL'),
        ]
    async def get_gemini(self):
        if not os.getenv('GEMINI_SECURE_1PSID'):
            raise ProviderError('Gemini necesita las cookies de tu cuenta. Configurá GEMINI_SECURE_1PSID en Render.')
        if self.gemini is None:
            from gemini_webapi import GeminiClient
            client = GeminiClient(os.getenv('GEMINI_SECURE_1PSID'),os.getenv('GEMINI_SECURE_1PSIDTS',''))
            try:
                await client.init(timeout=30,auto_close=False,auto_refresh=True)
            except BaseException:
                await client.close()
                raise
            self.gemini = client
        return self.gemini
    async def discover(self):
        async def one(provider):
            if not provider['configured']:
                return [], {**provider,'state':'unconfigured','detail':'Pendiente de credenciales'}
            try:
                async with asyncio.timeout(40):
                    pid = provider['id']
                    if pid == 'gemini':
                        async with self.gemini_lock:
                            client = await self.get_gemini()
                            items = [dict(id=m.model_name,name=m.display_name) for m in client.list_models() or [] if m.is_available]
                    elif pid == 'deepseek' and not self.deepseek_url:
                        if os.getenv('DEEPSEEK_DS_SESSION_ID') or os.getenv('DEEPSEEK_USER_TOKEN'):
                            await self.deepseek_auth.session()
                        else:
                            self.session()
                        items = [dict(id='deepseek-chat',name='DeepSeek · Instant'),dict(id='deepseek-expert',name='DeepSeek · Expert')]
                    elif pid == 'qwen' and self.qwen_oauth:
                        key,url = await self.qwen_oauth.credentials()
                        configured = [x.strip() for x in os.getenv('QWEN_OAUTH_MODELS','').split(',') if x.strip()]
                        if configured:
                            items = [dict(id=x,name=x) for x in configured]
                        else:
                            response = await self.http.get(url+'/models',headers={'Authorization':'Bearer '+key})
                            if response.status_code in (404,405):
                                raise ProviderError('Tu acceso OAuth no ofrece catálogo. Configurá QWEN_OAUTH_MODELS con los IDs de tu cuenta.')
                            response.raise_for_status()
                            items = response.json()['data']
                    else:
                        url,key = (self.qwen_url,self.qwen_key) if pid=='qwen' else (self.deepseek_url,self.deepseek_key)
                        response = await self.http.get(url+'/models',headers={'Authorization':'Bearer '+key})
                        response.raise_for_status()
                        items = response.json()['data']
                    parsed = [dict(id=pid+'/'+x['id'],object='model',created=0,owned_by=pid,name=x.get('name',x['id'])) for x in items]
                    state = 'configured' if (pid=='deepseek' and not self.deepseek_url) or (pid=='qwen' and self.qwen_oauth and os.getenv('QWEN_OAUTH_MODELS')) else 'reachable'
                    return parsed,{**provider,'state':state,'detail':f'{len(parsed)} modelos; la respuesta real depende de la sesión y la cuota'}
            except ProviderError as exc:
                return [],{**provider,'state':'error','detail':exc.message}
            except Exception:
                return [],{**provider,'state':'error','detail':'No se pudo consultar. Revisá credenciales, sesión y conexión.'}
        results = await asyncio.gather(*(one(p) for p in self.status()))
        self.model_cache = [m for found,_ in results for m in found]
        return self.model_cache,[report for _,report in results]
    def session(self):
        from deepseek.auth import Session
        try:
            value = json.loads(os.environ['DEEPSEEK_SESSION_JSON'])
            if not value.get('token') or not isinstance(value.get('cookies'),dict) or not value.get('user_agent'):
                raise ValueError()
            return Session(**value)
        except (ValueError,TypeError,KeyError):
            raise ProviderError('DeepSeek necesita un session.json válido. Seguí la guía de configuración.')
    async def stream(self, body):
        provider, sep, model = body['model'].partition('/')
        if not sep or provider not in {'gemini','qwen','deepseek'}:
            raise ProviderError('Usá un modelo de /v1/models con el formato proveedor/modelo.',404)
        if provider == 'gemini':
            if any(body.get(k) is not None for k in ('temperature','max_tokens','thinking','search')):
                raise ProviderError('Gemini web no aplica temperature, max_tokens, thinking ni search. Omití esos parámetros.',400)
            async with self.gemini_lock:
                client = await self.get_gemini()
                available = {m.model_name for m in client.list_models() or [] if m.is_available}
                if model not in available:
                    raise ProviderError('Modelo Gemini no disponible para esta cuenta.',404)
                async for part in client.generate_content_stream(transcript(body['messages']),model=model,temporary=True):
                    if part.text_delta:
                        yield part.text_delta
        elif provider=='qwen' or self.deepseek_url:
            oauth = self.qwen_oauth if provider=='qwen' else None
            if oauth:
                key,url = await oauth.credentials()
            else:
                url,key = (self.qwen_url,self.qwen_key) if provider=='qwen' else (self.deepseek_url,self.deepseek_key)
            if not url:
                raise ProviderError('Qwen necesita QWEN_REFRESH_TOKEN, QWEN_ACCOUNT_1 o QWEN_BASE_URL.')
            payload = {k:v for k,v in body.items() if v is not None}
            payload.update(model=model,stream=True)
            for attempt in range(2):
                async with self.http.stream('POST',url+'/chat/completions',json=payload,headers={'Authorization':'Bearer '+key}) as response:
                    if response.status_code==401 and oauth and attempt==0:
                        key,url = await oauth.credentials(rejected_token=key)
                        continue
                    if response.status_code>=400:
                        code = response.status_code if response.status_code in (400,404,429) else 503
                        raise ProviderError('El proveedor rechazó la solicitud. Revisá modelo, sesión o cuota.',code)
                    saw_done, saw_text = False, False
                    async for line in response.aiter_lines():
                        if not line.startswith('data:'):
                            continue
                        data = line[5:].strip()
                        if data=='[DONE]':
                            saw_done=True; break
                        try:
                            event=json.loads(data)
                        except ValueError:
                            raise ProviderError('El proveedor envió un evento inválido.',502)
                        if event.get('error'):
                            raise ProviderError('El proveedor interrumpió la generación.',502)
                        for choice in event.get('choices',[]):
                            delta=choice.get('delta',{}).get('content')
                            if delta:
                                saw_text=True
                                yield delta
                    if not saw_done or not saw_text:
                        raise ProviderError('El proveedor cerró la respuesta sin completarla.',502)
                    break
        else:
            if any(body.get(k) is not None for k in ('temperature','max_tokens')):
                raise ProviderError('DeepSeek web no aplica temperature ni max_tokens. Omití esos parámetros.',400)
            if model not in ('deepseek-chat','deepseek-expert'):
                raise ProviderError('Modelo DeepSeek desconocido.',404)
            simplified = bool(os.getenv('DEEPSEEK_DS_SESSION_ID') or os.getenv('DEEPSEEK_USER_TOKEN'))
            if not simplified and not os.getenv('DEEPSEEK_SESSION_JSON'):
                raise ProviderError('Configurá DEEPSEEK_DS_SESSION_ID y DEEPSEEK_USER_TOKEN, o DEEPSEEK_SESSION_JSON.')
            from deepseek.client import DeepSeekClient
            async with self.deepseek_lock:
                for attempt in range(2):
                    session = await self.deepseek_auth.session(force=attempt>0) if simplified else self.session()
                    client=await run_in_threadpool(lambda: DeepSeekClient(session,allow_interactive=False))
                    client._http.timeout=httpx.Timeout(self.settings.timeout,read=min(30,self.settings.timeout),connect=15)
                    emitted = False
                    try:
                        iterator=await run_in_threadpool(lambda: iter(client.stream(transcript(body['messages']),model='expert' if model=='deepseek-expert' else 'default',thinking=body.get('thinking',False),search=body.get('search',False))))
                        async for text in iterate_in_threadpool(iterator):
                            emitted = True
                            yield text
                        break
                    except (httpx.HTTPStatusError,RuntimeError) as exc:
                        unauthorized = (isinstance(exc,httpx.HTTPStatusError) and exc.response.status_code==401) or (isinstance(exc,RuntimeError) and ('Authorization Failed' in str(exc) or '40003' in str(exc)))
                        if not (simplified and unauthorized and attempt==0 and not emitted):
                            raise
                    finally:
                        await run_in_threadpool(client.close)
