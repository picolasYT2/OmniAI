FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
ARG GEMINI_REVISION=9e20a7679d0ade86175aa093b45cb1f6ddcd0ad8
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/*
COPY glass/requirements.txt /tmp/glass-requirements.txt
RUN pip install -r /tmp/glass-requirements.txt \
    && git init /opt/gemini \
    && git -C /opt/gemini fetch --depth 1 https://github.com/Avasz/gemini-web-to-openai-proxy.git "$GEMINI_REVISION" \
    && git -C /opt/gemini checkout --detach FETCH_HEAD \
    && pip install /opt/gemini \
    && useradd -m -u 10001 hub
WORKDIR /srv
RUN mkdir -p /srv/data && chown hub:hub /srv/data
COPY glass/ /srv/
USER hub
CMD ["python", "launch.py"]
