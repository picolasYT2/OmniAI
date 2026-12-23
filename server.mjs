import { dashboardSnapshot, observeStream, trackRequest } from './dashboard.mjs';
import { createWorkService, WorkError } from './work/service.mjs';
import { createFreeProviders, freeModelRoute, isQwenModel, recordRouteOutcome, stillFree, verifiedFreeModels, verifyFreeProvider } from './free-providers.mjs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_REQUEST_BYTES = 1024 * 1024;
const CATALOG_TTL_MS = 30_000;
const GPT_ALIAS = 'gpt6';
const GPT_MODEL = 'gpt-6';
const GPT_RETRY_DELAYS_MS = [500, 1500];
const GPT_RETRY_STATUSES = new Set([500, 502, 503, 504]);
const OVH_BASE = 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/';
const NEMOTRON_MODEL = 'nemotron3-omni-30b';
const openCodeConfig = await readFile(new URL('./public/opencode.json', import.meta.url), 'utf8');
const playgroundAssets = new Map(await Promise.all([
  ['/home', 'home.html', 'text/html'],
  ['/visual.mjs', 'visual.mjs', 'text/javascript'],
  ['/dashboard', 'dashboard.html', 'text/html'],
  ['/dashboard.css', 'dashboard.css', 'text/css'],
  ['/dashboard-ui.mjs', 'dashboard-ui.mjs', 'text/javascript'],
  ['/dashboard-map.json', 'dashboard-map.json', 'application/json'],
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
  ['/model-nvidia.svg', 'model-nvidia.svg', 'image/svg+xml'],
  ['/model-qwen.svg', 'model-qwen.svg', 'image/svg+xml'],
  ['/model-claude.svg', 'model-claude.svg', 'image/svg+xml'],
  ['/model-cohere.svg', 'model-cohere.svg', 'image/svg+xml'],
  ['/model-deepseek.svg', 'model-deepseek.svg', 'image/svg+xml'],
  ['/model-meta.svg', 'model-meta.svg', 'image/svg+xml'],
  ['/model-mistral.svg', 'model-mistral.svg', 'image/svg+xml'],
  ['/model-reflection.svg', 'model-reflection.svg', 'image/svg+xml'],
  ['/model-sensenova.svg', 'model-sensenova.svg', 'image/svg+xml'],
  ['/model-zai.svg', 'model-zai.svg', 'image/svg+xml'],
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
  for (const id of ['gpt', 'gemini', 'nvidia', 'notrack', 'ovh', 'aihorde']) {
    const prefix = id.toUpperCase().replaceAll('-', '_');
    const key = (id === 'nvidia' || id === 'ovh' ? env.OVH_AI_ENDPOINTS_ACCESS_TOKEN : env[prefix + '_API_KEY'])?.trim();
    const base = id === 'aihorde' ? 'https://oai.aihorde.net/v1' : id === 'notrack' ? (key ? 'https://api.notrack.ai/v1' : '') :
      id === 'nvidia' || id === 'ovh' ? OVH_BASE :
        env[prefix + '_BASE_URL']?.trim();
    const filter = env[prefix + '_MODELS']?.split(',').map(value => value.trim()).filter(Boolean);
    if (!base || (['duck', 'glm', 'ovh'].includes(id) && !filter?.length)) {
      providers.set(id, { id, enabled: false });
      continue;
    }
    const url = new URL(base.endsWith('/') ? base : base + '/');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('URL inválida para ' + prefix + '_BASE_URL.');
    }
    providers.set(id, {
      id, enabled: true, url, key,
      allowedModels: id === 'aihorde' ? new Set(['koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_XS']) : id === 'gpt' ? new Set([GPT_MODEL]) :
        id === 'nvidia' ? new Set([NEMOTRON_MODEL]) :
          id === 'notrack' ? new Set(['notrack-uncensored']) :
          // Duck y GLM solo exponen los IDs que pasaron las pruebas (DUCK_MODELS); sin lista no muestra ninguno.
          id === 'duck' || id === 'glm' || id === 'ovh' ? new Set(filter ?? []) :
          filter?.length ? new Set(filter) : null,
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

async function callProvider(provider, path, signal, body, catalogModel = body?.model) {
  if (body && freeProviders.includes(provider)) {
    if (!await stillFree(provider, catalogModel)) {
      throw new ApiError(503, 'free_model_unavailable', 'El modelo no está disponible en el catálogo gratuito.');
    }
    // Forward common chat options without provider/model overrides or paid add-ons.
    const fields = [
      'model', 'messages', 'stream', 'max_tokens', 'max_completion_tokens',
      'temperature', 'top_p', 'stop', 'seed', 'presence_penalty', 'frequency_penalty',
      'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'reasoning_effort',
    ];
    body = Object.fromEntries(fields.filter(field => Object.hasOwn(body, field)).map(field => [field, body[field]]));
    if (provider.id === 'finalrouter') {
      if (body.max_tokens == null && body.max_completion_tokens != null) body.max_tokens = body.max_completion_tokens;
      delete body.max_completion_tokens;
      delete body.reasoning_effort;
      delete body.parallel_tool_calls;
    }
  }
  const headers = { accept: body?.stream ? 'text/event-stream' : 'application/json' };
  if (provider.key) headers.authorization = 'Bearer ' + provider.key;
  if (provider.id === 'ryna') headers['x-bf-vk'] = provider.key;
  if (body) headers['content-type'] = 'application/json';
  const url = new URL(path, provider.url);
  const options = {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal,
  };
  const gptChat = provider.id === 'gpt' && path === 'chat/completions';
  const response = gptChat ? await fetchGptCompletion(url, options) : await fetch(url, options);
  if (response.ok) return response;

  await response.body?.cancel().catch(() => {});
  const status = response.status;
  const retryAfter = response.headers.get('retry-after');
  const headersOut = retryAfter ? { 'retry-after': retryAfter } : undefined;
  if (gptChat && GPT_RETRY_STATUSES.has(status)) {
    throw gptUnavailable(retryAfter);
  }
  if (status === 429) {
    throw new ApiError(429, 'provider_rate_limit', provider.id + ' alcanzó su límite de solicitudes.', headersOut);
  }
  if (body && [400, 404, 413, 422].includes(status)) {
    throw new ApiError(status, 'provider_rejected_request', provider.id + ' rechazó la solicitud (HTTP ' + status + ').');
  }
  throw new ApiError(502, 'provider_error', provider.id + ' devolvió HTTP ' + status + '.');
}

function gptUnavailable(retryAfter = '2') {
  return new ApiError(503, 'provider_unavailable', 'GPT‑6 no está disponible momentáneamente. Probá de nuevo en unos segundos.', {
    'retry-after': retryAfter || '2',
  });
}

async function fetchGptCompletion(url, options) {
  // Retry only before the response is passed to the client.
  for (let attempt = 0; ; attempt++) {
    const wait = GPT_RETRY_DELAYS_MS[attempt];
    let response;
    try {
      response = await fetch(url, options);
    } catch (error) {
      if (options.signal.aborted || !(error instanceof TypeError)) throw error;
      if (!wait) throw gptUnavailable();
    }
    if (response && (!wait || !GPT_RETRY_STATUSES.has(response.status) || response.headers.has('retry-after'))) {
      return response;
    }
    await response?.body?.cancel().catch(() => {});
    await delay(wait, undefined, { signal: options.signal });
  }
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
    const ids = await fetchModelIds(provider, signal);
    const models = [...ids].map(id => ({
      id: provider.id === 'gpt' ? GPT_ALIAS : provider.id + '/' + id,
      object: 'model',
      created: 0,
      owned_by: provider.id === 'gpt' ? 'openai' : provider.id,
    }));
    const catalog = { state: models.length ? 'ok' : 'empty', models, expiresAt: Date.now() + CATALOG_TTL_MS };
    provider.catalog = catalog;
    return catalog;
  } catch (error) {
    const upstream = error instanceof ApiError ? /HTTP (\d{3})/.exec(error.message)?.[1] : null;
    return { state: 'unavailable', models: [], error: upstream ? 'http_' + upstream : error.name === 'TimeoutError' ? 'provider_timeout' : error.code ?? 'provider_error' };
  }
}

async function fetchModelIds(provider, signal) {
  const response = await callProvider(provider, 'models', signal);
  const result = await response.json();
  if (!Array.isArray(result?.data)) throw new Error('Respuesta de catálogo inválida.');
  const ids = new Set();
  for (const entry of result.data) {
    if (typeof entry?.id !== 'string' || !entry.id || isQwenModel(entry.id)) continue;
    if (provider.allowedModels && !provider.allowedModels.has(entry.id)) continue;
    if (provider.id === 'gemini' && entry.gemini?.is_available === false) continue;
    ids.add(entry.id);
  }
  return ids;
}

function resolveModel(config, modelId) {
  if (isQwenModel(modelId)) throw new ApiError(404, 'model_not_found', 'Ese modelo no está habilitado.');
  const freeRoute = freeModelRoute(freeProviders, modelId);
  if (freeRoute) return freeRoute;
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
  const model = requestedModel;
  if (provider.allowedModels && !provider.allowedModels.has(model)) {
    throw new ApiError(404, 'model_not_found', 'Ese modelo no está habilitado.');
  }
  return { provider, model };
}

function hasCompletion(result) {
  return Array.isArray(result?.choices) && result.choices.some(choice => {
    const message = choice?.message ?? choice?.delta;
    return message && (
      (typeof message.content === 'string' && message.content.trim()) ||
      (Array.isArray(message.content) && message.content.length) ||
      (typeof message.refusal === 'string' && message.refusal.trim()) ||
      (Array.isArray(message.tool_calls) && message.tool_calls.length) ||
      message.function_call
    );
  });
}

async function prepareStream(response, expectedModel) {
  if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw new ApiError(502, 'invalid_provider_response', 'El proveedor no devolvió una secuencia SSE.');
  }
  // Wait for usable output before committing headers. Once a client sees
  // output, changing providers would mix two independent completions.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const buffered = [];
  let bytes = 0;
  let pending = '';
  let identified = !expectedModel;
  try {
    while (bytes < 256_000) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered.push(value);
      bytes += value.byteLength;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') throw new Error('empty_stream');
        const event = JSON.parse(payload);
        if (event.error) throw new Error('provider_stream_error');
        if (expectedModel && event.model) {
          if (event.model !== expectedModel) throw new Error('unexpected_model');
          identified = true;
        }
        if (identified && hasCompletion(event)) {
          return new Response(Readable.toWeb(Readable.from((async function* () {
            try {
              yield* buffered;
              while (true) {
                const chunk = await reader.read();
                if (chunk.done) return;
                yield chunk.value;
              }
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
            }
          })())), { headers: response.headers });
        }
      }
    }
  } catch {
    // Invalid SSE, an upstream error or a timeout before the first answer.
  }
  await reader.cancel().catch(() => {});
  reader.releaseLock();
  throw new ApiError(502, 'empty_provider_response', 'El proveedor no inició una respuesta válida.');
}

async function callChatRoute(route, signal, body) {
  const request = candidate => ({ ...body, model: candidate.model });
  if (!route.catalogModel) {
    return callProvider(route.provider, 'chat/completions', signal, request(route));
  }
  let lastError;
  for (const candidate of [route, ...route.fallbacks]) {
    signal.throwIfAborted();
    const attempt = new AbortController();
    const timer = setTimeout(() => attempt.abort(), 40_000);
    try {
      const response = await callProvider(candidate.provider, 'chat/completions',
        AbortSignal.any([signal, attempt.signal]), request(candidate), candidate.catalogModel);
      const expectedModel = candidate.provider.id === 'finalrouter' ? candidate.model : undefined;
      if (body.stream) {
        const prepared = await prepareStream(response, expectedModel);
        recordRouteOutcome(candidate.provider, candidate.catalogModel);
        return prepared;
      }
      const result = await response.json();
      if (expectedModel && result.model !== expectedModel) {
        throw new ApiError(502, 'unexpected_model', 'El proveedor eligió otro modelo.');
      }
      if (!hasCompletion(result)) throw new ApiError(502, 'empty_provider_response', 'El proveedor devolvió una respuesta vacía.');
      recordRouteOutcome(candidate.provider, candidate.catalogModel);
      return Response.json({ ...result, model: body.model });
    } catch (error) {
      signal.throwIfAborted();
      recordRouteOutcome(candidate.provider, candidate.catalogModel, error);
      console.warn('[route-failure]', candidate.provider.id, candidate.provider.slot, candidate.catalogModel,
        error instanceof ApiError ? (error.code + (error.message.match(/HTTP \d{3}/)?.[0] ? ':' + error.message.match(/HTTP \d{3}/)[0] : '')) : error.name);
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

async function chat(req, res, config) {
  const body = await readRequest(req);
  if (typeof body?.model !== 'string' || !Array.isArray(body.messages) || body.messages.length === 0 ||
      body.messages.some(message => !message || typeof message.role !== 'string') ||
      (body.stream !== undefined && typeof body.stream !== 'boolean')) {
    throw new ApiError(400, 'invalid_request', 'Enviá model, messages y, opcionalmente, stream como booleano.');
  }
  if (body.model === puterPublicId) { await puterPublicChat(req, res, body); return; }
  const route = resolveModel(config, body.model);
  const { provider } = route;
  const imageInput = body.messages.some(message => Array.isArray(message.content) &&
    message.content.some(part => part?.type === 'image_url'));
  if (imageInput && body.model !== 'openai/gpt-6-luna') {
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
  const finish = trackRequest(body.model, req);
  const began = performance.now();
  let firstTokenMs;
  let outcome = 'error';
  const client = new AbortController();
  const abort = () => { if (!res.writableFinished) client.abort(); };
  res.once('close', abort);
  if (res.destroyed) client.abort();
  try {
    const response = await callChatRoute(route, AbortSignal.any([timeout, client.signal]), {
      ...body, stream: body.stream ?? false,
    });
    if (body.stream) {
      if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        throw new ApiError(502, 'invalid_provider_response', provider.id + ' no devolvió una secuencia SSE.');
      }
      res.writeHead(200, sseHeaders);
      const monitor = observeStream(() => { firstTokenMs = performance.now() - began; });
      await pipeline(Readable.fromWeb(response.body), monitor.stream, res);
      outcome = monitor.outcome();
      return;
    }
    const result = await response.json();
    if (!hasCompletion(result)) {
      throw new ApiError(502, 'empty_provider_response', provider.id + ' devolvió una respuesta vacía.');
    }
    sendJson(res, 200, result);
    outcome = 'ok';
  } catch (error) {
    if (client.signal.aborted || res.destroyed) {
      if (!timeout.aborted && (!res.headersSent || error.code === 'ERR_STREAM_PREMATURE_CLOSE')) outcome = 'cancelled';
      return;
    }
    console.warn('[chat-failure]', provider.id, error instanceof ApiError ? error.code : timeout.aborted ? 'provider_timeout' : 'provider_error');
    if (timeout.aborted) throw new ApiError(504, 'provider_timeout', provider.id + ' superó el tiempo de espera.');
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'provider_error', 'Falló la conexión o la respuesta de ' + provider.id + '.');
  } finally {
    res.off('close', abort);
    finish(outcome, firstTokenMs);
  }
}

const config = readConfig(process.env);
const freeProviders = createFreeProviders(process.env);
const selftest = { running: false, results: [] };

async function runSelftest(config, providerId) {
  const provider = config.providers.get(providerId);
  if (!provider?.enabled) throw new Error(providerId + ' deshabilitado');
  const messages = [{ role: 'user', content: 'Respondé solo con la palabra PONG.' }];
  for (const model of provider.allowedModels) {
    const row = { model: providerId + '/' + model };
    for (const mode of ['plain', 'stream']) {
      for (let attempt = 0; attempt < 2; attempt++) {
      const started = Date.now();
      try {
        const signal = AbortSignal.timeout(150_000);
        const response = await callProvider(provider, 'chat/completions', signal, {
          model, messages, stream: mode === 'stream',
        });
        let text = '';
        if (mode === 'plain') {
          text = (await response.json()).choices?.[0]?.message?.content ?? '';
        } else {
          const raw = await response.text();
          for (const line of raw.split('\n')) {
            if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
            try { text += JSON.parse(line.slice(5)).choices?.[0]?.delta?.content ?? ''; } catch {}
          }
        }
        row[mode] = { ok: Boolean(text.trim()), ms: Date.now() - started, reply: text.trim().slice(0, 60) };
        break;
      } catch (error) {
        row[mode] = { ok: false, ms: Date.now() - started, error: error.code ?? error.name, detail: String(error.message).slice(0, 120) };
        // OVH sin key limita a 2 peticiones por minuto por IP y modelo: esperar y reintentar una vez.
        if (error.code === 'provider_rate_limit' && attempt === 0) { await delay(65_000); continue; }
        break;
      }
      }
    }
    selftest.results.push(row);
  }
}
const work = createWorkService({
  dbPath: process.env.WORK_DB_PATH || './data/work.sqlite',
  hasModel(id) {
    try { resolveModel(config, id); return true; } catch { return false; }
  },
  async complete(id, messages, signal) {
    const route = resolveModel(config, id);
    const finish = trackRequest(id);
    let outcome = 'error';
    try {
      const timeout = AbortSignal.timeout(80_000);
      const response = await callChatRoute(route, AbortSignal.any([signal, timeout]), {
        model: id, messages, stream: false,
      });
      const data = await response.json();
      const text = data.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) { outcome = 'ok'; return text; }
      throw new WorkError(502, 'work_model_empty', 'El modelo devolvió una respuesta vacía.');
    } catch (error) {
      if (signal.aborted) outcome = 'cancelled';
      if (error instanceof ApiError) throw new WorkError(error.status, error.code, error.message);
      throw error;
    } finally {
      finish(outcome);
    }
  },
});
const dashboardRegular = new Map();
let dashboardPending;
let dashboardRefreshed = 0;
function dashboardCatalog() {
  if (!dashboardPending && Date.now() - dashboardRefreshed >= CATALOG_TTL_MS) {
    const providers = [...config.providers.values()].filter(provider => provider.enabled);
    dashboardPending = Promise.all(providers.map(async provider => {
      const catalog = await loadCatalog(provider, config.catalogTimeout);
      const previous = dashboardRegular.get(provider.id);
      dashboardRegular.set(provider.id, { state: catalog.state,
        models: catalog.state === 'unavailable' ? previous?.models ?? [] : catalog.models });
    })).finally(() => { dashboardRefreshed = Date.now(); dashboardPending = undefined; });
  }
  const regular = [...dashboardRegular.values()];
  const verified = freeProviders.flatMap(verifiedFreeModels);
  const verifiedIds = new Set(verified.map(model => model.id));
  const models = [...new Map([...regular.flatMap(entry => entry.models), ...verified]
    .map(model => [model.id, model])).values()];
  const offlineIds = new Set(regular.filter(entry => entry.state === 'unavailable').flatMap(entry => entry.models.map(model => model.id)));
  return { models, verifiedIds, offlineIds, degraded: regular.some(entry => entry.state === 'unavailable') };
}

const MODEL_TEST_COOLDOWN = 15 * 60_000;
let modelTest = null;

async function checkDashboardModels(models, run) {
  let next = 0;
  const message = { role: 'user', content: 'Reply with only the word PONG.' };
  await Promise.all(Array.from({ length: Math.min(3, models.length) }, async () => {
    while (next < models.length) {
      const { id } = models[next++];
      const started = Date.now();
      let status;
      let reason;
      try {
        const route = resolveModel(config, id);
        const limit = route.provider.id === 'unorouter' || route.provider.id === 'freemodel'
          ? { max_completion_tokens: 512 } : { max_tokens: 256 };
        const response = await callChatRoute(route, AbortSignal.timeout(32_000), {
          model: id, messages: [message], stream: false, ...limit,
        });
        const data = await response.json();
        const reply = data.choices?.[0]?.message?.content;
        status = typeof reply === 'string' && /\bPONG\b/i.test(reply) ? 'active' : 'failed';
        if (status === 'failed') reason = 'invalid_reply';
      } catch (error) {
        const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
        reason = timeout ? 'timeout' : error instanceof ApiError ? error.code : 'provider_error';
        status = reason === 'provider_rate_limit' ? 'limited' : 'failed';
      }
      run.results.push({ id, status, ms: Date.now() - started, ...(reason ? { reason } : {}) });
    }
  }));
  run.finishedAt = Date.now();
}

function discoveredOpenCode(models) {
  const example = JSON.parse(openCodeConfig);
  const staticModels = example.provider.vertice.models;
  example.provider.vertice.models = Object.fromEntries(models.map(({ id }) => [id,
    Object.hasOwn(staticModels, id) ? staticModels[id] : {
      name: id.replace(/^(?:(?:freeai|free)\/)+/i, '').replace(/(?::free|-free)$/i, ''),
    },
  ]));
  return example;
}

const adminSessions = new Map();
const adminAttempts = new Map();
const ADMIN_SESSION_MS = 8 * 60 * 60_000;

function adminAuthenticated(req) {
  const token = (req.headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith('vertice_admin='))?.slice(14);
  if (!token) return false;
  const expires = adminSessions.get(token);
  if (!expires || expires <= Date.now()) { adminSessions.delete(token); return false; }
  return true;
}

function adminLogin(req, res, password) {
  const ip = req.socket.remoteAddress ?? 'unknown';
  const now = Date.now();
  for (const [key, attempt] of adminAttempts) if (attempt.until <= now) adminAttempts.delete(key);
  for (const [key, expires] of adminSessions) if (expires <= now) adminSessions.delete(key);
  const attempt = adminAttempts.get(ip);
  if (attempt?.count >= 8) throw new ApiError(429, 'admin_locked', 'Demasiados intentos. Probá de nuevo más tarde.');
  const expected = process.env.ADMIN_PASSWORD;
  const hash = value => createHash('sha256').update(value).digest();
  if (!expected || typeof password !== 'string' || !timingSafeEqual(hash(password), hash(expected))) {
    adminAttempts.set(ip, { count: (attempt?.count ?? 0) + 1, until: attempt?.until ?? now + 15 * 60_000 });
    throw new ApiError(401, 'admin_invalid', 'Contraseña incorrecta.');
  }
  adminAttempts.delete(ip);
  const token = randomBytes(32).toString('hex');
  adminSessions.set(token, now + ADMIN_SESSION_MS);
  const secure = process.env.RENDER === 'true' ? '; Secure' : '';
  sendJson(res, 200, { ok: true }, { 'set-cookie': 'vertice_admin=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' + secure });
}


const kadoKey = process.env.KADO_API_KEY?.trim();
const kadoUser = process.env.KADO_ADMIN_SAFETY_ID?.trim();
const kadoConfigured = Boolean(kadoKey && /^usr_[a-f0-9]{32}$/.test(kadoUser ?? ''));
const kadoState = { ready: false, plain: 'pending', stream: 'pending' };
let kadoBusy = false;

async function kadoRequest(messages, stream, signal) {
  return fetch('https://api.kado.so/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: 'Bearer ' + kadoKey, 'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json' },
    body: JSON.stringify({ model: 'kado', messages, stream, safety_identifier: kadoUser, max_tokens: 1024 }),
  });
}

async function verifyKado() {
  if (!kadoConfigured) return;
  const messages = [{ role: 'user', content: 'Reply with only the word PONG.' }];
  for (const stream of [false, true]) {
    const mode = stream ? 'stream' : 'plain';
    try {
      const response = await kadoRequest(messages, stream, AbortSignal.timeout(45000));
      if (!response.ok) {
        kadoState[mode] = 'http_' + response.status;
        await response.body?.cancel();
        continue;
      }
      if (!stream) {
        const data = await response.json();
        kadoState[mode] = /\bPONG\b/i.test(data.choices?.[0]?.message?.content ?? '') ? 'ok' : 'invalid_response';
      } else {
        const raw = await response.text();
        let answer = '', finished = false;
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const item = line.slice(5).trim();
          if (item === '[DONE]') { finished = true; continue; }
          const event = JSON.parse(item);
          if (event.error) throw new Error('invalid_stream');
          answer += event.choices?.[0]?.delta?.content ?? '';
        }
        kadoState[mode] = response.headers.get('content-type')?.startsWith('text/event-stream') && finished &&
          /\bPONG\b/i.test(answer) ? 'ok' : 'invalid_stream';
      }
    } catch { kadoState[mode] = 'provider_error'; }
  }
  kadoState.ready = kadoState.plain === 'ok' && kadoState.stream === 'ok';
  console.log('[kado] private chat QA', kadoState.plain, kadoState.stream);
}

