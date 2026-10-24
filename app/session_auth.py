"""Provider-specific credentials. No raw upstream errors or secrets reach the API."""
import asyncio
import hashlib
import json
import math
import os
import time
from http.cookies import SimpleCookie, CookieError
from urllib.parse import urlsplit
from starlette.concurrency import run_in_threadpool

QWEN_TOKEN_URL = 'https://chat.qwen.ai/api/v1/oauth2/token'
QWEN_CLIENT_ID = 'f0304373b74a44d2b584a3fb70ca9e56'
DEEPSEEK_CURRENT_URL = 'https://chat.deepseek.com/api/v0/users/current'
DEFAULT_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

class ProviderError(Exception):
    def __init__(self, message, code=503):
        self.message, self.code = message, code
        super().__init__(message)


def secret_value(value, name):
    if not isinstance(value,str):
        raise ProviderError(f'{name} tiene un formato inválido.')
    value = value.strip()
    if not value or any(c in value for c in '\r\n'):
        raise ProviderError(f'{name} está vacío o tiene un formato inválido.')
    return value


def qwen_resource_url(value):
    # OAuth resource_url is provider-supplied: never forward its token to arbitrary hosts.
    if not isinstance(value, str) or not value.strip():
        value = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    value = value.strip()
    if '://' not in value:
        value = 'https://' + value
    try:
        parsed = urlsplit(value)
        host = parsed.hostname or ''
        trusted = host == 'qwen.ai' or host.endswith('.qwen.ai') or host == 'dashscope.aliyuncs.com'
        if parsed.scheme != 'https' or not trusted or parsed.username or parsed.password or parsed.port not in (None,443) or parsed.query or parsed.fragment:
            raise ValueError()
        path = parsed.path.rstrip('/')
        if path not in ('','/v1','/compatible-mode/v1'):
            raise ValueError()
        return f'https://{host}' + (path if path.endswith('/v1') else path+'/v1')
    except (ValueError,TypeError):
        raise ProviderError('Qwen devolvió un resource_url no admitido. No se enviaron credenciales a ese destino.')


class QwenOAuth:
    def __init__(self, http, refresh_token, store=None):
        self.http = http
        self.seed = secret_value(refresh_token, 'QWEN_REFRESH_TOKEN')
        self.state = None
        self.store = store
        self.lock = asyncio.Lock()
        self.cache_id = 'qwen-oauth:' + hashlib.sha256(self.seed.encode()).hexdigest()

    async def credentials(self, rejected_token=None):
        async with self.lock:
            if self.state is None and self.store is not None:
                self.state = await run_in_threadpool(self.store.load_auth, self.cache_id)
            state = self.state or {}
            # Concurrent 401s must not rotate the same refresh token several times.
            valid = state.get('access_token') and float(state.get('expires_at',0)) > time.time()+60
            if valid and (rejected_token is None or state['access_token'] != rejected_token):
                return state['access_token'], qwen_resource_url(state.get('resource_url'))
            refresh = secret_value(state.get('refresh_token') or self.seed, 'QWEN_REFRESH_TOKEN')
            response = await self.http.post(QWEN_TOKEN_URL, data={
                'grant_type':'refresh_token','refresh_token':refresh,'client_id':QWEN_CLIENT_ID,
            }, headers={'Accept':'application/json'}, timeout=30)
            if response.status_code == 429:
                raise ProviderError('Qwen limitó la renovación. Intentá más tarde.',429)
            if response.status_code in (400,401,403):
                self.state = None
                raise ProviderError('QWEN_REFRESH_TOKEN venció o fue rechazado. Volvé a iniciar sesión con Qwen Code y actualizalo en Render.')
            try:
                response.raise_for_status()
                data = response.json()
                if not isinstance(data,dict) or data.get('error'):
                    raise ValueError()
                access = secret_value(data['access_token'],'access_token de Qwen')
                ttl = float(data['expires_in'])
                if not math.isfinite(ttl) or ttl <= 0:
                    raise ValueError()
                endpoint = qwen_resource_url(data.get('resource_url') or state.get('resource_url'))
                updated = {
                    'access_token':access, 'refresh_token':data.get('refresh_token') or refresh,
                    'expires_at':time.time()+ttl, 'resource_url':endpoint,
                }
                updated['refresh_token'] = secret_value(updated['refresh_token'],'refresh_token de Qwen')
            except ProviderError:
                raise
            except Exception:
                raise ProviderError('Qwen no devolvió credenciales OAuth válidas. No se guardó una respuesta incompleta.')
            # Persist rotation before making requests; secrets are encrypted by Store.
            if self.store is not None:
                await run_in_threadpool(self.store.save_auth, self.cache_id, updated)
            self.state = updated
            return access, endpoint


