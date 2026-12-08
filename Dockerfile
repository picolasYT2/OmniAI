# syntax=docker/dockerfile:1
FROM golang:1.27.3-bookworm AS qwen-builder
ARG QWEN_COMMIT=799e975800016e666024a6ff513bf48cf2244b2b
WORKDIR /src
RUN git init . && git remote add origin https://github.com/YuJunZhiXue/qwen2API.git \
    && git fetch --depth 1 origin "$QWEN_COMMIT" && git checkout --detach FETCH_HEAD
# Internal adapter: expose only the OmniAI API port, never the upstream admin UI.
RUN sed -i 's/addr := fmt.Sprintf(":%d", settings.Port)/addr := fmt.Sprintf("127.0.0.1:%d", settings.Port)/' backend/main.go \
    && grep -F 'addr := fmt.Sprintf("127.0.0.1:%d", settings.Port)' backend/main.go
RUN cd backend && CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/qwen2api .

FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PORT=10000 DATA_DIR=/app/data
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && apt-get clean && find /var/lib/apt/lists -mindepth 1 -delete
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY --from=qwen-builder /out/qwen2api /usr/local/bin/qwen2api
COPY --from=qwen-builder /src/backend /app/qwen-source/backend
COPY . .
RUN python scripts/package_source.py \
    && groupadd --gid 10001 omni && useradd --uid 10001 --gid omni --create-home omni \
    && mkdir -p /app/data && chown -R omni:omni /app
USER omni
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:'+os.getenv('PORT','10000')+'/healthz',timeout=4)"
CMD ["python", "run.py"]