async function kadoChat(req, res) {
  if (!adminAuthenticated(req)) throw new ApiError(401, 'admin_required', 'Kado está en prueba privada. Ingresá desde el Dashboard.');
  if (!kadoState.ready) throw new ApiError(503, 'kado_unavailable', 'Kado todavía no superó las pruebas de conexión.');
  if (!['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])) throw new ApiError(403, 'invalid_origin', 'Abrí el chat desde Vértice.');
  const body = await readRequest(req);
  if (body?.model !== 'kado' || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 100 ||
      body.messages.some(m => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim()) ||
      body.messages.reduce((n,m) => n + m.content.length, 0) > 96000 ||
      (body.stream !== undefined && typeof body.stream !== 'boolean')) {
    throw new ApiError(400, 'invalid_request', 'Kado admite conversaciones de texto en Chat.');
  }
  if (kadoBusy) throw new ApiError(429, 'kado_busy', 'Ya hay una respuesta de Kado en curso.');
  kadoBusy = true;
  const controller = new AbortController();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  res.once('close', onClose);
  try {
    const response = await kadoRequest(body.messages.map(({role,content}) => ({role,content})), Boolean(body.stream),
      AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]));
    if (!response.ok) {
      await response.body?.cancel();
      const code = response.status === 429 ? 429 : response.status === 403 ? 403 : 502;
      throw new ApiError(code, 'kado_provider_error', 'Kado devolvió HTTP ' + response.status + '.');
    }
    if (body.stream) {
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel();
        throw new ApiError(502, 'kado_invalid_stream', 'Kado no devolvió una respuesta en streaming.');
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
      await pipeline(Readable.fromWeb(response.body), res);
    } else {
      const data = await response.json();
      if (typeof data.choices?.[0]?.message?.content !== 'string' || !data.choices[0].message.content.trim()) {
        throw new ApiError(502, 'kado_empty', 'Kado devolvió una respuesta vacía.');
      }
      sendJson(res, 200, data);
    }
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'kado_connection_error', 'Falló la conexión con Kado.');
  } finally {
    kadoBusy = false;
    res.off('close', onClose);
  }
}