class DeepSeekSessionAuth:
    def __init__(self, http):
        self.http = http
        self.lock = asyncio.Lock()
        self.cached = None
        self.expires_at = 0

    def cookies(self):
        raw = os.getenv('DEEPSEEK_COOKIES','').strip()
        if any(c in raw for c in '\r\n'):
            raise ProviderError('DEEPSEEK_COOKIES tiene un formato inválido.')
        jar = SimpleCookie()
        try:
            jar.load(raw)
        except CookieError:
            raise ProviderError('DEEPSEEK_COOKIES tiene un formato inválido.')
        values = {k:v.value for k,v in jar.items()}
        sid = os.getenv('DEEPSEEK_DS_SESSION_ID','').strip()
        if sid:
            sid = secret_value(sid.removeprefix('ds_session_id='),'DEEPSEEK_DS_SESSION_ID')
            if ';' in sid:
                raise ProviderError('DEEPSEEK_DS_SESSION_ID debe contener solo el valor de la cookie.')
            values['ds_session_id'] = sid
        return values

    async def session(self, force=False):
        from deepseek.auth import Session
        async with self.lock:
            if self.cached and not force and self.expires_at > time.time():
                return self.cached
            cookies = dict(self.cached.cookies) if self.cached else self.cookies()
            user_token = os.getenv('DEEPSEEK_USER_TOKEN','').strip()
            if user_token.startswith('{'):
                try:
                    user_token = json.loads(user_token)['value']
                except (ValueError,KeyError,TypeError):
                    raise ProviderError('DEEPSEEK_USER_TOKEN debe ser el valor de userToken de tu cuenta.')
            headers = {'Accept':'application/json','Origin':'https://chat.deepseek.com','Referer':'https://chat.deepseek.com/',
                       'User-Agent':secret_value(os.getenv('DEEPSEEK_USER_AGENT') or DEFAULT_USER_AGENT,'DEEPSEEK_USER_AGENT'),
                       'X-Client-Platform':'web','X-Client-Version':'2.0.0','X-Client-Locale':'en_US','X-Client-Bundle-Id':'com.deepseek.chat'}
            if cookies:
                headers['Cookie'] = '; '.join(f'{k}={v}' for k,v in cookies.items())
            if user_token:
                headers['Authorization'] = 'Bearer ' + secret_value(user_token.removeprefix('Bearer '),'DEEPSEEK_USER_TOKEN')
            if not cookies.get('ds_session_id') and not user_token:
                raise ProviderError('Configurá DEEPSEEK_DS_SESSION_ID y, si DeepSeek lo requiere, DEEPSEEK_USER_TOKEN.')
            response = await self.http.get(DEEPSEEK_CURRENT_URL,headers=headers,timeout=30)
            if response.status_code==429:
                raise ProviderError('DeepSeek limitó la validación de sesión. Intentá más tarde.',429)
            try:
                response.raise_for_status()
                data = response.json()
                if not isinstance(data,dict) or data.get('code',0) != 0:
                    raise ValueError()
                payload = data.get('data',{})
                if not isinstance(payload,dict) or payload.get('biz_code',0) != 0:
                    raise ValueError()
                biz = payload.get('biz_data') or data.get('biz_data') or {}
                token = secret_value(biz['token'],'token de DeepSeek')
            except Exception:
                self.cached = None
                raise ProviderError('DeepSeek no aceptó la sesión. La cookie ds_session_id sola puede no alcanzar: agregá DEEPSEEK_USER_TOKEN de Local Storage y las cookies adicionales si son necesarias. No se omitieron verificaciones.')
            # Keep rotated cookies without writing credentials to logs or the public catalog.
            for cookie in response.cookies.jar:
                if cookie.domain == 'chat.deepseek.com' or cookie.domain.endswith('.deepseek.com'):
                    cookies[cookie.name] = cookie.value
            self.cached = Session(token=token,cookies=cookies,user_agent=headers['User-Agent'],captured_at=time.time())
            self.expires_at = time.time()+900
            return self.cached
