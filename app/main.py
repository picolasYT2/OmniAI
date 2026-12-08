import asyncio
import hashlib
import hmac
import json
import os
import time
import uuid
from contextlib import asynccontextmanager
from typing import Literal
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from .config import ROOT, Settings
from .store import Store, FREE_RPM, FREE_DAILY, FREE_KEYS
from .providers import Providers, ProviderError
from .public_providers import PublicProviders, MODELS, AUTO
from .horde import Horde

class Message(BaseModel):
    model_config = ConfigDict(extra='forbid')
    role: Literal['system','user','assistant']
    content: str = Field(min_length=1,max_length=100000)

class Chat(BaseModel):
    model_config = ConfigDict(extra='forbid')
    model: str = Field(min_length=3,max_length=180)
    messages: list[Message] = Field(min_length=1,max_length=100)
    stream: bool = False
    temperature: float | None = Field(default=None,ge=0,le=2)
    max_tokens: int | None = Field(default=None,ge=1,le=32768)
    thinking: bool | None = None
    search: bool | None = None

class ImagePrompt(BaseModel):
    prompt: str = Field(min_length=1,max_length=1000,pattern=r'.*\S.*')

class NewKey(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1,max_length=70,pattern=r'.*\S.*')
    rpm: int = Field(default=20,ge=1,le=120)
    daily: int = Field(default=500,ge=1,le=100000)

