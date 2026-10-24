import asyncio
import json
import time
from urllib.parse import parse_qs

import httpx
import pytest
from app.config import Settings
from app.providers import Providers
from app.session_auth import QwenOAuth, DeepSeekSessionAuth, ProviderError, qwen_resource_url
from app.store import Store

ADMIN='test-only-admin-'+('a'*40)

def client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler),follow_redirects=False)

@pytest.mark.asyncio
async def test_qwen_refresh_rotation_encrypted_restart_and_concurrent_requests(tmp_path):
    requests=[]
    def transport(request):
        requests.append(request)
        assert request.url=='https://chat.qwen.ai/api/v1/oauth2/token'
        form=parse_qs(request.content.decode())
        assert form['grant_type']==['refresh_token']
        assert form['client_id']==['f0304373b74a44d2b584a3fb70ca9e56']
        assert form['refresh_token']==['initial-refresh' if len(requests)==1 else 'rotated-refresh']
        return httpx.Response(200,json={'access_token':'access-'+str(len(requests)),'refresh_token':'rotated-refresh','expires_in':3600,'resource_url':'portal.qwen.ai'})
    settings=Settings(admin_key=ADMIN,data_dir=str(tmp_path));store=Store(settings)
    async with client(transport) as http:
        auth=QwenOAuth(http,'initial-refresh',store)
        found=await asyncio.gather(*(auth.credentials() for _ in range(8)))
        assert len(requests)==1 and len(set(found))==1
        assert found[0]==('access-1','https://portal.qwen.ai/v1')
        restarted=QwenOAuth(http,'initial-refresh',Store(settings))
        assert await restarted.credentials()==found[0]
        assert len(requests)==1
        await restarted.credentials(rejected_token='access-1')
        assert len(requests)==2
        # Another request rejected with the old token reuses the new one.
        assert (await restarted.credentials(rejected_token='access-1'))[0]=='access-2'
        assert len(requests)==2
    db=store.path.read_bytes()
    assert b'initial-refresh' not in db and b'rotated-refresh' not in db and b'access-1' not in db

@pytest.mark.asyncio
@pytest.mark.parametrize('status,data',[(400,{'error':'invalid_grant','secret':'must-not-leak'}),(200,{'access_token':'secret-but-no-expiry'}),(200,{'access_token':'secret','expires_in':3600,'resource_url':'https://evil.example'}),(302,{})])
async def test_qwen_invalid_response_does_not_expose_or_persist_tokens(tmp_path,status,data):
    store=Store(Settings(admin_key=ADMIN,data_dir=str(tmp_path)))
    async with client(lambda _:httpx.Response(status,json=data)) as http:
        auth=QwenOAuth(http,'seed-secret',store)
        with pytest.raises(ProviderError) as exc:
            await auth.credentials()
        assert 'seed-secret' not in str(exc.value) and 'must-not-leak' not in str(exc.value)
        assert store.load_auth(auth.cache_id) is None

@pytest.mark.parametrize('url',['http://portal.qwen.ai','https://portal.qwen.ai.evil.example','https://user:password@portal.qwen.ai','https://portal.qwen.ai:8080','https://portal.qwen.ai/?token=secret','https://portal.qwen.ai/../../escape'])
def test_qwen_resource_validation(url):
    with pytest.raises(ProviderError):qwen_resource_url(url)

@pytest.mark.asyncio
async def test_qwen_invalid_grant_rate_limit_and_refresh_before_expiry():
    calls=[]
    def handler(request):
        calls.append(request)
        return httpx.Response(200,json={'access_token':'new-access','expires_in':3600})
    async with client(handler) as http:
        auth=QwenOAuth(http,'seed');auth.state={'access_token':'expired','expires_at':time.time()+5,'refresh_token':'refresh'}
        assert (await auth.credentials())[0]=='new-access'
        assert len(calls)==1
    async with client(lambda _:httpx.Response(429,json={'secret':'private'})) as http:
        with pytest.raises(ProviderError) as exc:await QwenOAuth(http,'seed').credentials()
        assert exc.value.code==429 and 'private' not in str(exc.value)

