const SOURCES = [
  ['xkiro', 'https://api.xkiro.com/v1/', 'XKIRO_API_KEY'],
  ['tokenharbor', 'https://tokenharbor.ai/v1/', 'TOKENHARBOR_API_KEY'],
  ['freeai', 'https://api.free.ai/v1/', 'FREE_AI_API_KEY'],
];
const CATALOG_TTL = 60_000;

function isFree(source, entry) {
  if (typeof entry?.id !== 'string' || !/^[a-zA-Z0-9_./:-]{1,180}$/.test(entry.id)) return false;
  if (source === 'tokenharbor') return entry.id.endsWith(':free');
  const price = entry.pricing;
  if (source === 'freeai') {
    return entry.owned_by === 'free.ai' && ['0', 0].includes(price?.prompt) && ['0', 0].includes(price?.completion);
  }
  return entry.modality === 'chat' && entry.access_tier === 'free' &&
    !entry.long_context_threshold_tokens && price?.input === 0 && price.output === 0 &&
    (price.cache_read ?? 0) === 0 && (price.cache_write ?? 0) === 0;
}

export function createFreeProviders(env) {
  return SOURCES.flatMap(([id, base, variable]) => {
    const key = env[variable]?.trim();
    return key ? [{ id, url: new URL(base), key, testing: true, results: new Map() }] : [];
  });
}

async function freeCatalog(provider) {
  if (provider.catalog?.expiresAt > Date.now()) return provider.catalog.models;
  provider.pendingCatalog ??= (async () => {
    const response = await fetch(new URL('models', provider.url), {
      headers: { authorization: 'Bearer ' + provider.key },
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('http_' + response.status);
    }
    const value = await response.json();
    if (!Array.isArray(value?.data)) throw new Error('invalid_catalog');
    const models = new Map(value.data.filter(entry => isFree(provider.id, entry) &&
      entry.access?.available !== false && !entry.maintenance_until).map(entry => [entry.id, entry]));
    provider.catalog = { models, expiresAt: Date.now() + CATALOG_TTL };
    return models;
  })().finally(() => { provider.pendingCatalog = undefined; });
  return provider.pendingCatalog;
}

export async function stillFree(provider, model) {
  try { return (await freeCatalog(provider)).has(model); }
  catch { return false; }
}

function sameModel(id, value) {
  return value === id || (id.endsWith(':free') && value === id.slice(0, -5));
}

function replyIsValid(reply) {
  return typeof reply === 'string' && /\bPONG\b/i.test(reply);
}

async function probe(provider, model, stream, matchesModel) {
  try {
    const signal = AbortSignal.timeout(15_000);
    const response = await fetch(new URL('chat/completions', provider.url), {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + provider.key, 'content-type': 'application/json',
        accept: stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify({
        model, stream, max_tokens: 256,
        messages: [{ role: 'user', content: 'Reply with only the word PONG.' }],
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return 'http_' + response.status;
    }
    if (!stream) {
      const data = await response.json();
      return matchesModel(data.model) && replyIsValid(data.choices?.[0]?.message?.content)
        ? 'ok' : 'invalid_response';
    }
    if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
      await response.body?.cancel();
      return 'invalid_stream';
    }
    let reply = '', pending = '', identified = false, finished = false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      if (pending.length > 256_000 || reply.length > 16_000) return 'invalid_stream';
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') { finished = true; continue; }
        const event = JSON.parse(payload);
        if (event.error || (event.model && !matchesModel(event.model))) return 'invalid_stream';
        if (event.model) identified = true;
        const choice = event.choices?.[0];
        if (typeof choice?.delta?.content === 'string') reply += choice.delta.content;
        if (choice?.finish_reason === 'stop') finished = true;
      }
    }
    return identified && finished && replyIsValid(reply) ? 'ok' : 'invalid_stream';
  } catch (error) {
    return error.name === 'TimeoutError' || error.name === 'AbortError' ? 'timeout' : 'provider_error';
  }
}

export async function verifyFreeProvider(provider) {
  try {
    const models = [...(await freeCatalog(provider)).keys()];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(2, models.length) }, async () => {
      while (next < models.length) {
        const model = models[next++];
        let servedModel;
        const matchesModel = value => {
          if (provider.id !== 'freeai') return sameModel(model, value);
          // Free.ai returns its backing model ID rather than the route in the catalog.
          if (typeof value !== 'string' || !/^[a-zA-Z0-9_./:-]{1,180}$/.test(value)) return false;
          servedModel ??= value;
          return servedModel === value;
        };
        const plain = await probe(provider, model, false, matchesModel);
        const stream = await probe(provider, model, true, matchesModel);
        provider.results.set(model, { plain, stream, ...(servedModel ? { served_model: servedModel } : {}) });
        console.log('[free-model]', provider.id, model, plain, stream);
      }
    }));
  } catch (error) {
    provider.error = /^http_\d{3}$|^invalid_catalog$/.test(error.message) ? error.message : 'catalog_unavailable';
    console.log('[free-catalog]', provider.id, provider.error);
  } finally {
    provider.testing = false;
  }
}

function isVerified(provider, model) {
  const result = provider.results.get(model);
  return result?.plain === 'ok' && result.stream === 'ok' && provider.catalog?.models.has(model);
}

export function freeModelRoute(providers, id) {
  for (const provider of providers) {
    if (provider.id === 'freeai' && !id.startsWith('freeai/')) continue;
    const model = provider.id === 'freeai' ? id.slice('freeai/'.length) : id;
    if (isVerified(provider, model)) return { provider, model };
  }
}

export function verifiedFreeModels(provider) {
  return Array.from(provider.results.keys()).filter(model => isVerified(provider, model))
    .map(model => ({
      id: provider.id === 'freeai' ? 'freeai/' + model : model,
      object: 'model', created: 0, owned_by: provider.id,
    }));
}
