import json
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path


def main():
    proxy = None
    with tempfile.TemporaryDirectory(prefix="gemini-guest-") as root:
        try:
            config = Path(root) / "config.json"
            config.write_text(json.dumps({
                "force_anonymous": True,
                "default_model": "gemini-auto",
                "temporary_chat_default": True,
                "docs_access": "disabled",
                "status_access": "disabled",
                "cookie_watch_interval": 0,
                "connection_timeout": 35,
                "request_timeout": 72,
                "zombie_stream_timeout": 45,
                "data_dir": root,
                "max_concurrent_generations": 2,
            }))
            env = {
                "PATH": os.environ.get("PATH", os.defpath),
                "HOME": root,
                "PYTHONUNBUFFERED": "1",
                "GEMINI_PROXY_CONFIG": str(config),
                "GEMINI_PROXY_LOG_LEVEL": "ERROR",
            }
            proxy = subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
                 "--port", "8085", "--no-access-log"],
                cwd="/opt/gemini", env=env,
            )
            hub = subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "hub:app", "--host", "0.0.0.0",
                 "--port", os.getenv("PORT", "10000"), "--no-proxy-headers"],
            )
            signal.signal(signal.SIGTERM, lambda *_: hub.terminate())
            signal.signal(signal.SIGINT, lambda *_: hub.terminate())
            return hub.wait()
        finally:
            if proxy is not None:
                proxy.terminate()
                try:
                    proxy.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proxy.kill()
                    proxy.wait()


if __name__ == "__main__":
    sys.exit(main())
