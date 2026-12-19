import { createWorkService, WorkError } from './work/service.mjs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_REQUEST_BYTES = 1024 * 1024;
const CATALOG_TTL_MS = 30_000;
const GPT_ALIAS = 'gpt6';
const GPT_MODEL = 'gpt-6';
const NEMOTRON_FALLBACK_MODEL = 'nvidia/nemotron-3.5-lightning';
const NEMOTRON_MODEL = NEMOTRON_FALLBACK_MODEL + ':free';
const NEMOTRON_ALIAS = 'nemotron-3.5-lightning';
const DEEPSEEK_MODEL = 'deepseek-v4-flash-nothinking';
const openCodeConfig = await readFile(new URL('./public/opencode.json', import.meta.url), 'utf8');
const playgroundAssets = new Map(await Promise.all([
  ['/home', 'home.html', 'text/html'],
  ['/home.css', 'home.css', 'text/css'],
  ['/opencode.json', 'opencode.json', 'application/json'],
  ['/home.mjs', 'home.mjs', 'text/javascript'],
  ['/archivo.woff2', 'archivo.woff2', 'font/woff2'],
  ['/inter.woff2', 'inter.woff2', 'font/woff2'],
  ['/playground', 'playground.html', 'text/html'],
  ['/playground.css', 'playground.css', 'text/css'],
  ['/playground.mjs', 'playground.mjs', 'text/javascript'],
  ['/work.mjs', 'work.mjs', 'text/javascript'],
  ['/work.css', 'work.css', 'text/css'],
  ['/chat-format.mjs', 'chat-format.mjs', 'text/javascript'],
  ['/markdown-it.mjs', 'markdown-it.mjs', 'text/javascript'],
  ['/model-openai.svg', 'model-openai.svg', 'image/svg+xml'],
  ['/model-gemini.svg', 'model-gemini.svg', 'image/svg+xml'],
  ['/model-deepseek.svg', 'model-deepseek.svg', 'image/svg+xml'],
  ['/model-nvidia.svg', 'model-nvidia.svg', 'image/svg+xml'],
  ['/model-qwen.svg', 'model-qwen.svg', 'image/svg+xml'],
].map(async ([route, file, type]) => {
  if (route === '/opencode.json') return [route, { content: Buffer.from(openCodeConfig), type }];
  let content = await readFile(new URL('./public/' + file, import.meta.url));
  if (route === '/home') {
    const escaped = openCodeConfig.trimEnd().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    content = Buffer.from(content.toString().replace('<!-- OPENCODE_CONFIG -->', () => escaped));
  }
  return [route, { content, type }];
})));

class ApiError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function readConfig(env) {
  const providers = new Map();
  for (const id of ['gpt', 'gemini', 'qwen', 'nvidia', 'notrack', 'deepseek']) {
    const prefix = id.toUpperCase();
    const key = (id === 'deepseek' ? env.DEEPSEEK_USER_TOKEN : env[prefix + '_API_KEY'])?.trim();
    const base = id === 'notrack' ? (key ? 'https://api.notrack.ai/v1' : '') :
      id === 'nvidia' ? (env.NVIDIA_BASE_URL?.trim() || 'https://api.kilo.ai/api/gateway') :
        env[prefix + '_BASE_URL']?.trim();
    const filter = env[prefix + '_MODELS']?.split(',').map(value => value.trim()).filter(Boolean);
    if (!base || (id === 'deepseek' && !key)) {
      providers.set(id, { id, enabled: false });
      continue;
    }
    const url = new URL(base.endsWith('/') ? base : base + '/');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('URL inválida para ' + prefix + '_BASE_URL.');
    }
    if (id === 'deepseek' && url.protocol !== 'https:') {
      throw new Error('DEEPSEEK_BASE_URL debe usar HTTPS.');
    }
    providers.set(id, {
      id, enabled: true, url, key,
      allowedModels: id === 'gpt' ? new Set([GPT_MODEL]) :
        id === 'nvidia' ? new Set([NEMOTRON_MODEL]) :
        id === 'deepseek' ? new Set([DEEPSEEK_MODEL]) :
          id === 'notrack' ? new Set(['notrack-uncensored']) : filter?.length ? new Set(filter) : null,
      alias: id === 'nvidia' ? { id: NEMOTRON_ALIAS, upstreamId: NEMOTRON_MODEL } :
        id === 'qwen' && filter?.length === 1 && env.QWEN_ALIAS?.trim()
        ? { id: env.QWEN_ALIAS.trim(), upstreamId: filter[0] } : null,
    });
  }

  function readInt(name, fallback, maximum) {
    const value = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new Error(name + ' debe ser un entero entre 1 y ' + maximum + '.');
    }
    return value;
  }

  return {
    providers,
    host: env.HOST || '127.0.0.1',
    port: readInt('PORT', 8787, 65535),
    catalogTimeout: readInt('CATALOG_TIMEOUT_MS', 15000, 120000),
    chatTimeout: readInt('CHAT_TIMEOUT_MS', 180000, 600000),
  };
}

