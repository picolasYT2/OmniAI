"""Persist key hashes, aggregate usage and encrypted OAuth state; never chat text."""
import base64
import json
import hashlib
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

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
    def create_key(self, name, rpm, daily):
        token = 'omni_live_' + secrets.token_urlsafe(32)
        row = dict(id=secrets.token_hex(12),name=name,prefix=token[:17],created=time.time(),active=1,rpm=rpm,daily=daily)
        with self.connection() as db:
            db.execute('INSERT INTO api_keys (id,name,digest,prefix,created,active,rpm,daily) VALUES (?,?,?,?,?,?,?,?)',
                       (row['id'],name,hashlib.sha256(token.encode()).hexdigest(),row['prefix'],row['created'],1,rpm,daily))
        return {**row, 'key':token}
    def resolve(self, token):
        with self.connection() as db:
            row = db.execute('SELECT id,name,prefix,created,active,rpm,daily FROM api_keys WHERE digest=? AND active=1', (hashlib.sha256(token.encode()).hexdigest(),)).fetchone()
            return dict(row) if row else None
    def keys(self):
        with self.connection() as db:
            return [dict(r) for r in db.execute('SELECT id,name,prefix,created,active,rpm,daily FROM api_keys ORDER BY created DESC').fetchall()]
    def revoke(self, key_id):
        with self.connection() as db:
            return db.execute('UPDATE api_keys SET active=0 WHERE id=? AND active=1', (key_id,)).rowcount > 0
    def reserve(self, key, model):
        now = time.time()
        with self.connection() as db:
            row = db.execute('SELECT active FROM api_keys WHERE id=?' + (' FOR UPDATE' if self.pg else ''), (key['id'],)).fetchone()
            if not row or not row['active']:
                raise ValueError('revoked')
            daily = db.execute('SELECT COUNT(*) AS n FROM calls WHERE key_id=? AND started>?', (key['id'],int(now//86400)*86400)).fetchone()['n']
            rpm = db.execute('SELECT COUNT(*) AS n FROM calls WHERE key_id=? AND started>?', (key['id'],now-60)).fetchone()['n']
            if rpm >= key['rpm'] or daily >= key['daily']:
                raise ValueError('quota')
            call_id = secrets.token_hex(12)
            db.execute('INSERT INTO calls (id,key_id,model,started,status) VALUES (?,?,?,?,?)', (call_id,key['id'],model,now,'running'))
            db.execute('DELETE FROM calls WHERE started<?', (now-30*86400,))
            return call_id
    def finish(self, call_id, status, duration):
        with self.connection() as db:
            db.execute('UPDATE calls SET status=?,duration=? WHERE id=?', (status,duration,call_id))
    def stats(self, key_id=None):
        since = time.time()-86400
        where = 'started>?' + (' AND key_id=?' if key_id else '')
        args = (since,key_id) if key_id else (since,)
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
