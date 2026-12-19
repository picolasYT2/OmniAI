"""Render backend for a single verified Qwen Web text model."""

import base64
import binascii
import hmac
import json
import logging
import os
import time
from http.cookiejar import DefaultCookiePolicy

import requests
from flask import Flask, Response, jsonify, request
from qwen_webapi.core import RequestManager

MODEL = "qwen3-max"
TOKEN = os.environ.get("QWEN_AUTH_TOKEN", "").strip()
BRIDGE_KEY = os.environ.get("QWEN_WEB_BRIDGE_KEY", "").strip()

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024
logging.getLogger("qwen_webapi").disabled = True
for name in ("core", "utils", "api"):
    logging.getLogger("qwen_webapi." + name).disabled = True


def jwt_expiry():
    if not TOKEN:
        return 0
    payload = TOKEN.split(".")[1]
    return float(json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["exp"])


try:
    expires_at = jwt_expiry()
except (ValueError, KeyError, TypeError, IndexError, binascii.Error):
    expires_at = 0

verified_until = 0
failed_until = 0
last_failure = None


class NoCookies(DefaultCookiePolicy):
    def set_ok(self, cookie, request):
        return False


class QwenSession(requests.Session):
    def request(self, method, url, **kwargs):
        kwargs.setdefault("timeout", (5, 18))
        kwargs["allow_redirects"] = False
        response = super().request(method, url, **kwargs)
        if response.is_redirect:
            response.close()
            raise requests.exceptions.HTTPError(response=response)
        return response


class QwenWebError(Exception):
    def __init__(self, code, status=503):
        self.code = code
        self.status = status


@app.errorhandler(QwenWebError)
def fail(error):
    return jsonify(error={"code": error.code}), error.status


@app.before_request
def authorize():
    if request.path == "/health":
        return None
    authorization = request.headers.get("Authorization", "")
    auth_ok = hmac.compare_digest(authorization.encode(), ("Bearer " + BRIDGE_KEY).encode())
    if not BRIDGE_KEY or not auth_ok:
        return jsonify(error={"code": "qwen_web_bridge_auth"}), 401
    if not TOKEN:
        raise QwenWebError("qwen_web_token_missing")
    if not expires_at or time.time() >= expires_at:
        raise QwenWebError("qwen_web_token_expired")
    return None


def complete(prompt):
    try:
        with QwenSession() as session:
            session.cookies.set_policy(NoCookies())
            manager = RequestManager(TOKEN, "https://chat.qwen.ai", {}, session=session)
            manager.initialize()
            if MODEL not in manager.models_info:
                raise QwenWebError("qwen_web_model_unavailable")
            result = manager.chat_completions(
                {"model": MODEL, "messages": [{"role": "user", "content": prompt}]}
            )
            content = result["choices"][0]["message"]["content"]
            if not isinstance(content, str) or not content.strip():
                raise QwenWebError("qwen_web_empty_response")
            return result, content
    except QwenWebError:
        raise
    except Exception as error:
        cause = error
        while cause is not None:
            response = getattr(cause, "response", None)
            if response is not None and response.status_code in (401, 403):
                raise QwenWebError("qwen_web_rejected") from None
            if isinstance(cause, requests.exceptions.Timeout):
                raise QwenWebError("qwen_web_timeout") from None
            cause = cause.__cause__
        raise QwenWebError("qwen_web_upstream_error") from None


def verify():
    global verified_until, failed_until, last_failure
    now = time.time()
    if verified_until > now:
        return
    if failed_until > now and last_failure:
        raise QwenWebError(last_failure)
    try:
        _, reply = complete("Respondé solamente con la palabra PONG.")
        if reply.strip().strip(".!").upper() != "PONG":
            raise QwenWebError("qwen_web_empty_response")
    except QwenWebError as error:
        failed_until = min(expires_at, time.time() + 30)
        last_failure = error.code
        raise
    verified_until = min(expires_at, time.time() + 300)


@app.get("/health")
def health():
    return jsonify(status="ok")


@app.get("/v1/models")
def models():
    verify()
    return jsonify(object="list", data=[{"id": MODEL, "object": "model", "owned_by": "qwen"}])


@app.post("/v1/chat/completions")
def chat():
    global verified_until, failed_until, last_failure
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or data.get("model") != MODEL:
        raise QwenWebError("qwen_web_model_unavailable", 404)
    messages = data.get("messages")
    if not isinstance(messages, list) or not messages or any(
        not isinstance(row, dict)
        or row.get("role") not in ("system", "developer", "user", "assistant")
        or not isinstance(row.get("content"), str)
        for row in messages
    ) or data.get("tools"):
        raise QwenWebError("qwen_web_text_only", 400)
    verify()
    prompt = messages[0]["content"] if len(messages) == 1 else "\n\n".join(
        f"{row['role']}: {row['content']}" for row in messages
    )
    try:
        result, content = complete(prompt)
    except QwenWebError as error:
        verified_until = 0
        failed_until = min(expires_at, time.time() + 30)
        last_failure = error.code
        raise
    if not data.get("stream"):
        return jsonify(result)

    chunk = {key: result[key] for key in ("id", "created", "model")}
    chunk["object"] = "chat.completion.chunk"
    chunk["choices"] = [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}]
    first = json.dumps(chunk, ensure_ascii=False)
    chunk["choices"] = [{"index": 0, "delta": {}, "finish_reason": "stop"}]
    last = json.dumps(chunk, ensure_ascii=False)
    return Response(f"data: {first}\n\ndata: {last}\n\ndata: [DONE]\n\n", mimetype="text/event-stream")
