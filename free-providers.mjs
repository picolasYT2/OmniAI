import { setTimeout as delay } from 'node:timers/promises';

const FREE_MODEL_PLAN = new Set(['claude-haiku-5.5', 'gpt-6.2-astra', 'gpt-6-luna', 'grok-4.7', 'glm-5.3-flash', 'deepseek-v4.1-flash-1017']);
const FINAL_FREE_PLAN = new Set(['openai/gpt-6-luna', 'deepseek/deepseek-v4-flash']);
const NEW_SOURCES = ['freemodel', 'finalrouter', 'unorouter', 'literouter', 'groq', 'sambanova'];

const SOURCES = [
  ['groq', 'https://api.groq.com/openai/v1/', 'GROQ_API_KEY'],
  ['sambanova', 'https://api.sambanova.ai/v1/', 'SAMBANOVA_API_KEY'],
  ['xkiro', 'https://api.xkiro.com/v1/', 'XKIRO_API_KEY'],
  ['tokenharbor', 'https://tokenharbor.ai/v1/', 'TOKENHARBOR_API_KEY'],
  ['freeai', 'https://api.free.ai/v1/', 'FREE_AI_API_KEY'],
  ['pirouter', 'https://api.pirouter.ai/v1/', 'PIROUTER_API_KEY'],
  ['rerouter', 'https://api.rerouter.dev/v1/', 'REROUTER_API_KEY'],
  ['experiential', 'https://api.experientiallabs.ai/v1/', 'EXPLABS_API_KEY'],
  ['freemodel', 'https://freemodel.in/v1/', 'FREEMODEL_API_KEY'],
  ['finalrouter', 'https://finalrouter.com/api/v1/', 'FINALROUTER_API_KEY'],
  ['literouter', 'https://api.literouter.com/v1/', 'LITEROUTER_API_KEY'],
  ['unorouter', 'https://api.unorouter.com/v1/', 'UNOROUTER_API_KEY'],
];
const CATALOG_TTL = 60_000;

export const isQwenModel = id => typeof id === 'string' && /(?:^|[\/_.:-])qwen/i.test(id);

function isFree(source, entry) {
  if (typeof entry?.id !== 'string' || !/^[a-zA-Z0-9_./:-]{1,180}$/.test(entry.id) || isQwenModel(entry.id)) return false;
  if (source === 'groq') return ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'].includes(entry.id);
  if (source === 'sambanova') return ['gpt-oss-120b', 'gemma-4-31B-it'].includes(entry.id);
  if (source === 'literouter') return entry.id.endsWith(':free') && entry.free === true && entry.type === 'chat';
  if (source === 'tokenharbor') return entry.id.endsWith(':free');
  if (source === 'freemodel') return entry.type === 'chat' && FREE_MODEL_PLAN.has(entry.id);
  if (source === 'finalrouter') return FINAL_FREE_PLAN.has(entry.id);
  if (source === 'unorouter') return entry.id.endsWith(':free') &&
    entry.supported_endpoint_types?.includes('openai') && !entry.supported_endpoint_types.includes('embedding');
  const price = entry.pricing;
  if (source === 'pirouter') {
    // PiRouter publishes list prices even on its promotional routes. Require
    // a live offer and call its documented free-only alias.
    const expiry = Date.parse(entry.expiration_date);
    return /^openai\/gpt-[a-z0-9.-]+-free$/i.test(entry.id) && expiry > Date.now() &&
      entry.architecture?.output_modalities?.includes('text');
  }
  if (source === 'rerouter') {
    return entry.id.endsWith(':free') && !entry.image_params;
  }
  if (source === 'experiential') {
    if (entry.supports_completions !== true || entry.emits_images === true) return false;
    if (entry.id.endsWith(':free')) return true;
    // The core allowance on regularly priced routes can fall through to
    // purchased credits. A plain ID must be zero across the entire tariff.
    return entry.input_cost_per_million_tokens_usd === 0 && entry.output_cost_per_million_tokens_usd === 0 &&
      price?.input_nano_usd_per_million_tokens === 0 && price.output_nano_usd_per_million_tokens === 0 &&
      Object.entries(price).every(([field, rate]) => field === 'long_context' && rate?.input_threshold_tokens
        ? Object.entries(rate).every(([key, value]) => key === 'input_threshold_tokens' || value == null || value === 0)
        : rate == null || rate === 0);
  }
  if (source === 'freeai') {
    return entry.owned_by === 'free.ai' && ['0', 0].includes(price?.prompt) && ['0', 0].includes(price?.completion);
  }
  return entry.modality === 'chat' && entry.access_tier === 'free' &&
    !entry.long_context_threshold_tokens && price?.input === 0 && price.output === 0 &&
    (price.cache_read ?? 0) === 0 && (price.cache_write ?? 0) === 0;
}