const freepiKey = process.env.FREEPI_API_KEY?.trim();
const freepiConfigured = Boolean(freepiKey);

const veniceGuestState = { status: 'pending', http: null, detail: null };
async function probeVeniceGuest() {
  try {
    const versionResponse = await fetch('https://venice.ai/api/venice/version', { signal: AbortSignal.timeout(8000) });
    const version = versionResponse.ok ? (await versionResponse.text()).trim().slice(0, 120) : '';
    const requestId = randomBytes(4).toString('hex');
    const response = await fetch('https://outerface.venice.ai/api/inference/chat', {
      method: 'POST', signal: AbortSignal.timeout(25000),
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', origin: 'https://venice.ai', referer: 'https://venice.ai/', 'x-venice-distinct-id': randomBytes(16).toString('hex'), 'x-venice-request-timestamp-ms': String(Date.now()), 'x-venice-locale': 'en', ...(version && !version.startsWith('{') ? { 'x-venice-version': version } : {}) },
      body: JSON.stringify({ clientProcessingTime: 1, conversationType: 'text', includeVeniceSystemPrompt: true, isCharacter: false, modelId: 'deepseek-v4-flash', prompt: [{ role: 'user', content: 'Reply with the single word PONG.' }], reasoning: false, requestId, simpleMode: false, systemPrompt: '', temperature: 0, topP: 0.9, userId: 'user_anon_' + randomBytes(8).toString('hex'), webEnabled: false, webScrapeEnabled: false, xSearchEnabled: false }),
    });
    veniceGuestState.http = response.status;
    if (!response.ok) { veniceGuestState.status = 'http_' + response.status; await response.body?.cancel(); return; }
    let content = '';
    for await (const chunk of response.body) { content += Buffer.from(chunk).toString('utf8'); if (content.length > 65536) break; }
    veniceGuestState.status = /"kind"\s*:\s*"content"/.test(content) && /pong/i.test(content) ? 'ok' : 'invalid_response';
  } catch (error) {
    veniceGuestState.status = error?.name === 'TimeoutError' ? 'timeout' : 'connection_error';
    veniceGuestState.detail = String(error?.cause?.code || error?.name || 'error').slice(0, 80);
  }
  console.log('[venice-guest-probe]', JSON.stringify(veniceGuestState));
}


