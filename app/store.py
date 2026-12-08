"""Persist key hashes, aggregate usage and encrypted OAuth state; never chat text."""
import base64
import json
import hashlib
import hmac
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

FREE_RPM, FREE_DAILY, FREE_KEYS = 5, 50, 5
_SESSIONS_AGE = 86400

def password_digest(password,salt):
    return hashlib.scrypt(password.encode(),salt=bytes.fromhex(salt),n=2**15,r=8,p=1,maxmem=64*1024*1024).hex()

class Store:
    def __init__(self, settings):
        self.auth_key = settings.admin_key
        self.pg = bool(settings.database_url)
        self.url = settings.database_url
        self.path = Path(settings.data_dir) / 'omni.sqlite3'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        with self.connection() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS api_keys (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT UNIQUE NOT NULL,
                prefix TEXT NOT NULL, created DOUBLE PRECISION NOT NULL,
                active INTEGER NOT NULL DEFAULT 1, rpm INTEGER NOT NULL, daily INTEGER NOT NULL)''')
            db.execute('''CREATE TABLE IF NOT EXISTS calls (
                id TEXT PRIMARY KEY, key_id TEXT NOT NULL, model TEXT NOT NULL,
                started DOUBLE PRECISION NOT NULL, status TEXT NOT NULL,
                duration DOUBLE PRECISION NOT NULL DEFAULT 0)''')
            db.execute('CREATE INDEX IF NOT EXISTS calls_key_time ON calls (key_id, started)')
            db.execute('CREATE TABLE IF NOT EXISTS provider_auth (id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS key_owners (key_id TEXT PRIMARY KEY, owner TEXT NOT NULL)')
            db.execute('CREATE INDEX IF NOT EXISTS key_owners_by_owner ON key_owners (owner, key_id)')
            db.execute('CREATE TABLE IF NOT EXISTS account_sessions (digest TEXT PRIMARY KEY, owner TEXT NOT NULL, expires DOUBLE PRECISION NOT NULL)')
    @contextmanager
    def connection(self):
        with self.lock:
            if self.pg:
                import psycopg
                from psycopg.rows import dict_row
                conn = psycopg.connect(self.url, row_factory=dict_row, connect_timeout=10)
            else:
                conn = sqlite3.connect(self.path, timeout=15)
                conn.row_factory = sqlite3.Row
            class DB:
                def execute(_, sql, args=()):
                    return conn.execute(sql.replace('?', '%s') if self.pg else sql, args)
            try:
                yield DB()
                conn.commit()
            except BaseException:
                conn.rollback()
                raise
            finally:
                conn.close()
    def signup(self, username, password):
        owner, salt = 'acct_'+secrets.token_hex(16), secrets.token_hex(16)
        digest = password_digest(password,salt)
        with self.connection() as db:
            row=db.execute('INSERT INTO accounts (id,username,salt,password_hash) VALUES (?,?,?,?) ON CONFLICT(username) DO NOTHING', (owner,username,salt,digest))
            if not row.rowcount:
                raise ValueError('username')
            db.execute('INSERT INTO api_keys (id,name,digest,prefix,created,active,rpm,daily) VALUES (?,?,?,?,?,?,?,?)', (owner,username,secrets.token_hex(32),'account',time.time(),1,FREE_RPM,FREE_DAILY))
        return self.start_session(owner)

    def login(self, username, password):
        with self.connection() as db:
            account=db.execute('SELECT id,salt,password_hash FROM accounts WHERE username=?',(username,)).fetchone()
        digest=password_digest(password,account['salt'] if account else '0'*32)
        if not hmac.compare_digest(digest,account['password_hash'] if account else '0'*128) or not account:
            return None
        return self.start_session(account['id'])

    def start_session(self, owner):
        token='omni_session_'+secrets.token_urlsafe(32)
        with self.connection() as db:
            db.execute('DELETE FROM account_sessions WHERE expires<?',(time.time(),))
            db.execute('INSERT INTO account_sessions (digest,owner,expires) VALUES (?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),owner,time.time()+_SESSIONS_AGE))
        return token

    def end_session(self, token):
        with self.connection() as db:
            db.execute('DELETE FROM account_sessions WHERE digest=?',(hashlib.sha256(token.encode()).hexdigest(),))

    def create_key(self, name, rpm, daily, owner=None):
        token = 'omni_live_' + secrets.token_urlsafe(32)
        row = dict(id=secrets.token_hex(12),name=name,prefix=token[:17],created=time.time(),active=1,rpm=rpm,daily=daily)
        with self.connection() as db:
            if owner:
                db.execute('SELECT id FROM accounts WHERE id=?'+(' FOR UPDATE' if self.pg else ''),(owner,)).fetchone()
                count=db.execute('SELECT COUNT(*) AS n FROM key_owners o JOIN api_keys k ON k.id=o.key_id WHERE o.owner=? AND k.active=1',(owner,)).fetchone()['n']
                if count>=FREE_KEYS:
                    raise ValueError('key_limit')
            db.execute('INSERT INTO api_keys (id,name,digest,prefix,created,active,rpm,daily) VALUES (?,?,?,?,?,?,?,?)',
                       (row['id'],name,hashlib.sha256(token.encode()).hexdigest(),row['prefix'],row['created'],1,rpm,daily))
            if owner:
                db.execute('INSERT INTO key_owners (key_id,owner) VALUES (?,?)',(row['id'],owner))
        return {**row, 'key':token}
    def resolve(self, token):
        with self.connection() as db:
            digest=hashlib.sha256(token.encode()).hexdigest()
            if token.startswith('omni_session_'):
                row=db.execute('SELECT k.id,k.name,k.rpm,k.daily,s.owner FROM account_sessions s JOIN api_keys k ON s.owner=k.id WHERE s.digest=? AND s.expires>? AND k.active=1',(digest,time.time())).fetchone()
                return {**dict(row),'account_session':True} if row else None
            row = db.execute('SELECT k.id,k.name,k.prefix,k.created,k.active,k.rpm,k.daily,o.owner FROM api_keys k LEFT JOIN key_owners o ON o.key_id=k.id WHERE k.digest=? AND k.active=1', (digest,)).fetchone()
            return dict(row) if row else None
    def keys(self, owner=None):
        with self.connection() as db:
            sql='SELECT id,name,prefix,created,active,rpm,daily FROM api_keys WHERE '
            return [dict(r) for r in db.execute(sql+('id IN (SELECT key_id FROM key_owners WHERE owner=?)' if owner else "id NOT LIKE 'acct_%'")+' ORDER BY created DESC',(owner,) if owner else ()).fetchall()]
    def revoke(self, key_id, owner=None):
        with self.connection() as db:
            condition=' AND id IN (SELECT key_id FROM key_owners WHERE owner=?)' if owner else " AND id NOT LIKE 'acct_%'"
            return db.execute('UPDATE api_keys SET active=0 WHERE id=? AND active=1'+condition, (key_id,owner) if owner else (key_id,)).rowcount > 0
    def reserve(self, key, model):
        now = time.time()
        with self.connection() as db:
            owner=key.get('owner')
            if owner and self.pg:
                db.execute('SELECT id FROM accounts WHERE id=? FOR UPDATE',(owner,)).fetchone()
            row = db.execute('SELECT active FROM api_keys WHERE id=?' + (' FOR UPDATE' if self.pg else ''), (key['id'],)).fetchone()
            if not row or not row['active']:
                raise ValueError('revoked')
            daily = db.execute('SELECT COUNT(*) AS n FROM calls WHERE key_id=? AND started>?', (key['id'],int(now//86400)*86400)).fetchone()['n']
            rpm = db.execute('SELECT COUNT(*) AS n FROM calls WHERE key_id=? AND started>?', (key['id'],now-60)).fetchone()['n']
            if rpm >= key['rpm'] or daily >= key['daily']:
                raise ValueError('quota')
            if owner:
                day=int(now//86400)*86400
                usage=db.execute('SELECT COALESCE(SUM(CASE WHEN started>? THEN 1 ELSE 0 END),0) AS day_count, COALESCE(SUM(CASE WHEN started>? THEN 1 ELSE 0 END),0) AS minute_count FROM calls WHERE started>? AND (key_id=? OR key_id IN (SELECT key_id FROM key_owners WHERE owner=?))',(day,now-60,min(day,now-60),owner,owner)).fetchone()
                if usage['minute_count']>=FREE_RPM or usage['day_count']>=FREE_DAILY:
                    raise ValueError('quota')
            call_id = secrets.token_hex(12)
            db.execute('INSERT INTO calls (id,key_id,model,started,status) VALUES (?,?,?,?,?)', (call_id,key['id'],model,now,'running'))
            db.execute('DELETE FROM calls WHERE started<?', (now-30*86400,))
            return call_id
    def finish(self, call_id, status, duration):
        with self.connection() as db:
            db.execute('UPDATE calls SET status=?,duration=? WHERE id=?', (status,duration,call_id))
    def stats(self, key_id=None, owner=None):
        since = time.time()-86400
        where = 'started>?' + (' AND key_id=?' if key_id else '')
        args = (since,key_id) if key_id else (since,)
        if owner:
            where='started>? AND (key_id=? OR key_id IN (SELECT key_id FROM key_owners WHERE owner=?))'
            args=(since,owner,owner)
        with self.connection() as db:
            summary = dict(db.execute('SELECT COUNT(*) AS requests, COALESCE(SUM(CASE WHEN status=\'ok\' THEN 1 ELSE 0 END),0) AS successful, COALESCE(AVG(duration),0) AS avg_seconds FROM calls WHERE '+where,args).fetchone())
            summary['models'] = [dict(r) for r in db.execute('SELECT model, COUNT(*) AS requests FROM calls WHERE '+where+' GROUP BY model ORDER BY requests DESC',args).fetchall()]
            summary['recent'] = [dict(r) for r in db.execute('SELECT model,started,status,duration FROM calls WHERE '+where+' ORDER BY started DESC LIMIT 12',args).fetchall()]
            return summary

    def auth_cipher(self):
        from cryptography.fernet import Fernet
        if len(self.auth_key)<32:
            raise ValueError('OMNI_ADMIN_KEY is required to persist provider credentials')
        key=base64.urlsafe_b64encode(hashlib.sha256(('omni-provider-auth:'+self.auth_key).encode()).digest())
        return Fernet(key)
    def load_auth(self, cache_id):
        with self.connection() as db:
            row=db.execute('SELECT ciphertext FROM provider_auth WHERE id=?',(cache_id,)).fetchone()
        if row is None:
            return None
        try:
            return json.loads(self.auth_cipher().decrypt(row['ciphertext'].encode()))
        except Exception:
            raise RuntimeError('No se pudo leer el estado OAuth. Restaurá OMNI_ADMIN_KEY o iniciá una sesión nueva.') from None
    def save_auth(self, cache_id, state):
        ciphertext=self.auth_cipher().encrypt(json.dumps(state).encode()).decode()
        with self.connection() as db:
            db.execute('INSERT INTO provider_auth (id,ciphertext) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext',(cache_id,ciphertext))
