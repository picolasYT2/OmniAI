import asyncio,json
import pytest
from fastapi.testclient import TestClient
from app.config import Settings
from app.main import create_app
from app.providers import ProviderError, Providers, transcript
ADMIN='test-admin-'+('a'*40)
class FakeProviders:
    def __init__(self): self.mode='ok'; self.inputs=[]
    async def start(self): pass
    async def close(self): pass
    def status(self): return [dict(id='qwen',name='Qwen',configured=True)]
    async def discover(self): return [dict(id='qwen/test',name='Test',owned_by='qwen')],self.status()
    async def stream(self, body):
        self.inputs.append(body)
        if self.mode=='unconfigured': raise ProviderError('Falta conectar tu cuenta',503)
        if self.mode=='timeout': await asyncio.sleep(.1)
        yield 'Hola '
        if self.mode=='partial': raise RuntimeError('secret-provider-credential')
        yield 'Picolas'
@pytest.fixture
def client(tmp_path):
    provider=FakeProviders();app=create_app(Settings(admin_key=ADMIN,data_dir=str(tmp_path),timeout=.05),provider)
    with TestClient(app) as c:
        c.headers['Authorization']='Bearer '+ADMIN;c.provider=provider;yield c

def payload(**kwargs): return dict(model='qwen/test',messages=[dict(role='user',content='Hola')],**kwargs)
def issue(client,**kwargs):
    response=client.post('/api/admin/keys',json={'name':'Mi bot',**kwargs});assert response.status_code==201;return response.json()
def test_public_page_and_auth(client):
    assert client.get('/').status_code==200
    assert client.get('/healthz',headers={'Authorization':''}).status_code==200
    assert client.get('/v1/models',headers={'Authorization':''}).status_code==401
    assert client.get('/v1/models').json()['data'][0]['id']=='qwen/test'
    assert 'frame-ancestors' in client.get('/').headers['Content-Security-Policy']
def test_key_creation_revoke_and_permissions(client):
    key=issue(client);project={'Authorization':'Bearer '+key['key']}
    assert client.get('/api/admin/keys',headers=project).status_code==403
    assert key['key'] not in json.dumps(client.get('/api/admin/keys').json())
    assert client.get('/api/session',headers=project).json()['name']=='Mi bot'
    assert client.delete('/api/admin/keys/'+key['id']).status_code==200
    assert client.get('/v1/models',headers=project).status_code==401

def test_hash_only_quota_and_restart(client):
    key=issue(client,rpm=1);headers={'Authorization':'Bearer '+key['key']}
    assert client.post('/v1/chat/completions',headers=headers,json=payload()).status_code==200
    assert client.post('/v1/chat/completions',headers=headers,json=payload()).status_code==429
    db=client.app.state.store;assert key['key'].encode() not in db.path.read_bytes()
    from app.store import Store
    reopened=Store(Settings(data_dir=str(db.path.parent)))
    assert reopened.resolve(key['key'])['id']==key['id']
    with pytest.raises(ValueError,match='quota'):reopened.reserve(reopened.resolve(key['key']),'qwen/test')

def test_completion_and_multiturn(client):
    req=payload();assert client.post('/v1/chat/completions',json=req).json()['choices'][0]['message']['content']=='Hola Picolas'
    req['messages'] += [{'role':'assistant','content':'Hola Picolas'},{'role':'user','content':'¿Y ahora?'}]
    response=client.post('/v1/chat/completions',json=req);assert response.status_code==200
    assert len(client.provider.inputs[-1]['messages'])==3
    assert 'usage' not in response.json()
    assert client.app.state.active==0
    assert client.get('/api/usage').json()['successful']==2

def test_sse_frames_and_no_false_success(client):
    response=client.post('/v1/chat/completions',json=payload(stream=True))
    assert response.headers['content-type'].startswith('text/event-stream')
    frames=[json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ') and line!='data: [DONE]']
    assert frames[0]['choices'][0]['delta']['role']=='assistant'
    assert ''.join(f['choices'][0]['delta'].get('content','') for f in frames)=='Hola Picolas'
    assert frames[-1]['choices'][0]['finish_reason']=='stop'
    client.provider.mode='partial';failed=client.post('/v1/chat/completions',json=payload(stream=True)).text
    assert '"error"' in failed and '"finish_reason": "stop"' not in failed
    assert 'secret-provider-credential' not in failed
    assert client.app.state.active==0
    assert client.get('/api/usage').json()['successful']==1

def test_upstream_error_timeout_and_validation(client):
    client.provider.mode='unconfigured'
    assert client.post('/v1/chat/completions',json=payload()).status_code==503
    client.provider.mode='timeout'
    assert client.post('/v1/chat/completions',json=payload()).status_code==504
    assert client.app.state.active==0
    assert client.post('/v1/chat/completions',json={**payload(),'tools':[]}).status_code==400
    assert client.post('/v1/chat/completions',json={**payload(),'model':'nonexistent'}).status_code==404
    assert client.post('/v1/chat/completions',json={**payload(),'messages':[]}).status_code==400
    assert client.post('/api/admin/keys',json={'name':' ','rpm':0}).status_code==400

def test_body_limit_and_cors(client):
    assert client.post('/v1/chat/completions',content=b'x'*(1024*1024+1)).status_code==413
    assert 'access-control-allow-origin' not in client.get('/healthz',headers={'Origin':'https://unconfigured.example'}).headers

def test_project_usage_isolation(client):
    a=issue(client);b=issue(client)
    client.post('/v1/chat/completions',headers={'Authorization':'Bearer '+a['key']},json=payload())
    assert client.get('/api/usage',headers={'Authorization':'Bearer '+b['key']}).json()['requests']==0

def test_transcript_no_shared_conversation():
    assert transcript([{'role':'system','content':'Español'},{'role':'user','content':'Hola'}])=='[SYSTEM]\nEspañol\n\n[USER]\nHola'

@pytest.mark.asyncio
async def test_real_proxy_adapter(tmp_path,monkeypatch):
    import httpx
    monkeypatch.setenv('QWEN_BASE_URL','http://qwen.test/v1');monkeypatch.setenv('QWEN_UPSTREAM_KEY','upstream-secret');received=[]
    def transport(request):
        received.append(request)
        if request.url.path.endswith('/models'):return httpx.Response(200,json={'data':[{'id':'actual-model'}]})
        return httpx.Response(200,text='data: {"choices":[{"delta":{"content":"Respuesta del adaptador"}}]}\n\ndata: [DONE]\n\n')
    p=Providers(Settings(data_dir=str(tmp_path)));await p.http.aclose();p.http=httpx.AsyncClient(transport=httpx.MockTransport(transport))
    models,_=await p.discover();assert models[0]['id']=='qwen/actual-model'
    assert ''.join([x async for x in p.stream({**payload(),'model':'qwen/actual-model'})])=='Respuesta del adaptador'
    sent=json.loads(received[-1].content);assert sent['model']=='actual-model' and sent['stream'] is True
    assert received[-1].headers['authorization']=='Bearer upstream-secret'
    await p.http.aclose();p.http=httpx.AsyncClient(transport=httpx.MockTransport(lambda _:httpx.Response(200,text='data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')))
    with pytest.raises(ProviderError,match='cerró'):_=[x async for x in p.stream({**payload(),'model':'qwen/actual-model'})]
    await p.close()