const puterState = { ready: false, status: 'pending' };
let puterClient;
const puterModel = 'deepseek/deepseek-v4.1-flash';
const puterPublicId = 'puter/deepseek-v4.1-flash';
let puterDay = '', puterCount = 0, puterActive = 0;
async function puterPublicChat(req, res, body) {
  if (!puterState.ready) throw new ApiError(503, 'puter_unavailable', 'Puter no está disponible.');
  if (body.messages.some(m => !['system','user','assistant'].includes(m.role) || typeof m.content !== 'string') || body.tools?.length)
    throw new ApiError(400, 'unsupported_input', 'Puter admite mensajes de texto en esta ruta.');
  const prompt = body.messages.map(m => m.role + ': ' + m.content).join('\n');
  if (prompt.length > 12000) throw new ApiError(413, 'prompt_too_large', 'El mensaje es demasiado largo.');
  const day = new Date().toISOString().slice(0,10);
  if (day !== puterDay) { puterDay = day; puterCount = 0; }
  if (puterCount >= 300 || puterActive >= 2) throw new ApiError(429, 'puter_limit', 'Puter alcanzó el límite de uso público.');
  puterCount++; puterActive++;
  try {
    const reply = await Promise.race([puterClient.ai.chat(prompt, { model: puterModel }), delay(45000).then(() => { throw new Error('timeout'); })]);
    const content = reply?.message?.content;
    if (typeof content !== 'string' || !content) throw new Error('empty');
    const base = { id: 'chatcmpl-' + randomBytes(8).toString('hex'), created: Math.floor(Date.now()/1000), model: puterPublicId };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      for (const [delta, finish_reason] of [[{ role: 'assistant', content }, null], [{}, 'stop']])
        res.write('data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
      res.end('data: [DONE]\n\n');
    } else sendJson(res, 200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
  } catch { throw new ApiError(502, 'puter_error', 'Puter no pudo responder.'); }
  finally { puterActive--; }
}
async function initPuter() {
  if (!process.env.PUTER_AUTH_TOKEN) { puterState.status = 'not_configured'; return; }
  try {
    const { init } = await import('@heyputer/puter.js/src/init.cjs');
    puterClient = init(process.env.PUTER_AUTH_TOKEN);
    const reply = await Promise.race([puterClient.ai.chat('Reply only PONG.', { model: puterModel }), delay(45000).then(() => { throw new Error('timeout'); })]);
    puterState.ready = /PONG/i.test(reply?.message?.content ?? '');
    puterState.status = puterState.ready ? 'ok' : 'invalid_response';
  } catch { puterState.status = 'connection_or_auth_error'; }
}
async function puterChat(req, res) {
  if (!adminAuthenticated(req)) throw new ApiError(401, 'admin_required', 'Puter requiere acceso privado.');
  if (!puterState.ready) throw new ApiError(503, 'puter_unavailable', 'Puter no está disponible.');
  const body = await readRequest(req);
  if (typeof body.prompt !== 'string' || body.prompt.length > 12000) throw new ApiError(400, 'invalid_prompt', 'Prompt inválido.');
  const reply = await puterClient.ai.chat(body.prompt, { model: puterModel });
  sendJson(res, 200, { text: reply?.message?.content ?? '' });
}

const freepiState = { ready: false, plain: 'pending', stream: 'pending' };
let freepiBusy = false;

async function freepiRequest(messages, stream, signal) {
  return fetch('https://inference.freepi.ai/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: 'Bearer ' + freepiKey, 'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages, stream, max_tokens: 1024 }),
  });
}

