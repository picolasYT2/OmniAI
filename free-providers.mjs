import { setTimeout as delay } from 'node:timers/promises';

const FREE_MODEL_PLAN = new Set(['claude-haiku-5.5', 'gpt-6.2-astra', 'gpt-6-luna', 'grok-4.7', 'glm-5.3-flash', 'deepseek-v4.1-flash-1017']);
const FINAL_FREE_PLAN = new Set(['openai/gpt-6-luna', 'deepseek/deepseek-v4-flash']);
const NEW_SOURCES = ['freemodel', 'finalrouter', 'unorouter', 'literouter', 'groq', 'sambanova', 'requesty', 'openrouter'];

const DAHL_MODELS = new Set(['MiniMaxAI/MiniMax-M2.7', 'deepseek-ai/DeepSeek-V4-Flash-0731', 'zai-org/GLM-5.3-Flash']);
const RYNA_MODELS = ["ryna/deepseek-v4.1-flash-1017","ryna/deepseek-v4.1-flash-1017-uncensored","ryna/deepseek-v4.1-flash-1214","ryna/deepseek-v4.1-flash-1214-uncensored","ryna/glm-5.3-flash","ryna/glm-5.3-flash-uncensored","ryna/gpt-6-luna","ryna/mistral-5-flash","ryna/mistral-5-nano","ryna/mistral-large-4","ryna/muse-ember-1.1","ryna/muse-spark-open","ryna/particle-1","ryna/subq-savant-1.4","ryna/subq-savant-1.4-uncensored","ryna/subq-savant-1.5"];
const SOURCES = [
  ['inferaft', 'https://inferaft.com/v1/', 'INFERAFT_API_KEY'],
  ['apinex', 'https://api.apinex.bond/v1/', 'APINEX_API_KEY'],
  ['ryna', 'https://router.rynaqrtz.my.id/v1/', 'RYNA_API_KEY'],
  ['openrouter', 'https://openrouter.ai/api/v1/', 'OPENROUTER_API_KEY'],
  ['requesty', 'https://router.requesty.ai/v1/', 'REQUESTY_API_KEY'],
  ['groq', 'https://api.groq.com/openai/v1/', 'GROQ_API_KEY'],
  ['xkiro', 'https://api.xkiro.com/v1/', 'XKIRO_API_KEY'],
  ['tokenharbor', 'https://tokenharbor.ai/v1/', 'TOKENHARBOR_API_KEY'],
  ['freeai', 'https://api.free.ai/v1/', 'FREE_AI_API_KEY'],
  ['pirouter', 'https://api.pirouter.ai/v1/', 'PIROUTER_API_KEY'],
  ['rerouter', 'https://api.rerouter.dev/v1/', 'REROUTER_API_KEY'],
  ['experiential', 'https://api.experientiallabs.ai/v1/', 'EXPLABS_API_KEY'],
  ['literouter', 'https://api.literouter.com/v1/', 'LITEROUTER_API_KEY'],
  ['unorouter', 'https://api.unorouter.com/v1/', 'UNOROUTER_API_KEY'],
];
const CATALOG_TTL = 60_000;

export const isQwenModel = id => typeof id === 'string' && /(?:^|[\/_.:-])qwen/i.test(id);

