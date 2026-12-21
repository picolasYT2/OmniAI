import geoip from 'geoip-country';
import { Transform } from 'node:stream';

const FIVE_MINUTES = 300_000;
const DAY = 86_400_000;
const started = Math.round(Date.now() - process.uptime() * 1000);
const buckets = new Map();
const observations = new Map();
const maxModels = 512;
let cpu = process.cpuUsage();
let cpuTime = performance.now();
let cpuPercent = null;
const sample = setInterval(() => {
  const now = performance.now();
  const next = process.cpuUsage();
  cpuPercent = Math.round((next.user + next.system - cpu.user - cpu.system) / (now - cpuTime) / 10) / 10;
  cpu = next;
  cpuTime = now;
}, 5000);
sample.unref();

function originCountry(req) {
  // Public Render traffic comes through Cloudflare. Use the edge-injected
  // client address, never the user-controlled first hop in X-Forwarded-For.
  const ip = process.env.RENDER === 'true' && req.headers['cf-ray']
    ? req.headers['cf-connecting-ip'] : req.socket.remoteAddress;
  if (typeof ip !== 'string') return null;
  try {
    const code = geoip.lookup(ip)?.country;
    return typeof code === 'string' && /^[A-Z]{2}$/.test(code) && code !== 'ZZ' ? code : null;
  } catch {
    return null;
  }
}

function discardExpired(now) {
  for (const time of buckets.keys()) if (time + FIVE_MINUTES <= now - DAY) buckets.delete(time);
  for (const [model, entry] of observations) if (entry.at < now - DAY) observations.delete(model);
}

export function trackRequest(model, req) {
  const now = Date.now();
  discardExpired(now);
  const key = Math.floor(now / FIVE_MINUTES) * FIVE_MINUTES;
  if (!buckets.has(key)) buckets.set(key, { requests: 0, success: 0, failures: 0, models: new Map(), countries: new Map(), unknown: 0 });
  const bucket = buckets.get(key);
  bucket.requests++;
  if (bucket.models.has(model) || bucket.models.size < maxModels) {
    bucket.models.set(model, (bucket.models.get(model) ?? 0) + 1);
  }
  if (req) {
    const country = originCountry(req);
    if (country) bucket.countries.set(country, (bucket.countries.get(country) ?? 0) + 1);
    else bucket.unknown++;
  }
  return outcome => {
    if (outcome === 'cancelled') return;
    const success = outcome === 'ok';
    if (success) bucket.success++;
    else bucket.failures++;
    if (!observations.has(model) && observations.size >= maxModels) observations.delete(observations.keys().next().value);
    observations.set(model, { at: Date.now(), success, latency_ms: Date.now() - now });
  };
}

// Observe the upstream SSE events while forwarding identical bytes to clients.
export function observeStream() {
  const decoder = new TextDecoder();
  let line = '';
  let complete = false;
  let failed = false;
  function event(line) {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') complete = true;
    else {
      try {
        const value = JSON.parse(data);
        if (value.error) failed = true;
        if (Array.isArray(value.choices) && value.choices.some(choice => choice?.finish_reason != null)) complete = true;
      } catch { /* May be a provider extension. */ }
    }
  }
  const stream = new Transform({
    transform(chunk, encoding, next) {
      const lines = (line + decoder.decode(chunk, { stream: true })).split('\n');
      line = lines.pop().slice(-262144);
      lines.forEach(event);
      next(null, chunk);
    },
    flush(next) {
      event(line + decoder.decode());
      next();
    },
  });
  return { stream, outcome: () => complete && !failed ? 'ok' : 'error' };
}

export function dashboardSnapshot(models, verified, degraded, offline) {
  const now = Date.now();
  discardExpired(now);
  const requests = new Map();
  const countries = new Map();
  const traffic = { requests: 0, success: 0, completed: 0, unknown: 0, countries: [] };
  const interval = 3_600_000;
  const first = now - DAY;
  traffic.timeline = Array(24).fill(0);
  for (const [key, bucket] of buckets) {
    const index = Math.max(0, Math.min(23, Math.floor((key - first) / interval)));
    traffic.timeline[index] += bucket.requests;
    traffic.requests += bucket.requests;
    traffic.success += bucket.success;
    traffic.completed += bucket.success + bucket.failures;
    traffic.unknown += bucket.unknown;
    for (const [model, count] of bucket.models) requests.set(model, (requests.get(model) ?? 0) + count);
    for (const [code, count] of bucket.countries) countries.set(code, (countries.get(code) ?? 0) + count);
  }
  traffic.countries = [...countries].sort((a,b) => b[1] - a[1]).map(([code,count]) => ({ code, count }));
  const rows = models.map(model => {
    const last = observations.get(model.id);
    return {
      id: model.id, provider: model.owned_by, requests: requests.get(model.id) ?? 0,
      state: offline.has(model.id) ? 'offline' : last ? (last.success ? 'ok' : 'degraded') : verified.has(model.id) ? 'verified' : 'no_data',
      latency_ms: last?.latency_ms ?? null,
    };
  });
  return {
    status: degraded || !rows.length ? 'degraded' : 'ok',
    uptime_seconds: process.uptime(), started_at: started, updated_at: now,
    resources: {
      rss: process.memoryUsage.rss(), memory_limit: process.constrainedMemory() || null,
      cpu_percent: cpuPercent,
    },
    traffic, models: rows,
    top: [...requests].sort((a,b) => b[1] - a[1]).slice(0, 7).map(([id, requests]) => ({ id, requests })),
  };
}