export function createFreeProviders(env) {
  return SOURCES.flatMap(([id, base, variable]) => {
    const keys = [env[variable]?.trim(), env[variable + '_BACKUP']?.trim(), env[variable + '_BACKUP_2']?.trim()];
    return keys.flatMap((key, index) => key && !keys.slice(0, index).includes(key)
      ? [{ id, url: new URL(base), key, slot: index === 0 ? 'primary' : index === 1 ? 'backup' : 'backup_2', testing: true, results: new Map() }] : []);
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
    const restricted = provider.id === 'freemodel' ? FREE_MODEL_PLAN : provider.id === 'finalrouter' ? FINAL_FREE_PLAN : null;
    // These services use the same model IDs for paid and free requests. Serve
    // only keys whose catalog is still restricted to the documented free plan.
    const freeData = restricted && value.data.some(entry => !restricted.has(entry.id)) ? [] : value.data;
    const models = new Map(freeData.filter(entry => isFree(provider.id, entry) &&
      entry.access?.available !== false && !entry.maintenance_until).map(entry => [entry.id, entry]));
    for (const model of provider.results.keys()) {
      if (!models.has(model)) provider.results.delete(model);
    }
    provider.catalog = { models, expiresAt: Date.now() + CATALOG_TTL };
    return models;
  })().finally(() => { provider.pendingCatalog = undefined; });
  return provider.pendingCatalog;
}

export async function stillFree(provider, model) {
  try { return (await freeCatalog(provider)).has(model); }
  catch { return false; }
}