function isFree(source, entry) {
  if (source === 'inferaft') return entry?.id === 'deepseek-v4.1-flash' && Date.now() < Date.parse('2027-03-31T00:00:00Z');
  if (source === 'apinex') return typeof entry?.id === 'string' && /^free\/[a-zA-Z0-9_./:-]{1,150}$/.test(entry.id) && !/(embed|rerank|audio|image|speech|decision|jev)/i.test(entry.id);
  if (typeof entry?.id !== 'string' || !/^[a-zA-Z0-9_./:-]{1,180}$/.test(entry.id) || isQwenModel(entry.id)) return false;
  if (source === 'requesty') return entry.input_price === 0 && entry.output_price === 0 && !/(embed|rerank|audio|image|speech)/i.test(entry.id);
  if (source === 'openrouter') return entry.id.endsWith(':free') && Number(entry.pricing?.prompt) === 0 && Number(entry.pricing?.completion) === 0 && entry.pricing?.prompt != null && entry.pricing?.completion != null && entry.architecture?.output_modalities?.includes('text');
  if (source === 'dahl') return DAHL_MODELS.has(entry.id);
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

// Dahl keys spend only tokens explicitly allocated to them. Never buy or
// transfer credits automatically. An empty key cannot publish any routes.
async function checkDahlBalance(provider) {
  const response = await fetch(new URL('/tokens/current', provider.url), {
    headers: { authorization: 'Bearer ' + provider.key },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('http_' + response.status);
  }
  const data = await response.json();
  if (!Number.isFinite(data.available_tokens)) throw new Error('invalid_balance');
  if (data.available_tokens <= 0) throw new Error('quota_exhausted');
}

async function freeCatalog(provider) {
  if (provider.catalog?.expiresAt > Date.now()) return provider.catalog.models;
  provider.pendingCatalog ??= (async () => {
    if (provider.id === 'ryna') {
      const models = new Map(RYNA_MODELS.map(id => [id, { id }]));
      provider.catalogInfo = { total: models.size, eligible: models.size };
      provider.catalog = { models, expiresAt: Date.now() + CATALOG_TTL }; provider.error = undefined; return models;
    }
    if (provider.id === 'dahl') await checkDahlBalance(provider);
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
    const restrictedPlan = !!restricted && value.data.some(entry => !restricted.has(entry.id));
    const freeData = restrictedPlan ? [] : value.data;
    const models = new Map(freeData.filter(entry => isFree(provider.id, entry) &&
      entry.access?.available !== false && !entry.maintenance_until).map(entry => [entry.id, entry]));
    for (const model of provider.results.keys()) {
      if (!models.has(model)) provider.results.delete(model);
    }
    provider.catalogInfo = { total: value.data.length, eligible: models.size,
      reason: restrictedPlan ? 'free_plan_not_confirmed' : models.size ? undefined : 'no_eligible_free_models' };
    provider.error = undefined;
    provider.catalog = { models, expiresAt: Date.now() + CATALOG_TTL };
    return models;
  })().catch(error => {
    provider.error = /^http_\d{3}$|^invalid_catalog$|^invalid_balance$|^quota_exhausted$/.test(error.message)
      ? error.message : 'catalog_unavailable';
    // Do not serve a stale paid/unauthorized catalog after a failed refresh.
    // Preserve previous probe results for recovery once the catalog is valid.
    provider.catalog = undefined;
    throw error;
  }).finally(() => { provider.pendingCatalog = undefined; });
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
  if (provider.id === 'ryna' && value.replaceAll('.', '-') === id.replace(/^ryna\//, '').replaceAll('.', '-')) return true;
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
    const signal = AbortSignal.timeout(35_000);
    const response = await fetch(new URL('chat/completions', provider.url), {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + provider.key, ...(provider.id === 'ryna' ? { 'x-bf-vk': provider.key } : {}), 'content-type': 'application/json',
        accept: stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify({
        model, stream, ...(['freemodel', 'unorouter'].includes(provider.id) ? { max_completion_tokens: 1024 } : { max_tokens: 1024 }),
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
      if (data.error) return 'provider_response_error';
      if (!matchesModel(data.model)) return 'unexpected_model';
      const choice = data.choices?.[0];
      if (choice?.finish_reason === 'length' && !replyIsValid(choice?.message?.content)) return 'output_limit';
      return replyIsValid(choice?.message?.content) ? 'ok' : 'invalid_response';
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
    const models = [...(await freeCatalog(provider)).keys()].filter(model => {
      const result = provider.results.get(model);
      if (result?.runtime_error) return (result.retryAt ?? 0) <= Date.now();
      if (isVerified(provider, model)) return false;
      // A denied or exhausted model is not fixed by hammering the upstream.
      // Check again periodically, but less frequently than transient failures.
      const permanent = ['http_401', 'http_402', 'http_403', 'consent_required'];
      if ([result?.plain, result?.stream].some(code => permanent.includes(code))) {
        return Date.now() - (result.checkedAt ?? 0) >= 60 * 60_000;
      }
      return true;
    });
    if (provider.id === 'unorouter') {
      const priority = ['claude-haiku-5-5:free', 'gpt-6-luna:free'];
      models.sort((a, b) => Number(priority.includes(b)) - Number(priority.includes(a)));
    }
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(['apinex', 'rerouter', 'literouter', 'openrouter'].includes(provider.id) ? 1 : 2, models.length) }, async () => {
      while (next < models.length) {
        const model = models[next++];
        let servedModel;
        const matchesModel = value => {
          if (provider.id !== 'apinex' && isQwenModel(value)) return false;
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
        let plain = provider.results.get(model)?.runtime_error ? undefined : provider.results.get(model)?.plain;
        if (plain !== 'ok') {
          plain = await probe(provider, upstream, false, matchesModel);
          provider.results.set(model, { plain, stream: 'not_tested', checkedAt: Date.now() });
          if (plain === 'ok' && ['unorouter', 'literouter'].includes(provider.id)) {
            await delay(provider.id === 'literouter' ? 8_000 : 63_000, undefined, { ref: false });
          }
        }
        const stream = plain === 'ok' ? await probe(provider, upstream, true, matchesModel) : 'not_tested';
        provider.results.set(model, { plain, stream, checkedAt: Date.now(), ...(servedModel ? { served_model: servedModel } : {}) });
        console.log('[free-model]', provider.id, provider.slot, model, plain, stream);
        if (provider.id === 'literouter' || provider.id === 'apinex') await delay(25_000, undefined, { ref: false });
      }
    }));
  } catch (error) {
    provider.error ??= 'catalog_unavailable';
    console.log('[free-catalog]', provider.id, provider.slot, provider.error);
  } finally {
    provider.testing = false;
  }
}

function isVerified(provider, model) {
  const result = provider.results.get(model);
  return !provider.error && result?.plain === 'ok' && result.stream === 'ok' && provider.catalog?.models.has(model);
}

function publicId(provider, model) {
  if (['inferaft', 'apinex'].includes(provider.id)) return provider.id + '/' + cleanId(model);
  if (provider.id === 'dahl') return 'dahl/' + model;
  if (provider.id === 'freeai') return 'freeai/' + model;
  if (['pirouter', 'rerouter', 'experiential', ...NEW_SOURCES].includes(provider.id)) return modelIdentity(provider, model);
  return model;
}

export function recordRouteOutcome(provider, model, error) {
  if (!provider || !model) return;
  const result = provider.results.get(model);
  if (!result) return;
  if (!error) {
    delete result.runtime_error;
    delete result.retryAt;
    return;
  }
  // A malformed request is not evidence that a model is offline.
  if ([400, 404, 413, 422].includes(error.status)) return;
  result.runtime_error = error.code || 'provider_error';
  const retryAfter = Number(error.headers?.['retry-after']);
  result.retryAt = Date.now() + Math.max(60_000, Number.isFinite(retryAfter) ? retryAfter * 1000 : 0);
}

export function freeModelRoute(providers, id) {
  const routes = providers.flatMap(provider => [...provider.results.keys()]
    .filter(model => isVerified(provider, model))
    .map(model => ({ provider, model: upstreamId(provider, model), catalogModel: model })));
  const direct = routes.filter(({ provider, catalogModel }) => publicId(provider, catalogModel) === id);
  const known = providers.flatMap(provider => [...provider.results.keys()].map(catalogModel => ({ provider, catalogModel })))
    .find(({ provider, catalogModel }) => publicId(provider, catalogModel) === id);
  const preferred = direct[0] ?? known;
  if (!preferred) return;
  const identity = modelIdentity(preferred.provider, preferred.catalogModel);
  const candidates = routes.filter(route =>
    (route.provider.id === preferred.provider.id
      ? route.catalogModel === preferred.catalogModel
      : !['freeai', 'dahl'].includes(route.provider.id) && !['freeai', 'dahl'].includes(preferred.provider.id) &&
        modelIdentity(route.provider, route.catalogModel) === identity) || direct.includes(route));
  // Prefer a working backup rather than hitting a known failing primary on
  // every chat turn. A cooldown does not erase the model from the catalog.
  const cooling = candidate => (candidate.provider.results.get(candidate.catalogModel)?.retryAt ?? 0) > Date.now();
  candidates.sort((a, b) => Number(cooling(a)) - Number(cooling(b)) ||
    Number(b.provider.id === preferred.provider.id) - Number(a.provider.id === preferred.provider.id));
  if (!candidates.length) return;
  return { ...candidates[0], fallbacks: candidates.slice(1) };
}

export function verifiedFreeModels(provider) {
  return Array.from(provider.results.keys()).filter(model => isVerified(provider, model))
    .map(model => ({
      id: publicId(provider, model),
      object: 'model', created: 0, owned_by: provider.id,
    }));
}