function sendJson(res, status, value, headers) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(value));
}

async function readRequest(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new ApiError(415, 'unsupported_media_type', 'Enviá Content-Type: application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      req.resume();
      throw new ApiError(413, 'request_too_large', 'El cuerpo supera 1 MiB.', { connection: 'close' });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json', 'El cuerpo debe contener JSON válido.');
  }
}

async function callProvider(provider, path, signal, body) {
  const headers = { accept: body?.stream ? 'text/event-stream' : 'application/json' };
  if (provider.key && (provider.id !== 'deepseek' || body)) headers.authorization = 'Bearer ' + provider.key;
  if (body) headers['content-type'] = 'application/json';
  const payload = body && provider.id === 'nvidia' ? { reasoning: { enabled: false }, ...body } : body;
  const url = new URL(path, provider.url);
  const options = {
    method: body ? 'POST' : 'GET',
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: 'error',
    signal,
  };
  let response = await fetch(url, options);
  // Retry a transient GPT gateway failure before returning any text or tool calls.
  if (provider.id === 'gpt' && path === 'chat/completions' && [500, 502, 503, 504].includes(response.status)) {
    await response.body?.cancel().catch(() => {});
    await delay(700, undefined, { signal });
    response = await fetch(url, options);
  }
  if (response.ok) return response;

  await response.body?.cancel().catch(() => {});
  const status = response.status;
  const retryAfter = response.headers.get('retry-after');
  const headersOut = retryAfter ? { 'retry-after': retryAfter } : undefined;
  if (provider.id === 'deepseek' && status === 401) {
    provider.verified = false;
    provider.catalog = {
      state: 'unavailable', models: [], error: 'provider_auth_failed',
      expiresAt: Date.now() + CATALOG_TTL_MS,
    };
    throw deepSeekAuthError();
  }
  if (status === 429) {
    if (provider.id === 'nvidia' && path === 'chat/completions' && body?.model === NEMOTRON_MODEL) {
      const fallback = await completeNemotronFallback(body, signal);
      if (fallback) return fallback;
    }
    throw new ApiError(429, 'provider_rate_limit', provider.id + ' alcanzó su límite de solicitudes.', headersOut);
  }
  if (body && [400, 404, 413, 422].includes(status)) {
    throw new ApiError(status, 'provider_rejected_request', provider.id + ' rechazó la solicitud (HTTP ' + status + ').');
  }
  throw new ApiError(502, 'provider_error', provider.id + ' devolvió HTTP ' + status + '.');
}

async function completeNemotronFallback(body, signal) {
  const { stream_options: streamOptions, ...request } = body;
  let data;
  try {
    // BlockRun can substitute a free model, so inspect the full result before returning it.
    const response = await fetch('https://blockrun.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        ...request, model: NEMOTRON_FALLBACK_MODEL, stream: false,
        max_tokens: request.max_tokens ?? request.max_completion_tokens ?? 1024,
      }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    data = await response.json();
  } catch {
    signal.throwIfAborted();
    return null;
  }
  if (data?.model !== NEMOTRON_FALLBACK_MODEL || !Array.isArray(data.choices) ||
      !data.choices.some(({ message }) => message?.content?.trim?.() || message?.tool_calls?.length)) return null;

  if (!body.stream) return Response.json(data);
  const { id, model, created, choices, usage } = data;
  const chunk = { id, model, created, object: 'chat.completion.chunk' };
  const events = [
    { ...chunk, choices: choices.map(({ index, message }) => ({
      index, delta: {
        ...message,
        ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ ...call, index })) } : {}),
      }, finish_reason: null,
    })) },
    { ...chunk, choices: choices.map(({ index, finish_reason }) => ({ index, delta: {}, finish_reason })) },
  ];
  if (streamOptions?.include_usage && usage) events.push({ ...chunk, choices: [], usage });
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') +
    'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

function deepSeekAuthError() {
  return new ApiError(503, 'provider_auth_failed', 'DeepSeek rechazó la sesión del servidor. Hace falta renovar el userToken en Render.');
}

async function loadCatalog(provider, timeout) {
  if (!provider.enabled) return { state: 'disabled', models: [] };
  if (provider.catalog?.expiresAt > Date.now()) return provider.catalog;
  provider.pendingCatalog ??= fetchCatalog(provider, timeout).finally(() => {
    provider.pendingCatalog = undefined;
  });
  return provider.pendingCatalog;
}