function cleanId(id) {
  return id.replace(/^(freeai|free)\//i, '').replace(/(?::free|-free)$/i, '');
}

function upstreamId(provider, model) {
  return provider.id === 'pirouter' ? cleanId(model).slice('openai/'.length) + ':free' : model;
}

function modelIdentity(provider, model) {
  const id = cleanId(model).toLowerCase();
  if (['rerouter', 'experiential', ...NEW_SOURCES].includes(provider.id)) {
    if (id === 'claude-haiku-5-5' || id === 'claude-haiku-5.5') return 'anthropic/claude-haiku-5.5';
    if (/^gpt-6(?:\.\d+)?-(luna|sol|astra|terra)$/.test(id)) return 'openai/' + id;
    if (id === 'gpt-oss-120b') return 'openai/gpt-oss-120b';
    if (id === 'gemma-4-31b-it') return 'google/' + id;
    if (id === 'grok-4.7') return 'xai/' + id;
    if (id === 'glm-5.3-flash') return 'z-ai/' + id;
    if (id === 'deepseek-v4.1-flash-1017') return 'deepseek/' + id;
    if (id === 'deepseek-v4.1-flash-latest') return 'deepseek/' + id;
    // Other unqualified aliases are provider-specific.
    if (!id.includes('/')) return provider.id + '/' + id;
  }
  return id;
}

function sameModel(provider, id, value) {
  if (typeof value !== 'string') return false;
  if (value === id || value === upstreamId(provider, id) || cleanId(value) === cleanId(id)) return true;
  return ['pirouter', 'rerouter', 'experiential', ...NEW_SOURCES].includes(provider.id) &&
    (modelIdentity(provider, value) === modelIdentity(provider, id) ||
      (provider.id === 'pirouter' && cleanId(value) === cleanId(id).slice('openai/'.length)));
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
        model, stream, ...(['freemodel', 'unorouter'].includes(provider.id) ? { max_completion_tokens: 512 } : { max_tokens: 256 }),
        messages: [{ role: 'user', content: 'Reply with only the word PONG.' }],
      }),
    });
    if (!response.ok) {
      if (provider.id === 'unorouter' && response.status === 403) {
        const details = await response.json().catch(() => null);
        if (details?.error?.code === 'consent_required') return 'consent_required';
      } else {
        await response.body?.cancel();
      }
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
    provider.error = undefined;
    provider.testing = true;
    const models = [...(await freeCatalog(provider)).keys()].filter(model => !isVerified(provider, model));
    if (provider.id === 'unorouter') {
      const priority = ['claude-haiku-5-5:free', 'gpt-6-luna:free'];
      models.sort((a, b) => Number(priority.includes(b)) - Number(priority.includes(a)));
    }
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(['rerouter', 'literouter'].includes(provider.id) ? 1 : 2, models.length) }, async () => {
      while (next < models.length) {
        const model = models[next++];
        let servedModel;
        const matchesModel = value => {
          if (isQwenModel(value)) return false;
          if (provider.id === 'rerouter' && model === 'rerouter-auto:free') {
            return typeof value === 'string' && /^[a-zA-Z0-9_./:-]{1,180}$/.test(value);
          }
          if (provider.id !== 'freeai') return sameModel(provider, model, value);
          // Free.ai returns its backing model ID rather than the route in the catalog.
          if (typeof value !== 'string' || !/^[a-zA-Z0-9_./:-]{1,180}$/.test(value)) return false;
          servedModel ??= value;
          return servedModel === value;
        };
        const upstream = upstreamId(provider, model);
        let plain = provider.results.get(model)?.plain;
        if (plain !== 'ok') {
          plain = await probe(provider, upstream, false, matchesModel);
          provider.results.set(model, { plain, stream: 'not_tested' });
          if (plain === 'ok' && ['unorouter', 'literouter', 'groq', 'sambanova'].includes(provider.id)) {
            await delay(provider.id === 'literouter' ? 8_000 : 63_000, undefined, { ref: false });
          }
        }
        const stream = plain === 'ok' ? await probe(provider, upstream, true, matchesModel) : 'not_tested';
        provider.results.set(model, { plain, stream, ...(servedModel ? { served_model: servedModel } : {}) });
        console.log('[free-model]', provider.id, provider.slot, model, plain, stream);
        if (provider.id === 'literouter') await delay(8_000, undefined, { ref: false });
      }
    }));
  } catch (error) {
    provider.error = /^http_\d{3}$|^invalid_catalog$/.test(error.message) ? error.message : 'catalog_unavailable';
    console.log('[free-catalog]', provider.id, provider.slot, provider.error);
  } finally {
    provider.testing = false;
  }
}

function isVerified(provider, model) {
  const result = provider.results.get(model);
  return result?.plain === 'ok' && result.stream === 'ok' && provider.catalog?.models.has(model);
}

function publicId(provider, model) {
  if (provider.id === 'freeai') return 'freeai/' + model;
  if (['pirouter', 'rerouter', 'experiential', ...NEW_SOURCES].includes(provider.id)) return modelIdentity(provider, model);
  return model;
}

export function freeModelRoute(providers, id) {
  const routes = providers.flatMap(provider => [...provider.results.keys()]
    .filter(model => isVerified(provider, model))
    .map(model => ({ provider, model: upstreamId(provider, model), catalogModel: model })));
  const direct = routes.filter(({ provider, catalogModel }) => publicId(provider, catalogModel) === id);
  const preferred = direct[0];
  if (!preferred) return;
  const identity = modelIdentity(preferred.provider, preferred.catalogModel);
  const alternatives = routes.filter(route => route.provider !== preferred.provider &&
    (route.provider.id === preferred.provider.id
      ? route.catalogModel === preferred.catalogModel
      : route.provider.id !== 'freeai' && preferred.provider.id !== 'freeai' &&
        modelIdentity(route.provider, route.catalogModel) === identity));
  alternatives.sort((a, b) => Number(b.provider.id === preferred.provider.id) - Number(a.provider.id === preferred.provider.id));
  return { ...preferred, fallbacks: alternatives };
}

export function verifiedFreeModels(provider) {
  return Array.from(provider.results.keys()).filter(model => isVerified(provider, model))
    .map(model => ({
      id: publicId(provider, model),
      object: 'model', created: 0, owned_by: provider.id,
    }));
}
