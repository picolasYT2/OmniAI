from fastapi.testclient import TestClient
from app.config import Settings
from app.main import create_app
from app.public_providers import PublicProviders

def test_account_login_project_ownership_and_shared_quota(tmp_path,monkeypatch):
    monkeypatch.delenv('RENDER',raising=False)
    app=create_app(Settings(admin_key='s'*40,data_dir=str(tmp_path)))
    password='A password for tests only!'
    async def reply(self, body, selected):
        yield 'Listo'
    monkeypatch.setattr(PublicProviders,'route',reply)
    with TestClient(app) as client:
        def register(username):
            response=client.post('/api/accounts/register',json=dict(username=username,password=password))
            assert response.status_code==201
            return {'Authorization':'Bearer '+response.json()['token']}
        owner=register('owner123')
        stranger=register('other456')
        root={'Authorization':'Bearer '+'s'*40}
        assert client.post('/api/accounts/login',json=dict(username='owner123',password='a different password')).status_code==401
        response=client.post('/api/accounts/login',json=dict(username='Owner123',password=password))
        assert response.status_code==200
        assert client.get('/api/session',headers={'Authorization':'Bearer '+response.json()['token']}).json()['name']=='owner123'
        path='/api/account/keys'
        key=client.post(path,headers=owner,json={'name':'Mi Bot','rpm':120,'daily':10000}).json()
        another=client.post(path,headers=owner,json={'name':'App'}).json()
        bearer=lambda row: {'Authorization':'Bearer '+row['key']}
        assert key['rpm']==5 and key['daily']==50
        assert client.get(path,headers=stranger).json()['data']==[]
        assert client.get(path,headers=bearer(key)).status_code==403
        assert client.delete(path+'/'+key['id'],headers=stranger).status_code==404
        assert len(client.get('/api/admin/keys',headers=root).json()['data'])==2
        assert client.get('/api/admin/keys',headers=owner).status_code==403
        messages=[{'role':'user','content':'hola'}]
        payload=dict(model='auto',messages=messages)
        assert client.post('/v1/chat/completions',headers=owner,json=dict(model='qwen/privado',messages=messages)).status_code==404
        for auth in (owner,owner,bearer(key),bearer(key),bearer(another)):
            assert client.post('/v1/chat/completions',headers=auth,json=payload).status_code==200
        assert client.post('/v1/chat/completions',headers=bearer(another),json=payload).status_code==429
        assert client.delete(path+'/'+key['id'],headers=owner).status_code==200
        assert client.get('/api/session',headers=bearer(key)).status_code==401
        assert client.delete('/api/accounts/session',headers=owner).status_code==200
        assert client.get('/api/session',headers=owner).status_code==401
