FROM python:3.12-slim-bookworm
ARG DUCKAPI_REVISION=5b1b33bb2df24aa33cc97c145fb0a3a95af70f98
ENV PYTHONUNBUFFERED=1 DUCKAI_CHROME_PATH=/usr/bin/google-chrome \
    DUCKAI_NEW_CHAT=1 DUCKAI_PREWARM=0 DUCKAI_TOOL_ROUTING=0
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git \
    && curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o /tmp/chrome.deb \
    && apt-get install -y --no-install-recommends /tmp/chrome.deb \
    && rm -rf /var/lib/apt/lists/* /tmp/chrome.deb
WORKDIR /app
RUN git init . \
    && git fetch --depth 1 https://github.com/hirotomasato/duckapi.git "$DUCKAPI_REVISION" \
    && git checkout --detach FETCH_HEAD \
    && rm -rf .git \
    && pip install --no-cache-dir -r requirements.txt \
    && useradd -m -u 10001 duckapi
COPY glass/duck/public_api.py glass/duck-models.json /app/
USER duckapi
CMD ["sh", "-c", "exec python -m uvicorn public_api:app --host 0.0.0.0 --port ${PORT:-8080}"]