async function verifyFreepi() {
  if (!freepiConfigured) return;
  // The public API currently advertises a single model. Fail closed if it disappears.
  try {
    const response = await fetch('https://inference.freepi.ai/v1/models', {
      headers: { authorization: 'Bearer ' + freepiKey }, signal: AbortSignal.timeout(15000), redirect: 'error'
    });
    const data = await response.json();
    if (!response.ok || !data.data?.some(m => m.id === 'deepseek-v4.1-flash')) {
      freepiState.plain = freepiState.stream = 'catalog_unavailable'; return;
    }
  } catch { freepiState.plain = freepiState.stream = 'catalog_unavailable'; return; }
  const messages = [{ role: 'user', content: 'Reply with only the word PONG.' }];
  for (const stream of [false, true]) {
    const mode = stream ? 'stream' : 'plain';
    try {
      const response = await freepiRequest(messages, stream, AbortSignal.timeout(45000));
      if (!response.ok) {
        freepiState[mode] = 'http_' + response.status;
        await response.body?.cancel();
        continue;
      }
      if (!stream) {
        const data = await response.json();
        freepiState[mode] = /\bPONG\b/i.test(data.choices?.[0]?.message?.content ?? '') ? 'ok' : 'invalid_response';
      } else {
        const raw = await response.text();
        let answer = '', finished = false;
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const item = line.slice(5).trim();
          if (item === '[DONE]') { finished = true; continue; }
          const event = JSON.parse(item);
          if (event.error) throw new Error('invalid_stream');
          answer += event.choices?.[0]?.delta?.content ?? '';
        }
        freepiState[mode] = response.headers.get('content-type')?.startsWith('text/event-stream') && finished &&
          /\bPONG\b/i.test(answer) ? 'ok' : 'invalid_stream';
      }
    } catch { freepiState[mode] = 'provider_error'; }
  }
  freepiState.ready = freepiState.plain === 'ok' && freepiState.stream === 'ok';
  console.log('[freepi] private chat QA', freepiState.plain, freepiState.stream);
}

