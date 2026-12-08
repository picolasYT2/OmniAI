import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from threading import Lock

IP_DAILY = 5000
KEY_DAILY = 250
CHAT_DAILY = 50
ISSUE_DAILY = 10


class Store:
    def __init__(self):
        self.url = os.getenv("GLASS_DATABASE_URL")
        self.path = Path(os.getenv("GLASS_SQLITE_PATH", "./data/glass.sqlite3"))
        self.salt = os.getenv("GLASS_IP_SALT")
        self._ready = False
        self._init_lock = Lock()

    @staticmethod
    def digest(value):
        return hashlib.sha256(value.encode()).hexdigest()

    def ip_digest(self, ip):
        if not self.salt:
            return self.digest(ip)
        return hmac.new(self.salt.encode(), ip.encode(), hashlib.sha256).hexdigest()

    @contextmanager
    def connection(self):
        if self.url:
            import psycopg

            conn = psycopg.connect(self.url, connect_timeout=5)
        else:
            if os.getenv("RENDER") == "true":
                raise RuntimeError("GLASS_DATABASE_URL is required on Render")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(self.path, timeout=10)
        try:
            with conn:
                yield lambda sql, args=(): conn.execute(
                    sql.replace("?", "%s") if self.url else sql, args
                )
        finally:
            conn.close()

    def initialize(self):
        if self._ready:
            return
        with self._init_lock:
            if self._ready:
                return
            with self.connection() as execute:
                if self.url:
                    execute("SELECT pg_advisory_xact_lock(715622514)")
                execute("""CREATE TABLE IF NOT EXISTS glass_keys (
                    digest TEXT PRIMARY KEY
                )""")
                execute("""CREATE TABLE IF NOT EXISTS glass_usage (
                    scope TEXT NOT NULL,
                    identity TEXT NOT NULL,
                    day INTEGER NOT NULL,
                    count INTEGER NOT NULL,
                    PRIMARY KEY (scope, identity, day)
                )""")
                execute("CREATE INDEX IF NOT EXISTS glass_usage_day ON glass_usage(day)")
            self._ready = True

    @staticmethod
    def reserve(execute, scope, identity, day, limit):
        row = execute("""
            INSERT INTO glass_usage (scope, identity, day, count) VALUES (?, ?, ?, 1)
            ON CONFLICT (scope, identity, day) DO UPDATE SET count = glass_usage.count + 1
            WHERE glass_usage.count < ?
            RETURNING count
        """, (scope, identity, day, limit)).fetchone()
        return limit - row[0] if row else None

    def charge_ip(self, ip, day):
        self.initialize()
        with self.connection() as execute:
            if secrets.randbelow(512) == 0:
                execute("DELETE FROM glass_usage WHERE day < ?", (day - 2,))
            return self.reserve(execute, "ip", ip, day, IP_DAILY)

    def issue_key(self, ip, day):
        with self.connection() as execute:
            if self.reserve(execute, "issue", ip, day, ISSUE_DAILY) is None:
                return None
            token = "omni_live_" + secrets.token_urlsafe(32)
            execute("INSERT INTO glass_keys (digest) VALUES (?)", (self.digest(token),))
            return token

    def authenticate(self, token):
        if not token.startswith("omni_live_") or len(token) != 53:
            return None
        digest = self.digest(token)
        with self.connection() as execute:
            exists = execute("SELECT 1 FROM glass_keys WHERE digest = ?", (digest,)).fetchone()
        return digest if exists else None

    def charge_chat(self, ip, day, key):
        with self.connection() as execute:
            if key is None:
                return self.reserve(execute, "chat", ip, day, CHAT_DAILY)
            return self.reserve(execute, "key", key, day, KEY_DAILY)