async function fetchCatalog(provider, timeout) {
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await callProvider(provider, 'models', signal);
    const result = await response.json();
    if (!Array.isArray(result?.data)) throw new Error('Respuesta de catálogo inválida.');
    const ids = new Set();
    for (const entry of result.data) {
      if (typeof entry?.id !== 'string' || !entry.id) continue;
      if (provider.allowedModels && !provider.allowedModels.has(entry.id)) continue;
      if (provider.id === 'gemini' && entry.gemini?.is_available === false) continue;
      ids.add(entry.id);
    }
    if (provider.id === 'deepseek' && !provider.verified && ids.has(DEEPSEEK_MODEL)) {
      const marker = 'VERTICE-' + crypto.randomUUID().slice(0, 8);
      const result = await callProvider(provider, 'chat/completions', AbortSignal.timeout(30_000), {
        model: DEEPSEEK_MODEL, stream: false, max_tokens: 64,
        messages: [{ role: 'user', content: 'Repeat exactly this text: ' + marker }],
      });
      const probe = await result.json();
      if (!probe.choices?.some(choice => typeof choice.message?.content === 'string' && choice.message.content.includes(marker))) {
        throw new ApiError(503, 'provider_unverified', 'El proxy de DeepSeek no superó la prueba de respuesta.');
      }
      provider.verified = true;
    }
    const models = [...ids].map(id => ({
      id: provider.id === 'gpt' ? GPT_ALIAS : provider.id + '/' + (provider.alias?.id ?? id),
      object: 'model',
      created: 0,
      owned_by: provider.id === 'gpt' ? 'openai' : provider.id,
    }));
    const catalog = { state: models.length ? 'ok' : 'empty', models, expiresAt: Date.now() + CATALOG_TTL_MS };
    provider.catalog = catalog;
    return catalog;
  } catch (error) {
    const unavailable = { state: 'unavailable', models: [], error: signal.aborted || error.name === 'TimeoutError' ? 'provider_timeout' : error.code ?? 'provider_error' };
    if (provider.id === 'deepseek') provider.catalog = { ...unavailable, expiresAt: Date.now() + CATALOG_TTL_MS };
    return unavailable;
  }
}

function resolveModel(config, modelId) {
  const separator = modelId.indexOf('/');
  const isGpt = modelId === GPT_ALIAS;
  const providerId = isGpt ? 'gpt' : modelId.slice(0, separator);
  const provider = config.providers.get(providerId);
  const requestedModel = isGpt ? GPT_MODEL : modelId.slice(separator + 1);
  if (!provider || !requestedModel.trim() || (!isGpt && (separator < 1 || providerId === 'gpt'))) {
    throw new ApiError(400, 'invalid_model', 'Usá un ID de /v1/models.');
  }
  if (!provider.enabled) {
    throw new ApiError(503, 'provider_disabled', 'El proveedor ' + provider.id + ' todavía no está configurado.');
  }
  if (provider.id === 'deepseek' && !provider.verified) {
    if (provider.catalog?.error === 'provider_auth_failed') throw deepSeekAuthError();
    throw new ApiError(503, 'provider_unverified', 'DeepSeek todavía está pendiente de una prueba de respuesta.');
  }
  const model = provider.alias?.id === requestedModel ? provider.alias.upstreamId : requestedModel;
  if (provider.allowedModels && !provider.allowedModels.has(model)) {
    throw new ApiError(404, 'model_not_found', 'Ese modelo no está habilitado.');
  }
  return { provider, model };
}

async function chat(req, res, config) {
  const body = await readRequest(req);
  if (typeof body?.model !== 'string' || !Array.isArray(body.messages) || body.messages.length === 0 ||
      body.messages.some(message => !message || typeof message.role !== 'string') ||
      (body.stream !== undefined && typeof body.stream !== 'boolean')) {
    throw new ApiError(400, 'invalid_request', 'Enviá model, messages y, opcionalmente, stream como booleano.');
  }
  const { provider, model } = resolveModel(config, body.model);
  const imageInput = body.messages.some(message => Array.isArray(message.content) &&
    message.content.some(part => part?.type === 'image_url'));
  if (imageInput) {
    const gemini = provider.id === 'gemini';
    throw new ApiError(400, 'image_model_unsupported', gemini
      ? 'Gemini en modo invitado solo admite texto'
      : 'Este modelo solo admite texto.');
  }
  const sseHeaders = {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
  };
  const timeout = AbortSignal.timeout(config.chatTimeout);
  const client = new AbortController();
  const abort = () => { if (!res.writableFinished) client.abort(); };
  res.once('close', abort);
  if (res.destroyed) client.abort();
  try {
    const response = await callProvider(provider, 'chat/completions', AbortSignal.any([timeout, client.signal]), {
      ...body, model, stream: body.stream ?? false,
    });
    if (body.stream) {
      if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        throw new ApiError(502, 'invalid_provider_response', provider.id + ' no devolvió una secuencia SSE.');
      }
      res.writeHead(200, sseHeaders);
      await pipeline(Readable.fromWeb(response.body), res);
      return;
    }
    const result = await response.json();
    if (!Array.isArray(result?.choices) || !result.choices.some(choice => {
      const message = choice?.message;
      return message && (
        (typeof message.content === 'string' && message.content.trim()) ||
        (Array.isArray(message.content) && message.content.length) ||
        (typeof message.refusal === 'string' && message.refusal.trim()) ||
        (Array.isArray(message.tool_calls) && message.tool_calls.length) ||
        message.function_call
      );
    })) {
      throw new ApiError(502, 'empty_provider_response', provider.id + ' devolvió una respuesta vacía.');
    }
    sendJson(res, 200, result);
  } catch (error) {
    if (client.signal.aborted || res.destroyed) return;
    if (timeout.aborted) throw new ApiError(504, 'provider_timeout', provider.id + ' superó el tiempo de espera.');
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'provider_error', 'Falló la conexión o la respuesta de ' + provider.id + '.');
  } finally {
    res.off('close', abort);
  }
}