class AccountCredentials(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(min_length=3,max_length=24,pattern=r'^[a-zA-Z0-9][a-zA-Z0-9_.-]+$')
    password: str = Field(min_length=12,max_length=128)

class APIError(Exception):
    def __init__(self,message,status=400,code='invalid_request_error'):
        self.message,self.status,self.code=message,status,code

def error_json(message,status,code):
    return JSONResponse({'error':{'message':message,'type':code,'param':None,'code':code}},status_code=status)

def safe_error(exc):
    if isinstance(exc,ProviderError):
        return exc.message,exc.code,'provider_error'
    if isinstance(exc,(TimeoutError,asyncio.TimeoutError)):
        return 'El proveedor tardó demasiado. Intentá nuevamente.',504,'timeout'
    return 'No se pudo generar la respuesta. Revisá la sesión del proveedor y su disponibilidad.',502,'provider_error'

def create_app(settings=None,providers=None):
    settings=settings or Settings()
    @asynccontextmanager
    async def lifespan(app):
        if len(settings.admin_key)<32:
            raise RuntimeError('OMNI_ADMIN_KEY es obligatorio: usá al menos 32 caracteres aleatorios.')
        if os.getenv('RENDER')=='true' and not settings.database_url and os.getenv('ALLOW_EPHEMERAL_STORAGE')!='true':
            raise RuntimeError('Configurá DATABASE_URL (PostgreSQL, por ejemplo Neon). Evita perder claves en Render.')
        app.state.store=await run_in_threadpool(Store,settings)
        with app.state.store.connection() as db:
            db.execute('INSERT INTO api_keys (id,name,digest,prefix,created,active,rpm,daily) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET digest=excluded.digest',
                       ('_admin','Consola',hashlib.sha256(settings.admin_key.encode()).hexdigest(),'admin',time.time(),1,60,10000))
        app.state.providers=providers or Providers(settings,store=app.state.store)
        if providers is None:
            app.state.public=PublicProviders(app.state.providers.http,settings.timeout)
            app.state.horde=Horde(app.state.providers.http)
        app.state.active=0
        app.state.auth_failures={}
        app.state.account_attempts={}
        app.state.password_slots=asyncio.Semaphore(2)
        await app.state.providers.start()
        try:
            yield
        finally:
            await app.state.providers.close()
    app=FastAPI(title='OmniAI Hub',description='Una API para Gemini, Qwen y DeepSeek. Por Picolas.',version='1.0.0',lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
    app.add_middleware(CORSMiddleware,allow_origins=settings.cors_origins,allow_methods=['GET','POST','DELETE'],allow_headers=['Authorization','Content-Type'])
    @app.exception_handler(APIError)
    async def api_error(_,exc):
        return error_json(exc.message,exc.status,exc.code)
    @app.exception_handler(RequestValidationError)
    async def validation(_,exc):
        fields=', '.join('.'.join(map(str,e['loc'][1:])) for e in exc.errors())
        return error_json('Revisá los campos: '+fields+'. Solo chat de texto; tools y archivos todavía no están disponibles.',400,'invalid_request_error')
    @app.middleware('http')
    async def limits(request,call_next):
        if request.method in ('POST','PUT','PATCH'):
            content=bytearray()
            async for chunk in request.stream():
                content.extend(chunk)
                if len(content)>1024*1024:
                    return error_json('El cuerpo excede 1 MB.',413,'request_too_large')
            request._body=bytes(content)
        response=await call_next(request)
        response.headers.update({'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"})
        if request.url.path.startswith(('/api/','/v1/')):
            response.headers['Cache-Control']='no-store'
        return response
    async def auth(request:Request):
        header=request.headers.get('authorization','')
        token=header[7:] if header.lower().startswith('bearer ') else ''
        address=request.client.host if request.client else 'unknown'
        now=time.time()
        failures=request.app.state.auth_failures
        if token and hmac.compare_digest(token.encode(),settings.admin_key.encode()):
            return {'id':'_admin','name':'Consola','rpm':60,'daily':10000,'is_admin':True}
        key=await run_in_threadpool(request.app.state.store.resolve,token) if token else None
        if not key:
            recent=[t for t in failures.get(address,[]) if t>now-60]
            if len(recent)>=30:
                raise APIError('Demasiados intentos de acceso. Esperá un minuto.',429,'rate_limit_exceeded')
            if len(failures)>=4096 and address not in failures:
                failures.pop(next(iter(failures)))
            failures[address]=recent+[now]
            raise APIError('Clave inválida o revocada. Enviá Authorization: Bearer TU_CLAVE.',401,'invalid_api_key')
        return {**key,'is_admin':False}
    async def admin(key=Depends(auth)):
        if not key['is_admin']:
            raise APIError('Esta sección requiere la clave de administración.',403,'forbidden')
        return key
    @app.get('/healthz')
    async def health():
        return {'status':'ok','service':'omni-ai-hub'}
    @app.get('/api/session')
    async def session(key=Depends(auth)):
        return {'name':key['name'],'is_admin':key['is_admin'],'account_session':key.get('account_session',False),'rpm':key['rpm'],'daily':key['daily']}
    def limit_accounts(request, kind, seconds, maximum):
        now=time.monotonic()
        attempts=app.state.account_attempts
        if len(attempts)>=4096:
            for entry, stamp in list(attempts.items()):
                if not stamp or now-stamp[-1]>=3600:
                    del attempts[entry]
        address=request.client.host if request.client else 'unknown'
        slot=(kind,address)
        recent=[t for t in attempts.get(slot,[]) if now-t<seconds]
        if len(recent)>=maximum or (slot not in attempts and len(attempts)>=4096):
            raise APIError('Demasiados intentos. Volvé a probar más tarde.',429,'rate_limit_exceeded')
        attempts[slot]=recent+[now]
    @app.post('/api/accounts/register',status_code=201)
    async def register(body:AccountCredentials,request:Request):
        limit_accounts(request,'signup',3600,4)
        try:
            async with app.state.password_slots:
                token=await run_in_threadpool(app.state.store.signup,body.username.lower(),body.password)
        except ValueError:
            raise APIError('Ese nombre de usuario no está disponible.',409,'username_unavailable') from None
        return {'token':token}
    @app.post('/api/accounts/login')
    async def login(body:AccountCredentials,request:Request):
        limit_accounts(request,'login',300,10)
        async with app.state.password_slots:
            token=await run_in_threadpool(app.state.store.login,body.username.lower(),body.password)
        if token is None:
            raise APIError('Usuario o contraseña incorrectos.',401,'invalid_credentials')
        return {'token':token}
    async def account_only(key=Depends(auth)):
        if not key.get('account_session'):
            raise APIError('Iniciá sesión con tu cuenta para gestionar sus claves.',403,'forbidden')
        return key
    @app.delete('/api/accounts/session')
    async def logout(request:Request,key=Depends(account_only)):
        await run_in_threadpool(app.state.store.end_session,request.headers['authorization'][7:])
        return {'signed_out':True}
    @app.get('/api/account/keys')
    async def account_keys(key=Depends(account_only)):
        return {'data':await run_in_threadpool(app.state.store.keys,key['owner'])}
    @app.post('/api/account/keys',status_code=201)
    async def make_account_key(body:NewKey,key=Depends(account_only)):
        try:
            return await run_in_threadpool(app.state.store.create_key,body.name.strip(),min(body.rpm,FREE_RPM),min(body.daily,FREE_DAILY),key['owner'])
        except ValueError:
            raise APIError(f'Ya tenés {FREE_KEYS} claves activas. Revocá una para crear otra.',409,'key_limit') from None
    @app.delete('/api/account/keys/{key_id}')
    async def revoke_account_key(key_id:str,key=Depends(account_only)):
        if not await run_in_threadpool(app.state.store.revoke,key_id,key['owner']):
            raise APIError('La clave no existe o ya está revocada.',404,'not_found')
        return {'revoked':True}
    @app.get('/api/providers')
    async def provider_status(key=Depends(auth)):
        public=getattr(app.state,'public',None)
        return {'data':([] if key.get('owner') else app.state.providers.status())+(public.reports() if public else [])}
    @app.get('/v1/models')
    async def models(key=Depends(auth)):
        found,reports=([],[]) if key.get('owner') else await app.state.providers.discover()
        public=getattr(app.state,'public',None)
        if public:
            found=public.catalog()+found
            reports=[r for r in reports if r['configured'] or r['id']=='qwen']+public.reports()
        return {'object':'list','data':found,'providers':reports}
    @app.get('/api/usage')
    async def usage(key=Depends(auth)):
        return await run_in_threadpool(app.state.store.stats,None if key['is_admin'] else key['id'],key['owner'] if key.get('account_session') else None)
    @app.get('/api/admin/keys')
    async def keys(key=Depends(admin)):
        return {'data':[k for k in await run_in_threadpool(app.state.store.keys) if k['id']!='_admin']}
    @app.post('/api/admin/keys',status_code=201)
    async def new_key(body:NewKey,key=Depends(admin)):
        return await run_in_threadpool(app.state.store.create_key,body.name.strip(),body.rpm,body.daily)
    @app.delete('/api/admin/keys/{key_id}')
    async def revoke(key_id:str,key=Depends(admin)):
        if key_id=='_admin' or not await run_in_threadpool(app.state.store.revoke,key_id):
            raise APIError('La clave no existe o ya está revocada.',404,'not_found')
        return {'revoked':True}
    @app.get('/api/openapi.json')
    async def openapi(key=Depends(auth)):
        return app.openapi()
    @app.get('/source.zip')
    async def source():
        archive=ROOT/'source.zip'
        if not archive.is_file():
            raise APIError('Código fuente disponible en el paquete de instalación.',404,'not_found')
        return FileResponse(archive,filename='omni-ai-hub-source.zip',media_type='application/zip')
    @app.exception_handler(ProviderError)
    async def provider_error(_,exc):
        return error_json(exc.message,exc.code,'provider_error')

    @app.post('/api/images',status_code=202)
    async def image_start(body:ImagePrompt,key=Depends(auth)):
        return {'id':await app.state.horde.submit(key.get('owner') or key['id'],body.prompt)}

    @app.get('/api/images/{job}')
    async def image_status(job:str,key=Depends(auth)):
        return await app.state.horde.check(key.get('owner') or key['id'],job)

    @app.get('/api/images/{job}/file')
    async def image_file(job:str,key=Depends(auth)):
        image=app.state.horde.get(key.get('owner') or key['id'],job).image
        if not image:
            raise APIError('La imagen todavía no está disponible.',404,'not_found')
        return Response(content=image[0],media_type=image[1])
    @app.post('/v1/chat/completions')
    async def chat(body:Chat,request:Request,key=Depends(auth)):
        pid,sep,_=body.model.partition('/')
        public=getattr(app.state,'public',None)
        is_public=public is not None and (body.model==AUTO or body.model in MODELS)
        if not is_public and (key.get('owner') or not sep or pid not in ('gemini','qwen','deepseek')):
            raise APIError('Elegí un modelo de /v1/models: proveedor/modelo.',404,'model_not_found')
        if app.state.active>=settings.max_concurrent:
            raise APIError('El servidor está ocupado. Intentá en unos segundos.',429,'server_busy')
        app.state.active+=1
        started=time.monotonic()
        try:
            try:
                call_id=await run_in_threadpool(app.state.store.reserve,key,body.model)
            except ValueError as exc:
                raise APIError('La clave fue revocada.' if str(exc)=='revoked' else 'Alcanzaste el límite de tu clave (minuto o día UTC).',401 if str(exc)=='revoked' else 429,'quota_exceeded')
        except BaseException:
            app.state.active-=1
            raise
        completion_id='chatcmpl-'+uuid.uuid4().hex
        created=int(time.time())
        payload=body.model_dump(exclude_none=True)
        selected={'model':body.model}
        iterator=public.route(payload,selected) if is_public else app.state.providers.stream(payload)
        async def cleanup(status):
            try:
                await iterator.aclose()
            finally:
                app.state.active-=1
                await run_in_threadpool(app.state.store.finish,call_id,status,time.monotonic()-started)
        def chunk(delta,finish=None):
            return {'id':completion_id,'object':'chat.completion.chunk','created':created,'model':selected['model'],'provider':selected['model'].split('/')[0],'choices':[{'index':0,'delta':delta,'finish_reason':finish}]}
        if body.stream:
            async def events():
                status='error'
                task=None
                try:
                    async with asyncio.timeout(settings.timeout):
                        has_text=False
                        yield ': connected\n\n'
                        if not is_public:
                            yield 'data: '+json.dumps(chunk({'role':'assistant'}))+'\n\n'
                        while True:
                            task=asyncio.create_task(anext(iterator))
                            while not task.done():
                                done,_=await asyncio.wait({task},timeout=10)
                                if not done:
                                    yield ': heartbeat\n\n'
                            try:
                                text=task.result()
                            except StopAsyncIteration:
                                break
                            if not has_text and is_public:
                                yield 'data: '+json.dumps(chunk({'role':'assistant'}))+'\n\n'
                            has_text=True
                            yield 'data: '+json.dumps(chunk({'content':text}),ensure_ascii=False)+'\n\n'
                        if not has_text:
                            raise ProviderError('El proveedor devolvió una respuesta vacía.',502)
                        status='ok'
                        yield 'data: '+json.dumps(chunk({},'stop'))+'\n\n'
                        yield 'data: [DONE]\n\n'
                        status='ok'
                except Exception as exc:
                    message,_,code=safe_error(exc)
                    yield 'data: '+json.dumps({'error':{'message':message,'type':code}})+'\n\n'
                    yield 'data: [DONE]\n\n'
                finally:
                    if task and not task.done():
                        task.cancel()
                        try:
                            await task
                        except BaseException:
                            pass
                    await cleanup(status)
            return StreamingResponse(events(),media_type='text/event-stream',headers={'X-Accel-Buffering':'no','Cache-Control':'no-cache'})
        status='error'
        try:
            async with asyncio.timeout(settings.timeout):
                text=''.join([part async for part in iterator])
                if not text:
                    raise ProviderError('El proveedor devolvió una respuesta vacía.',502)
            status='ok'
            # Web adapters do not expose reliable token usage; omit rather than invent counts.
            return {'id':completion_id,'object':'chat.completion','created':created,'model':selected['model'],'provider':selected['model'].split('/')[0],'choices':[{'index':0,'message':{'role':'assistant','content':text},'finish_reason':'stop'}]}
        except Exception as exc:
            message,code,kind=safe_error(exc)
            return error_json(message,code,kind)
        finally:
            await cleanup(status)
    app.mount('/static',StaticFiles(directory=ROOT/'app/static'),name='static')
    @app.get('/')
    async def home():
        return FileResponse(ROOT/'app/static/index.html')
    return app

app=create_app()
