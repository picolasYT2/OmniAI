"""Anonymous AI Horde image queue, with bounded in-memory job ownership."""
import asyncio
import base64
import binascii
import json
import time
from dataclasses import dataclass, field
import uuid
import httpx
from .public_providers import upstream_error
from .session_auth import ProviderError

BASE = 'https://aihorde.net/api/v2/generate'
HEADERS = {'apikey':'0000000000', 'Client-Agent':'OmniAI-Hub:1.1:Picolas'}

@dataclass
class Job:
    owner: str
    upstream: str = ''
    created: float = field(default_factory=time.monotonic)
    checked: float = 0
    state: dict = field(default_factory=dict)
    image: tuple | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

class Horde:
    def __init__(self, http):
        self.http = http
        self.jobs = {}
        self.recent = {}

    async def call(self, method, path, payload=None):
        try:
            async with asyncio.timeout(15), self.http.stream(method,BASE+path,headers=HEADERS,json=payload,follow_redirects=False) as response:
                raw = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=8192):
                    raw.extend(chunk)
                    if len(raw)>8*1024*1024:
                        raise ProviderError('AI Horde: imagen demasiado grande.',502)
                if not response.is_success:
                    raise upstream_error('AI Horde',response.status_code,raw[:1024].decode(errors='ignore'))
                data = json.loads(raw)
                if not isinstance(data,dict):
                    raise ValueError()
                return data
        except (TimeoutError,httpx.TimeoutException):
            raise upstream_error('AI Horde',504) from None
        except (httpx.HTTPError,ValueError):
            raise ProviderError('AI Horde: respuesta o conexión inválida.',502) from None

    async def submit(self, owner, prompt):
        now = time.monotonic()
        self.recent = {k:v for k,v in self.recent.items() if now-v<60}
        if owner in self.recent:
            raise ProviderError('AI Horde: esperá un minuto entre imágenes.',429)
        self.jobs = {k:v for k,v in self.jobs.items() if now-v.created<900}
        if len(self.jobs)>=32 or any(j.owner==owner and not j.state.get('done') for j in self.jobs.values()):
            raise ProviderError('AI Horde: ya hay trabajos pendientes. Consultá la cola.',429)
        key = uuid.uuid4().hex
        job = Job(owner)
        self.jobs[key] = job
        self.recent[owner] = now
        try:
            result = await self.call('POST','/async',dict(prompt=prompt,params=dict(width=512,height=512,steps=15,n=1),nsfw=False,censor_nsfw=True,r2=False,shared=False,allow_downgrade=True))
            job.upstream = str(uuid.UUID(result['id']))
        except BaseException as exc:
            self.jobs.pop(key,None)
            if isinstance(exc,(KeyError,ValueError,TypeError)):
                raise ProviderError('AI Horde no devolvió un ID de trabajo válido.',502) from None
            raise
        return key

    def get(self, owner, key):
        job = self.jobs.get(key)
        if job is None or job.owner!=owner or time.monotonic()-job.created>=900:
            raise ProviderError('La imagen no existe o el trabajo venció.',404)
        return job

    async def check(self, owner, key):
        job = self.get(owner,key)
        async with job.lock:
            if job.state.get('done') or time.monotonic()-job.checked<4:
                return job.state
            data = await self.call('GET','/check/'+job.upstream)
            job.state = {k:data.get(k) for k in ('queue_position','wait_time','processing','waiting','finished','faulted','is_possible')}
            job.checked = time.monotonic()
            if data.get('faulted'):
                job.state.update(done=True,error='AI Horde no pudo completar la generación.')
            elif data.get('done'):
                result = await self.call('GET','/status/'+job.upstream)
                gen = next((g for g in result.get('generations',[]) if isinstance(g,dict) and not g.get('censored') and g.get('state') not in ('censored','faulted')), {})
                try:
                    image = base64.b64decode(gen.get('img',''),validate=True)
                    mime = ('image/webp' if image[:4]==b'RIFF' and image[8:12]==b'WEBP' else 'image/png' if image.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if image.startswith(b'\xff\xd8\xff') else None)
                    if not mime or len(image)>2*1024*1024:
                        raise ValueError()
                except (ValueError,TypeError,binascii.Error):
                    job.state.update(done=True,error='AI Horde terminó sin devolver una imagen válida.')
                else:
                    job.image = (image,mime)
                    job.state.update(done=True,image_url=f'/api/images/{key}/file')
            return job.state