const config = readConfig(process.env);
const work = createWorkService({
  dbPath: process.env.WORK_DB_PATH || './data/work.sqlite',
  hasModel(id) {
    try { resolveModel(config, id); return true; } catch { return false; }
  },
  async complete(id, messages, signal) {
    const { provider, model } = resolveModel(config, id);
    try {
      const timeout = AbortSignal.timeout(80_000);
      const response = await callProvider(provider, 'chat/completions', AbortSignal.any([signal, timeout]), {
        model, messages, stream: false,
      });
      const data = await response.json();
      const text = data.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) return text;
      throw new WorkError(502, 'work_model_empty', 'El modelo devolvió una respuesta vacía.');
    } catch (error) {
      if (error instanceof ApiError) throw new WorkError(error.status, error.code, error.message);
      throw error;
    }
  },
});
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/v1/work' || path.startsWith('/v1/work/')) {
      await work.route(req, res, url, readRequest, sendJson);
      return;
    }
    const assetPath = path === '/' && req.headers.accept?.includes('text/html') ? '/home' : path;
    const asset = playgroundAssets.get(assetPath === '/playground/' ? '/playground' : assetPath);
    if (path === '/') res.setHeader('vary', 'Accept');
    if ((req.method === 'GET' || req.method === 'HEAD') && asset) {
      res.writeHead(200, {
        'content-type': asset.type.startsWith('text/') ? asset.type + '; charset=utf-8' : asset.type,
        'content-length': asset.content.length,
        'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : asset.content);
      return;
    }
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-expose-headers', 'Retry-After');
    if (req.method === 'OPTIONS' && ['/v1/models', '/v1/providers', '/v1/chat/completions'].includes(path)) {
      res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type',
      });
      res.end();
      return;
    }
    if (req.method === 'GET' && (path === '/health' || path === '/')) {
      sendJson(res, 200, { status: 'ok', service: 'Vértice API' });
      return;
    }
    if (req.method === 'GET' && (path === '/v1/models' || path === '/v1/providers')) {
      const providers = [...config.providers.values()];
      const catalogs = await Promise.all(providers.map(provider => loadCatalog(provider, config.catalogTimeout)));
      if (path === '/v1/providers') {
        sendJson(res, 200, { providers: providers.map((provider, index) => ({
          id: provider.id, status: catalogs[index].state, model_count: catalogs[index].models.length,
          ...(catalogs[index].error ? { error: catalogs[index].error } : {}),
        })) });
        return;
      }
      if (catalogs.every(catalog => catalog.state === 'disabled' || catalog.state === 'unavailable')) {
        throw new ApiError(503, 'catalog_unavailable', 'Ningún catálogo está disponible. Revisá /v1/providers.');
      }
      sendJson(res, 200, { object: 'list', data: catalogs.flatMap(catalog => catalog.models) });
      return;
    }
    if (req.method === 'POST' && path === '/v1/chat/completions') {
      await chat(req, res, config);
      return;
    }
    throw new ApiError(404, 'not_found', 'Ruta inexistente.');
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const failure = error instanceof ApiError || error instanceof WorkError
      ? error
      : new ApiError(500, 'internal_error', 'Error interno de Vértice.');
    sendJson(res, failure.status, { error: {
      message: failure.message,
      type: failure.status >= 500 ? 'server_error' : failure.status === 429 ? 'rate_limit_error' : 'invalid_request_error',
      code: failure.code,
    } }, failure.headers);
  }
});
server.listen(config.port, config.host, () => {
  console.log('Vértice API · http://' + config.host + ':' + config.port);
});
process.once('SIGTERM', () => { work.stop(); server.close(); });
