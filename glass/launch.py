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
            if not os.getenv("GEMINI_GUEST_URL"):
                config = Path(root) / "config.json"
                config.write_text(json.dumps({
                    "force_anonymous": True,
                    "default_model": "gemini-auto",
                    "temporary_chat_default": True,
                    "docs_access": "disabled",
                    "status_access": "disabled",
                    "cookie_watch_interval": 0,
                    "data_dir": root,
                    "request_timeout": 85,
                    "max_concurrent_generations": 2,
                }))
                env = {**os.environ, "GEMINI_PROXY_CONFIG": str(config), "GEMINI_PROXY_LOG_LEVEL": "ERROR"}
                # Only the public hub inherits Render credentials.
                for key in ("GLASS_DATABASE_URL", "GLASS_IP_SALT", "DUCKAPI_KEY",
                            "CHATGPT_PROXY_KEY", "OVH_API_KEY", "KILO_API_KEY"):
                    env.pop(key, None)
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
