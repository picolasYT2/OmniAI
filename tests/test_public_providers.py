import base64
import json
import uuid
import httpx
import pytest
from app.horde import Horde
from app.public_providers import PublicProviders, ProviderError
from app.config import Settings
from app.main import create_app
from fastapi.testclient import TestClient

DS='deepseek/DeepSeek-V4.1-Flash-1017'
BODY={'messages':[{'role':'user','content':'hola'}]}

@pytest.mark.asyncio
async def test_verified_deepseek_json_and_wrong_model():
    async def run(model):
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r:httpx.Response(
            200,json={'model':model,'choices':[{'message':{'content':'hola'}}]}))) as http:
            return [s async for s in PublicProviders(http,5).stream_one(DS,BODY)]
    assert await run('DeepSeek-V4.1-Flash-1017')==['hola']
    for model in ['other-model',None]:
        with pytest.raises(ProviderError,match='modelo'):
            await run(model)

@pytest.mark.asyncio
async def test_automatic_fallback_stops_once_text_is_sent(monkeypatch):
    async with httpx.AsyncClient() as http:
        p=PublicProviders(http,5)
        attempted=[]
        async def stream(key,body):
            attempted.append(key)
            if key=='gemini/guest':
                raise ProviderError('Cuota',429)
            yield 'hola'
            raise ProviderError('Corte',502)
        monkeypatch.setattr(p,'stream_one',stream)
        selected={}
        g=p.route(dict(BODY,model='auto'),selected)
        assert await anext(g)=='hola'
        with pytest.raises(ProviderError,match='Corte'):
            await anext(g)
        assert attempted==['gemini/guest',DS]
        assert selected['model']==DS
        with pytest.raises(ProviderError,match='Cuota'):
            _=[s async for s in p.route(dict(BODY,model='gemini/guest'),{})]
        assert attempted[-1]=='gemini/guest'

@pytest.mark.asyncio
async def test_horde_progress_ownership_and_final_file():
    identifier=str(uuid.uuid4())
    image=b'RIFF\x04\x00\x00\x00WEBP'
    calls=[]
    def upstream(req):
        assert req.headers['apikey']=='0000000000'
        calls.append(req.url.path)
        if req.method=='POST':
            assert json.loads(req.content)['r2'] is False
            return httpx.Response(202,json={'id':identifier})
        if '/check/' in req.url.path:
            return httpx.Response(200,json={'done':len(calls)>2,'queue_position':8})
        return httpx.Response(200,json={'generations':[{'img':base64.b64encode(image).decode()}]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as http:
        h=Horde(http)
        key=await h.submit('a','test')
        with pytest.raises(ProviderError): await h.check('b',key)
        assert (await h.check('a',key))['queue_position']==8
        h.jobs[key].checked=0
        assert (await h.check('a',key))['image_url'].endswith('/file')
        assert h.get('a',key).image==(image,'image/webp')

def test_public_routes_require_existing_app_key(tmp_path,monkeypatch):
    monkeypatch.delenv('RENDER',raising=False)
    cfg=Settings(admin_key='a'*40,data_dir=str(tmp_path))
    with TestClient(create_app(cfg)) as client:
        assert client.get('/healthz').status_code==200
        assert client.post('/api/images',json={'prompt':'test'}).status_code==401
        headers={'Authorization':'Bearer '+'a'*40}
        models=client.get('/v1/models',headers=headers).json()
        assert models['data'][0]['id']=='auto'
        assert any(p['state']=='unknown' for p in models['providers'] if p['id']=='chatgpt')
        assert client.post('/v1/chat/completions',json=dict(BODY,model='chatgpt/auto')).status_code==401

@pytest.mark.asyncio
async def test_gemini_error_frame_before_text_and_auto_fallback(monkeypatch):
    def send(req):
        return httpx.Response(200,json={'model':DS.split('/')[1],'choices':[{'message':{'content':'Desde DeepSeek'}}]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(send)) as http:
        p=PublicProviders(http,5)
        async def guest(messages):
            yield 'I encountered an error '
            yield 'doing what you asked. Could you try again?'
        monkeypatch.setattr(p,'gemini',guest)
        with pytest.raises(ProviderError,match='Gemini invitado no pudo'):
            await anext(p.stream_one('gemini/guest',BODY))
        p.health.clear()
        selected={}
        pieces=[s async for s in p.route(dict(BODY,model='auto'),selected)]
        assert pieces==['Desde DeepSeek'] and selected['model']==DS

@pytest.mark.asyncio
async def test_chatgpt_public_sse_request():
    def send(req):
        assert req.url.host=='chatgpt-proxy-chi-five.vercel.app'
        assert 'Authorization' not in req.headers
        body=json.loads(req.content)
        assert body['model']=='auto' and body['messages']==BODY['messages']
        return httpx.Response(200,headers={'Content-Type':'text/event-stream'},content='data: {"model":"auto","choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n')
    async with httpx.AsyncClient(transport=httpx.MockTransport(send)) as http:
        assert [s async for s in PublicProviders(http,5).stream_one('chatgpt/auto',BODY)]==['OK']