async function freepiChat(req, res) {
  if (!adminAuthenticated(req)) throw new ApiError(401, 'admin_required', 'Freepi está en prueba privada. Ingresá desde el Dashboard.');
  if (!freepiState.ready) throw new ApiError(503, 'freepi_unavailable', 'Freepi todavía no superó las pruebas de conexión.');
  if (!['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])) throw new ApiError(403, 'invalid_origin', 'Abrí el chat desde Vértice.');
  const body = await readRequest(req);
  if (body?.model !== 'freepi/deepseek-v4.1-flash' || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 100 ||
      body.messages.some(m => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim()) ||
      body.messages.reduce((n,m) => n + m.content.length, 0) > 96000 ||
      (body.stream !== undefined && typeof body.stream !== 'boolean')) {
    throw new ApiError(400, 'invalid_request', 'Freepi admite conversaciones de texto en Chat.');
  }
  if (body.consent !== true) throw new ApiError(400, 'freepi_consent_required', 'Confirmá las condiciones de Freepi antes de enviar mensajes.');
  if (freepiBusy) throw new ApiError(429, 'freepi_busy', 'Ya hay una respuesta de Freepi en curso.');
  freepiBusy = true;
  const controller = new AbortController();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  res.once('close', onClose);
  try {
    const response = await freepiRequest(body.messages.map(({role,content}) => ({role,content})), Boolean(body.stream),
      AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]));
    if (!response.ok) {
      await response.body?.cancel();
      const code = response.status === 429 ? 429 : response.status === 403 ? 403 : 502;
      throw new ApiError(code, 'freepi_provider_error', 'Freepi devolvió HTTP ' + response.status + '.');
    }
    if (body.stream) {
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel();
        throw new ApiError(502, 'freepi_invalid_stream', 'Freepi no devolvió una respuesta en streaming.');
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
      await pipeline(Readable.fromWeb(response.body), res);
    } else {
      const data = await response.json();
      if (typeof data.choices?.[0]?.message?.content !== 'string' || !data.choices[0].message.content.trim()) {
        throw new ApiError(502, 'freepi_empty', 'Freepi devolvió una respuesta vacía.');
      }
      sendJson(res, 200, data);
    }
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'freepi_connection_error', 'Falló la conexión con Freepi.');
  } finally {
    freepiBusy = false;
    res.off('close', onClose);
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    res.setHeader('x-vertice-service', 'api');
    if (path === '/v1/work' || path.startsWith('/v1/work/')) {
      await work.route(req, res, url, readRequest, sendJson);
      return;
    }
    const assetPath = path === '/' && req.headers.accept?.includes('text/html') ? '/home' : path;
    const asset = playgroundAssets.get(['/playground/', '/dashboard/'].includes(assetPath) ? assetPath.slice(0, -1) : assetPath);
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
    if (path === '/v1/admin/login' && req.method === 'POST') {
      if (!['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])) throw new ApiError(403, 'invalid_origin', 'Origen no permitido.');
      const body = await readRequest(req);
      adminLogin(req, res, body?.password);
      return;
    }
    if (path === '/v1/admin/logout' && req.method === 'POST') {
      if (!['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])) throw new ApiError(403, 'invalid_origin', 'Origen no permitido.');
      const token = (req.headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith('vertice_admin='))?.slice(14);
      if (token) adminSessions.delete(token);
      sendJson(res, 200, { ok: true }, { 'set-cookie': 'vertice_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
      return;
    }
    if (path === '/v1/kado/status' && req.method === 'GET') {
      const isAdmin = adminAuthenticated(req);
      sendJson(res, 200, isAdmin ? { available: kadoState.ready, mode: 'private', checks: { plain: kadoState.plain, stream: kadoState.stream } }
        : { available: false, mode: 'private' });
      return;
    }
    if (path === '/v1/kado/chat' && req.method === 'POST') {
      await kadoChat(req, res);
      return;
    }
    if (path === '/v1/venice-guest/status' && req.method === 'GET') {
      if (!adminAuthenticated(req)) throw new ApiError(401, 'admin_required', 'Ingresá como administrador.');
      sendJson(res, 200, veniceGuestState); return;
    }
    if (path === '/v1/puter/status' && req.method === 'GET') {
      if (!adminAuthenticated(req)) throw new ApiError(401, 'admin_required', 'Acceso privado.');
      sendJson(res, 200, puterState); return;
    }
    if (path === '/v1/puter/chat' && req.method === 'POST') { await puterChat(req, res); return; }
    if (path === '/v1/freepi/status' && req.method === 'GET') {
      const isAdmin = adminAuthenticated(req);
      sendJson(res, 200, isAdmin ? { available: freepiState.ready, mode: 'private', checks: { plain: freepiState.plain, stream: freepiState.stream } }
        : { available: false, mode: 'private' });
      return;
    }
    if (path === '/v1/freepi/chat' && req.method === 'POST') {
      await freepiChat(req, res);
      return;
    }
    if (path === '/v1/providers' && !adminAuthenticated(req)) {
      throw new ApiError(401, 'admin_required', 'Ingresá como administrador.');
    }
    if (path === '/v1/dashboard/model-test' && req.method === 'GET') {
      sendJson(res, 200, { run: modelTest });
      return;
    }
    if (path === '/v1/dashboard/model-test' && req.method === 'POST') {
      if (!['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])) {
        throw new ApiError(403, 'invalid_origin', 'Abrí la prueba desde el panel de Vértice.');
      }
      await readRequest(req);
      dashboardCatalog();
      if (dashboardPending) await dashboardPending;
      const recent = modelTest && (!modelTest.finishedAt || Date.now() - modelTest.finishedAt < MODEL_TEST_COOLDOWN);
      if (!recent) {
        const models = dashboardCatalog().models;
        if (!models.length) throw new ApiError(503, 'catalog_unavailable', 'El catálogo todavía se está cargando.');
        const run = { total: models.length, startedAt: Date.now(), finishedAt: null, results: [] };
        modelTest = run;
        void checkDashboardModels(models, run);
      }
      sendJson(res, modelTest.finishedAt ? 200 : 202, { run: modelTest });
      return;
    }
    if (req.method === 'GET' && (path === '/v1/dashboard' || path === '/dashboard/opencode.json')) {
      let catalog = dashboardCatalog();
      if (!catalog.models.length && dashboardPending) {
        await Promise.race([dashboardPending, delay(1600, undefined, { ref: false })]);
        catalog = dashboardCatalog();
      }
      if (path === '/dashboard/opencode.json') {
        if (!catalog.models.length) throw new ApiError(503, 'catalog_unavailable', 'El catálogo todavía se está cargando.');
        sendJson(res, 200, discoveredOpenCode(catalog.models.filter(model => !catalog.offlineIds.has(model.id))),
          { 'content-disposition': 'attachment; filename="opencode.json"' });
      } else {
        sendJson(res, 200, dashboardSnapshot(catalog.models, catalog.verifiedIds, catalog.degraded, catalog.offlineIds));
      }
      return;
    }
    if (req.method === 'GET' && (path === '/health' || path === '/')) {
      sendJson(res, 200, { status: 'ok', service: 'Vértice API' });
      return;
    }
    if (req.method === 'GET' && (path === '/v1/models' || path === '/v1/providers')) {
      const providers = [...config.providers.values()];
      const catalogs = await Promise.all(providers.map(provider => loadCatalog(provider, config.catalogTimeout)));
      const freeModels = freeProviders.flatMap(verifiedFreeModels);
      if (path === '/v1/providers') {
        sendJson(res, 200, { providers: providers.map((provider, index) => ({
          id: provider.id, status: catalogs[index].state, model_count: catalogs[index].models.length,
          ...(catalogs[index].error ? { error: catalogs[index].error } : {}),
        })).concat([...Map.groupBy(freeProviders, provider => provider.id)].map(([id, slots]) => {
          const models = new Set(slots.flatMap(verifiedFreeModels).map(model => model.id));
          const primary = slots[0];
          const error = slots.every(provider => provider.error) ? primary.error : undefined;
          return {
            id, model_count: models.size, status: slots.some(provider => provider.testing) ? 'checking' :
              models.size ? 'ok' : error ? 'unavailable' : 'empty',
            ...(error ? { error } : {}),
            checks: Array.from(primary.results, ([id, result]) => ({ id, ...result })),
            credentials: slots.map(provider => ({
              slot: provider.slot, testing: provider.testing, model_count: verifiedFreeModels(provider).length,
              catalog: provider.catalogInfo,
              ...(provider.error ? { error: provider.error } : {}),
              checks: Array.from(provider.results, ([id, result]) => ({
                id, plain: result.plain, stream: result.stream,
                ...(result.runtime_error ? { runtime_error: result.runtime_error, retryAt: result.retryAt } : {}),
              })),
            })),
          };
        })) });
        return;
      }
      if (!freeModels.length && catalogs.every(catalog => catalog.state === 'disabled' || catalog.state === 'unavailable')) {
        throw new ApiError(503, 'catalog_unavailable', 'Ningún catálogo está disponible. Revisá /v1/providers.');
      }
      sendJson(res, 200, {
        object: 'list',
        data: [...new Map([...catalogs.flatMap(catalog => catalog.models), ...freeModels, ...(puterState.ready ? [{ id: puterPublicId, object: 'model', owned_by: 'puter' }] : [])].map(model => [model.id, model])).values()],
      });
      return;
    }
    // TEMPORAL: autoprueba de los modelos de Duck desde Render. Se elimina tras las pruebas.
    if (req.method === 'GET' && path === '/v1/selftest') {
      const token = process.env.DUCK_SELFTEST_TOKEN;
      if (!token || url.searchParams.get('token') !== token) throw new ApiError(404, 'not_found', 'Ruta inexistente.');
      if (url.searchParams.get('start') === '1' && !selftest.running) {
        selftest.running = true;
        selftest.results = [];
        runSelftest(config, ['glm', 'ovh'].includes(url.searchParams.get('provider')) ? url.searchParams.get('provider') : 'duck').catch(error => selftest.results.push({ fatal: String(error?.message ?? error) }))
          .finally(() => { selftest.running = false; });
      }
      sendJson(res, 200, selftest);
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
  void verifyKado();
  void verifyFreepi();
  void initPuter();
  void probeVeniceGuest();
  for (const provider of freeProviders) {
    void verifyFreeProvider(provider);
    setInterval(() => { if (!provider.testing) void verifyFreeProvider(provider); }, 15 * 60_000).unref();
  }
});
process.once('SIGTERM', () => { work.stop(); server.close(); });