@pytest.mark.asyncio
async def test_deepseek_cookie_exchange_headers_cache_and_force(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_DS_SESSION_ID','cookie-value');monkeypatch.delenv('DEEPSEEK_USER_TOKEN',raising=False)
    monkeypatch.setenv('DEEPSEEK_COOKIES','d_id=device; aws-waf-token=own-token')
    calls=[]
    def handler(request):
        calls.append(request)
        assert request.url=='https://chat.deepseek.com/api/v0/users/current'
        assert 'ds_session_id=cookie-value' in request.headers['cookie']
        assert 'aws-waf-token=own-token' in request.headers['cookie']
        assert 'authorization' not in request.headers  # Never treat a cookie as a Bearer token.
        return httpx.Response(200,json={'code':0,'data':{'biz_code':0,'biz_data':{'token':'derived-token'}}})
    async with client(handler) as http:
        auth=DeepSeekSessionAuth(http)
        session=await auth.session();assert session.token=='derived-token'
        assert session.cookies['ds_session_id']=='cookie-value'
        assert await auth.session() is session and len(calls)==1
        await auth.session(force=True);assert len(calls)==2

@pytest.mark.asyncio
async def test_deepseek_cookie_rejected_requires_user_token_no_false_success(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_DS_SESSION_ID','private-cookie');monkeypatch.delenv('DEEPSEEK_USER_TOKEN',raising=False)
    async with client(lambda _:httpx.Response(200,json={'code':40003,'msg':'private-cookie','data':{'biz_data':{'token':'must-not-use'}}})) as http:
        auth=DeepSeekSessionAuth(http)
        with pytest.raises(ProviderError,match='DEEPSEEK_USER_TOKEN') as exc:await auth.session()
        assert 'private-cookie' not in str(exc.value)
        assert auth.cached is None

@pytest.mark.asyncio
async def test_deepseek_user_token_input_and_business_error(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_DS_SESSION_ID','own-cookie');monkeypatch.setenv('DEEPSEEK_USER_TOKEN','{"value":"own-user-token","__version":"0"}')
    def handler(request):
        assert request.headers['authorization']=='Bearer own-user-token'
        return httpx.Response(200,json={'code':0,'data':{'biz_code':1,'biz_data':{'token':'do-not-use'}}})
    async with client(handler) as http:
        with pytest.raises(ProviderError):await DeepSeekSessionAuth(http).session()

@pytest.mark.asyncio
async def test_new_auth_routes_streaming_and_one_retry(monkeypatch,tmp_path):
    monkeypatch.setenv('QWEN_REFRESH_TOKEN','refresh');monkeypatch.delenv('QWEN_BASE_URL',raising=False)
    calls=[]
    def handler(request):
        calls.append(request)
        if request.url.path.endswith('/oauth2/token'):
            count=sum(x.url.path.endswith('/oauth2/token') for x in calls)
            return httpx.Response(200,json={'access_token':'access-'+str(count),'expires_in':3600,'resource_url':'portal.qwen.ai'})
        if request.url.path.endswith('/models'):
            return httpx.Response(200,json={'data':[{'id':'account-model'}]})
        if request.headers['authorization']=='Bearer access-1':return httpx.Response(401,json={})
        assert request.headers['authorization']=='Bearer access-2'
        assert json.loads(request.content)['model']=='account-model'
        return httpx.Response(200,text='data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n')
    p=Providers(Settings(data_dir=str(tmp_path)))
    await p.http.aclose();p.http=client(handler);p.qwen_oauth.http=p.http
    try:
        models,_=await p.discover();assert models[0]['id']=='qwen/account-model'
        answer=''.join([s async for s in p.stream({'model':'qwen/account-model','messages':[{'role':'user','content':'hola'}]})])
        assert answer=='OK'
        assert sum(x.url.path.endswith('/chat/completions') for x in calls)==2
        assert sum(x.url.path.endswith('/oauth2/token') for x in calls)==2
    finally:await p.close()

@pytest.mark.asyncio
async def test_no_model_list_invented_for_oauth_and_manual_catalog(monkeypatch,tmp_path):
    monkeypatch.setenv('QWEN_REFRESH_TOKEN','seed');monkeypatch.delenv('QWEN_BASE_URL',raising=False)
    def handler(request):
        if request.url.path.endswith('/oauth2/token'):return httpx.Response(200,json={'access_token':'access','expires_in':3600})
        return httpx.Response(404,json={})
    p=Providers(Settings(data_dir=str(tmp_path)));await p.http.aclose();p.http=client(handler);p.qwen_oauth.http=p.http
    try:
        models,reports=await p.discover();assert models==[]
        assert 'QWEN_OAUTH_MODELS' in next(x for x in reports if x['id']=='qwen')['detail']
        monkeypatch.setenv('QWEN_OAUTH_MODELS','my-account-model')
        models,reports=await p.discover();assert models[0]['id']=='qwen/my-account-model'
        assert next(x for x in reports if x['id']=='qwen')['state']=='configured'
    finally:await p.close()

@pytest.mark.asyncio
async def test_external_qwen_still_has_priority(monkeypatch,tmp_path):
    monkeypatch.setenv('QWEN_BASE_URL','https://my-bridge.example/v1');monkeypatch.setenv('QWEN_REFRESH_TOKEN','seed')
    p=Providers(Settings(data_dir=str(tmp_path)))
    try:assert p.qwen_oauth is None and p.qwen_url=='https://my-bridge.example/v1'
    finally:await p.close()

@pytest.mark.asyncio
async def test_deepseek_direct_stream_receives_derived_session_and_retries_once(monkeypatch,tmp_path):
    from types import SimpleNamespace
    from deepseek import client as deepseek_module
    monkeypatch.setenv('DEEPSEEK_DS_SESSION_ID','own-cookie')
    monkeypatch.delenv('DEEPSEEK_USER_TOKEN',raising=False)
    exchanges=[];sessions=[];closed=[]
    def transport(request):
        exchanges.append(request)
        return httpx.Response(200,json={'code':0,'data':{'biz_data':{'token':'derived-'+str(len(exchanges))}}})
    class DirectClient:
        def __init__(self,session,allow_interactive):
            assert allow_interactive is False
            self._http=SimpleNamespace(timeout=None)
            self.session=session;sessions.append(session)
        def stream(self,prompt,**kwargs):
            assert kwargs['model']=='default' and '[USER]\nhola'==prompt
            if len(sessions)==1:
                response=httpx.Response(401,request=httpx.Request('POST','https://chat.deepseek.com/api/v0/chat_session/create'))
                raise httpx.HTTPStatusError('expired',request=response.request,response=response)
            return iter(['hola'])
        def close(self):closed.append(self)
    monkeypatch.setattr(deepseek_module,'DeepSeekClient',DirectClient)
    p=Providers(Settings(data_dir=str(tmp_path)));await p.http.aclose();p.http=client(transport);p.deepseek_auth.http=p.http
    try:
        answer=''.join([s async for s in p.stream({'model':'deepseek/deepseek-chat','messages':[{'role':'user','content':'hola'}]})])
        assert answer=='hola' and len(exchanges)==2 and len(sessions)==2 and len(closed)==2
        assert sessions[0].token=='derived-1' and sessions[1].token=='derived-2'
        assert sessions[0].cookies['ds_session_id']=='own-cookie'
    finally:await p.close()

@pytest.mark.asyncio
async def test_qwen_second_401_is_not_retried_forever(monkeypatch,tmp_path):
    monkeypatch.setenv('QWEN_REFRESH_TOKEN','refresh');monkeypatch.delenv('QWEN_BASE_URL',raising=False)
    calls=[]
    def handler(request):
        calls.append(request)
        if request.url.path.endswith('/oauth2/token'):return httpx.Response(200,json={'access_token':'access','expires_in':3600})
        return httpx.Response(401,json={'private':'not-exposed'})
    p=Providers(Settings(data_dir=str(tmp_path)));await p.http.aclose();p.http=client(handler);p.qwen_oauth.http=p.http
    try:
        with pytest.raises(ProviderError) as exc:_=[s async for s in p.stream({'model':'qwen/test','messages':[{'role':'user','content':'hola'}]})]
        assert len(calls)==4 and 'not-exposed' not in str(exc.value)
    finally:await p.close()


def test_rotated_admin_cannot_decrypt_oauth_state(tmp_path):
    settings=Settings(admin_key=ADMIN,data_dir=str(tmp_path));store=Store(settings)
    store.save_auth('credential',{'refresh_token':'private'})
    rotated=Store(Settings(admin_key='different-admin-'+('b'*40),data_dir=str(tmp_path)))
    with pytest.raises(RuntimeError,match='OMNI_ADMIN_KEY'):rotated.load_auth('credential')
