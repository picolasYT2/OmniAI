import { revealSections } from './visual.mjs';

const byId = id => document.getElementById(id);
const n = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Buenos_Aires' });
const regions = new Intl.DisplayNames('es-AR', { type: 'region', fallback: 'none' });
const SVG = 'http://www.w3.org/2000/svg';
const pageSize = 10;
const statuses = {
  ok: ['Operativo', 'ok'], degraded: ['Degradado', 'warn'], offline: ['Sin conexión', 'bad'],
  no_data: ['Sin pruebas', ''], verified: ['Verificado', 'ok'],
};
const bench = {
  agentic: {
    note: 'Terminal-Bench 4.1 · porcentaje de tareas resueltas. Cada resultado corresponde a un modelo y un agente.',
    credit: 'Ver Terminal-Bench 4.1 ↗', href: 'https://www.tbench.ai/?version=4.1', unit: '%', max: 100,
    points: [['Copilot Fusion Max · GitHub Copilot', 71.2], ['GPT-6.3 Astra Max · Codex', 68.2], ['Claude Opus 5.5 Max · Claude Code', 65.8], ['Claude Fable 5.2 Max · Claude Code', 65.8], ['Gemini 4 Carbon High · Antigravity CLI', 64.5]],
  },
  coding: {
    note: 'Code Arena WebDev · rating de la evaluación de desarrollo web. Los valores pueden cambiar con nuevos votos.',
    credit: 'Ver Code Arena WebDev ↗', href: 'https://arena.ai/leaderboard/code/webdev', unit: ' pts', max: 2000,
    points: [['GPT-6.3 Astra Max', 1942], ['Claude Opus 5.5 Max', 1819], ['GPT-6.2 Astra Max', 1777], ['Claude Sonnet 5.5 xHigh', 1771], ['Gemini 4 Neon xHigh', 1759]],
  },
};

let snapshot, geography, mapKey, page = 0, fetching = false, refreshedAt = 0;
const label = id => ({
  gpt6: 'GPT-6', 'gemini/gemini-auto': 'Gemini', 'rerouter/rerouter-auto': 'Selección automática',
  'google/gemma-4-31b-it': 'Gemma 4 31B', 'deepseek/deepseek-v4.1-flash-latest': 'DeepSeek V4.1 Flash',
})[id] ?? id.replace(/^(?:(?:freeai|free)\/)+/i, '').replace(/(?::free|-free)$/i, '');
const country = code => regions.of(code) ?? code;
const time = seconds => {
  const mins = Math.floor(seconds / 60);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor(mins / 60) % 24;
  return days ? days + ' d ' + hours + ' h' : hours ? hours + ' h ' + (mins % 60) + ' min' : mins ? mins + ' min' : Math.floor(seconds) + ' s';
};
function elt(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}
function vector(tag, attributes) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}
function badge(state) {
  const [name, tone] = statuses[state] ?? statuses.no_data;
  return elt('span', name, ('badge ' + tone).trim());
}
function bars(container, rows, max, suffix = '') {
  if (container.childNodes.length && container.dataset.signature === JSON.stringify(rows)) return;
  container.dataset.signature = JSON.stringify(rows);
  container.replaceChildren(...rows.map(([name, value]) => {
    const li = elt('li');
    const details = elt('div', undefined, 'rank-name');
    const meter = elt('progress', undefined, 'rank-bar');
    meter.max = max;
    meter.value = value;
    meter.setAttribute('aria-label', name);
    details.append(elt('strong', name), elt('span', n.format(value) + suffix));
    li.append(details, meter);
    return li;
  }));
  if (!rows.length) container.append(elt('li', 'Todavía no se registraron peticiones.', 'empty'));
}
function renderBenchmark(type) {
  const data = bench[type];
  for (const id of ['agentic', 'coding']) byId(id).setAttribute('aria-pressed', String(type === id));
  byId('benchmark-notes').textContent = data.note;
  bars(byId('bench-rows'), data.points, data.max, data.unit);
  Object.assign(byId('benchmark-link'), { textContent: data.credit, href: data.href });
}
function renderMap(countries, unknown) {
  const signature = JSON.stringify([countries, unknown]);
  if (!geography || mapKey === signature) return;
  mapKey = signature;
  const routes = byId('routes');
  const [endX, endY] = geography.hub;
  routes.replaceChildren();
  byId('countries').replaceChildren();
  let drawn = 0;
  for (const { code, count } of countries.slice(0, 8)) {
    const li = elt('li', country(code) + ' · ' + n.format(count));
    byId('countries').append(li);
    const origin = geography.countries[code];
    if (!origin) continue;
    const [x, y] = origin;
    const rise = Math.min(Math.abs(endX - x) * .22 + 18, 92, (y + endY) / 2 - 12);
    const path = 'M'+x+','+y+' Q'+((x+endX)/2)+','+((y+endY)/2-rise)+' '+endX+','+endY;
    const arrow = vector('path', { d: path, class: 'route' });
    const title = vector('title', {});
    title.textContent = country(code) + ' · ' + n.format(count) + ' peticiones';
    arrow.append(title);
    routes.append(arrow, vector('path', { d: path, class: 'trace', 'aria-hidden': true }), vector('circle', { cx: x, cy: y, r: 3.5, class: 'map-dot' }));
    drawn++;
  }
  byId('map-note').textContent = drawn ? 'Se muestran hasta ocho países.' + (unknown ? ' Origen sin identificar · ' + n.format(unknown) + '.' : '') :
    unknown ? n.format(unknown) + ' peticiones con origen sin identificar.' : 'Las flechas aparecen al registrar peticiones con un país identificable.';
}
function renderModels() {
  if (!snapshot) return;
  const filter = byId('search').value.trim().toLowerCase();
  const models = snapshot.models.filter(m => (m.id + ' ' + label(m.id) + ' ' + m.provider).toLowerCase().includes(filter));
  const pages = Math.max(1, Math.ceil(models.length / pageSize));
  page = Math.min(page, pages - 1);
  const body = byId('model-rows');
  body.replaceChildren();
  for (const m of models.slice(page * pageSize, (page+1) * pageSize)) {
    const tr = elt('tr');
    const details = elt('td');
    details.append(elt('strong', label(m.id)));
    const status = elt('td');
    status.append(badge(m.state));
    const action = elt('td');
    const link = elt('a', 'Probar ↗');
    link.href = '/playground?model=' + encodeURIComponent(m.id);
    link.setAttribute('aria-label', 'Probar ' + label(m.id));
    action.append(link);
    tr.append(details, elt('td', m.provider), status, elt('td', m.latency_ms == null ? '—' : n.format(m.latency_ms) + ' ms'), elt('td', n.format(m.requests)), action);
    body.append(tr);
  }
  if (!models.length) {
    const row = elt('tr');
    const cell = elt('td', filter ? 'No hay coincidencias.' : 'No hay modelos cargados.', 'empty');
    cell.colSpan = 6;
    row.append(cell);
    body.append(row);
  }
  byId('prev').disabled = page === 0;
  byId('next').disabled = page + 1 >= pages;
  byId('catalog-page').textContent = models.length ? (page*pageSize+1) + '–' + Math.min((page+1)*pageSize, models.length) + ' de ' + models.length : '';
}
function renderTraffic(traffic) {
  const timeline = traffic.timeline ?? [];
  const max = Math.max(1, ...timeline);
  const points = timeline.map((count, index) =>
    [(index * 600 / Math.max(1, timeline.length - 1)).toFixed(1), (94 - count * 71 / max).toFixed(1)].join(','));
  const line = points.length ? 'M' + points.join(' L') : '';
  byId('traffic-line').setAttribute('d', line);
  byId('traffic-fill').setAttribute('d', line ? line + ' L600,110 L0,110 Z' : '');
  byId('traffic-note').textContent = traffic.requests ? n.format(traffic.requests) + ' peticiones registradas.' : 'Todavía no hay peticiones registradas.';
  const rate = traffic.completed ? 100 * traffic.success / traffic.completed : 0;
  byId('success-arc').style.strokeDashoffset = String(100 - rate);
  byId('success-value').textContent = traffic.completed ? n.format(rate) + '%' : '—';
  byId('gauge-note').textContent = traffic.completed
    ? n.format(traffic.success) + ' de ' + n.format(traffic.completed) + ' finalizadas'
    : 'Sin peticiones finalizadas.';
}

const stateNames = { ok: 'Operativo', degraded: 'Degradado', offline: 'Sin éxito', no_data: 'Sin datos' };
const phaseClock = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Buenos_Aires' });
let currentSegment = null;
let segments = [];

function selectInterval(index, focus = false) {
  currentSegment = Math.max(0, Math.min(segments.length - 1, index));
  const bar = byId('availability-bars');
  const item = segments[currentSegment];
  if (!item) return;
  for (const [i, button] of Array.from(bar.children).entries()) {
    button.tabIndex = i === currentSegment ? 0 : -1;
    button.setAttribute('aria-pressed', String(i === currentSegment));
  }
  const interval = phaseClock.format(item.from) + '–' + phaseClock.format(item.until);
  byId('availability-detail').textContent = item.state === 'no_data' ? interval + ' · Sin peticiones finalizadas' :
    interval + ' · ' + n.format(item.success) + ' exitosas de ' + n.format(item.success + item.failed);
  if (focus) bar.children[currentSegment].focus();
}

function renderMonitor(data) {
  const monitor = data.monitoring;
  if (!monitor) return;
  const { recent, first_token_ms, first_token_samples } = monitor;
  const traffic = data.traffic;
  const percentage = (success, completed) => completed ? n.format(success / completed * 100) + '%' : '—';
  const normal = data.status === 'ok';
  byId('system-summary').dataset.state = normal ? 'ok' : 'degraded';
  byId('system-symbol').textContent = normal ? '✓' : '!';
  byId('system-title').textContent = normal ? 'Sistema operativo' : 'Servicio parcialmente degradado';
  const description = normal ? 'La API está respondiendo.' : 'La API responde, con incidencias en algunas rutas.';
  byId('system-description').textContent = description + ' ' + n.format(recent.requests) + ' peticiones en los últimos 15 min' +
    (recent.completed ? ' · ' + percentage(recent.success, recent.completed) + ' exitosas de las finalizadas.' : '.');
  byId('system-updated').dateTime = new Date(data.updated_at).toISOString();
  byId('system-updated').textContent = dates.format(data.updated_at) + ' · AR';
  byId('observed-rate').textContent = monitor.availability_percent == null ? '—' : n.format(monitor.availability_percent) + '%';
  byId('observed-count').textContent = monitor.availability.filter(segment => segment.state !== 'no_data').length + ' de 48 intervalos con datos';
  byId('first-token').textContent = first_token_ms == null ? '—' : n.format(first_token_ms) + ' ms';
  byId('first-token-note').textContent = first_token_samples ? 'Mediana · ' + n.format(first_token_samples) + ' muestras SSE' : 'Sin muestras SSE';
  byId('tracked-models').textContent = n.format(data.models.length);
  byId('monitor-requests').textContent = n.format(traffic.requests);
  byId('monitor-success').textContent = traffic.completed ? percentage(traffic.success, traffic.completed) + ' exitosas' : 'Sin peticiones finalizadas';
  segments = monitor.availability;
  const bar = byId('availability-bars');
  if (bar.children.length !== segments.length) {
    bar.replaceChildren(...segments.map((item, index) => {
      const button = elt('button');
      button.type = 'button';
      button.tabIndex = index === segments.length - 1 ? 0 : -1;
      button.addEventListener('click', () => selectInterval(index));
      button.addEventListener('focus', () => selectInterval(index));
      button.addEventListener('keydown', event => {
        const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: segments.length - 1 }[event.key];
        if (next == null) return;
        event.preventDefault();
        selectInterval(next, true);
      });
      return button;
    }));
  }
  for (const [index, item] of segments.entries()) {
    const button = bar.children[index];
    button.dataset.state = item.state;
    button.title = phaseClock.format(item.from) + '–' + phaseClock.format(item.until) + ' · ' + stateNames[item.state];
    button.setAttribute('aria-label', button.title);
  }
  if (currentSegment != null) selectInterval(currentSegment);
}

function render(data) {
  snapshot = data;
  renderTraffic(data.traffic);
  renderMonitor(data);
  refreshedAt = Date.now();
  byId('service-status').replaceChildren(badge(data.status));
  byId('service-note').textContent = data.status === 'degraded' ? 'La API responde; hay incidencias en rutas.' : 'La API está respondiendo.';
  byId('uptime').textContent = time(data.uptime_seconds);
  byId('started').textContent = 'Desde ' + dates.format(data.started_at) + ' · AR';
  byId('requests').textContent = n.format(data.traffic.requests);
  byId('success-rate').textContent = data.traffic.completed ? n.format(100 * data.traffic.success / data.traffic.completed) + '% exitosas de ' + n.format(data.traffic.completed) + ' finalizadas' : 'Sin peticiones finalizadas';
  byId('ram').textContent = n.format(data.resources.rss / 1048576) + ' MiB';
  byId('ram-limit').textContent = data.resources.memory_limit ? 'Límite contenedor · ' + n.format(data.resources.memory_limit / 1048576) + ' MiB' : 'Límite del contenedor sin informar';
  byId('cpu').textContent = data.resources.cpu_percent == null ? '—' : n.format(data.resources.cpu_percent) + '%';
  byId('catalog-summary').textContent = data.models.length + ' en el catálogo · estado según pruebas o peticiones recientes';
  const top = data.top.map(m => [label(m.id), m.requests]);
  bars(byId('top-models'), top, top[0]?.[1] || 1);
  renderModels();
  renderMap(data.traffic.countries, data.traffic.unknown);
  byId('freshness').textContent = 'Actualizado ' + dates.format(data.updated_at);
}
async function refresh() {
  if (fetching) return;
  fetching = true;
  byId('refresh').setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/v1/dashboard', { cache: 'no-store', signal: AbortSignal.timeout(18000) });
    if (!response.ok) throw new Error('status');
    render(await response.json());
  } catch {
    byId('freshness').textContent = snapshot ? 'Datos sin actualizar · ' + dates.format(snapshot.updated_at) : 'No se pudieron cargar los datos';
    byId('service-status').replaceChildren(badge('offline'));
    byId('service-note').textContent = 'El panel no pudo consultar la API.';
    byId('system-summary').dataset.state = 'no_data';
    byId('system-symbol').textContent = '·';
    byId('system-title').textContent = 'Estado sin actualizar';
    byId('system-description').textContent = 'El panel no pudo consultar la API.';

  } finally {
    byId('refresh').removeAttribute('aria-busy');
    fetching = false;
  }
}
const testLabels = { active: 'Activo', limited: 'Con límite', failed: 'Falló' };
const testReasons = { timeout: 'Tiempo agotado', invalid_reply: 'Respuesta inesperada',
  provider_rate_limit: 'Cuota de solicitudes', provider_error: 'Error del proveedor',
  free_model_unavailable: 'Ruta gratuita no disponible', provider_unavailable: 'Proveedor no disponible' };
let testTimer;
let previousTest;

function renderTest(run) {
  previousTest = run;
  const done = Boolean(run.finishedAt);
  const counts = { active: 0, limited: 0, failed: 0 };
  for (const result of run.results) counts[result.status]++;
  const checked = run.results.length;
  const percent = run.total ? Math.round(counts.active / run.total * 100) : 0;
  byId('model-test').hidden = false;
  byId('model-test').dataset.running = String(!done);
  byId('test-title').textContent = done ? 'Disponibilidad en esta prueba' : 'Probando el catálogo';
  byId('test-status').textContent = done
    ? counts.active + ' de ' + run.total + ' modelos respondieron · ' + dates.format(run.finishedAt)
    : checked + ' de ' + run.total + ' comprobados · enviando una pregunta corta a cada modelo';
  byId('test-percent').textContent = done ? percent + '%' : '…';
  byId('test-arc').setAttribute('stroke-dasharray', (done ? percent : checked / run.total * 100) + ' 100');
  byId('test-progress').max = run.total;
  byId('test-progress').value = checked;
  byId('test-progress').hidden = done;
  byId('test-counts').hidden = !done;
  byId('test-details').hidden = !done;
  byId('model-test-start').disabled = !done;
  if (!done) return;
  for (const [key, count] of Object.entries(counts)) byId('test-' + key).textContent = n.format(count);
  byId('test-models').replaceChildren(...[...run.results].sort((a, b) => a.id.localeCompare(b.id)).map(result => {
    const item = elt('li');
    const detail = [testLabels[result.status], testReasons[result.reason], n.format(result.ms) + ' ms'].filter(Boolean).join(' · ');
    item.append(elt('strong', label(result.id)), elt('span', detail));
    return item;
  }));
}

async function pollTest(start = false) {
  clearTimeout(testTimer);
  testTimer = undefined;
  if (start) {
    byId('model-test-start').disabled = true;
    byId('model-test').hidden = false;
    byId('model-test').dataset.running = 'true';
    byId('test-status').textContent = 'Consultando el estado de la prueba…';
  }
  try {
    const response = await fetch('/v1/dashboard/model-test', {
      cache: 'no-store', signal: AbortSignal.timeout(20_000),
      ...(start ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
    });
    if (!response.ok) throw new Error('test');
    const { run } = await response.json();
    if (run) renderTest(run);
    if (run && !run.finishedAt) testTimer = setTimeout(pollTest, 1250);
    if (start && run?.finishedAt) byId('test-status').textContent += ' · El panel comparte el resultado reciente durante 15 min.';
  } catch {
    if (start || previousTest) {
      byId('test-status').textContent = 'No se pudo consultar la prueba. Volvé a usar el botón.';
      byId('model-test').dataset.running = 'false';
    }
  } finally {
    if (!testTimer) byId('model-test-start').disabled = false;
  }
}
byId('model-test-start').addEventListener('click', () => void pollTest(true));
void pollTest();

byId('agentic').addEventListener('click', () => renderBenchmark('agentic'));
byId('coding').addEventListener('click', () => renderBenchmark('coding'));
byId('refresh').addEventListener('click', refresh);
byId('search').addEventListener('input', () => { page = 0; renderModels(); });
byId('prev').addEventListener('click', () => { page--; renderModels(); });
byId('next').addEventListener('click', () => { page++; renderModels(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
renderBenchmark('agentic');
for (const link of document.querySelectorAll('.instrument-nav a[href^="#"]')) {
  link.addEventListener('click', () => {
    document.querySelector('.instrument-nav [aria-current]')?.removeAttribute('aria-current');
    link.setAttribute('aria-current', 'location');
  });
}
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
setInterval(() => {
  if(snapshot) byId('uptime').textContent = time(snapshot.uptime_seconds + Math.max(0, Date.now() - refreshedAt) / 1000);
}, 1000);
fetch('/dashboard-map.json').then(response => {
  if (!response.ok) throw new Error('map');
  return response.json();
}).then(data => {
  geography = data;
  byId('map-grid').append(vector('path', { d: data.grid }));
  byId('land').setAttribute('d', data.land);
  const [cx, cy] = data.hub;
  byId('map-origin').append(vector('circle', { cx, cy, r: 9, class: 'hub-halo' }), vector('circle', { cx, cy, r: 4, class: 'map-dot' }));
  if (snapshot) renderMap(snapshot.traffic.countries, snapshot.traffic.unknown);
}).catch(() => { byId('map-note').textContent = 'El mapa no se pudo cargar.'; });

revealSections('.traffic, .catalog, .bottom');

const adminLocked = byId('admin-locked');
const adminForm = byId('admin-form');
const adminContent = byId('admin-content');

async function loadProviders() {
  const response = await fetch('/v1/providers', { cache: 'no-store', credentials: 'same-origin' });
  if (response.status === 401) return false;
  if (!response.ok) throw new Error('No se pudo consultar el estado.');
  const { providers } = await response.json();
  adminLocked.hidden = true;
  adminForm.hidden = true;
  adminContent.hidden = false;
  byId('admin-lock').hidden = false;
  const labels = {
    http_401: 'Clave inválida o revocada', http_402: 'Créditos agotados o modelo de pago',
    http_403: 'Acceso rechazado por el proveedor', http_429: 'Límite de solicitudes',
    http_503: 'Proveedor temporalmente saturado', consent_required: 'Consentimiento pendiente en el proveedor',
    quota_exhausted: 'Sin tokens asignados a esta clave', invalid_balance: 'Saldo no verificable',
    free_plan_not_confirmed: 'No se pudo confirmar el plan gratuito',
    no_eligible_free_models: 'Sin modelos gratuitos elegibles', unexpected_model: 'Respuesta de un modelo distinto',
    invalid_response: 'Respuesta de prueba no válida', invalid_stream: 'Streaming no válido',
    output_limit: 'La respuesta superó el límite de prueba', timeout: 'Tiempo de espera agotado',
    provider_error: 'Error de conexión', catalog_unavailable: 'Catálogo inaccesible',
    provider_timeout: 'Tiempo de espera agotado', empty: 'Sin modelos habilitados',
    disabled: 'Deshabilitado',
  };
  const explain = code => labels[code] || code;
  const active = providers.filter(p => p.model_count > 0);
  const offline = providers.filter(p => !p.model_count && !['disabled', 'checking'].includes(p.status));
  const checking = providers.filter(p => p.status === 'checking' && !p.model_count);
  const degraded = active.filter(p => p.credentials?.some(c => c.error || (!c.testing && !c.model_count) ||
    c.checks?.some(x => x.runtime_error)));
  byId('admin-status').textContent = active.length + ' activos · ' + degraded.length +
    ' activos con incidencias de respaldo · ' + offline.length + ' sin servicio' +
    (checking.length ? ' · ' + checking.length + ' comprobando' : '');
  byId('admin-providers').replaceChildren(...providers.map(p => {
    const row = elt('li');
    const description = p.credentials?.map(c => {
      const slot = c.slot === 'primary' ? 'Principal' : c.slot === 'backup' ? 'Respaldo' : 'Respaldo 2';
      const failures = new Map();
      for (const check of c.checks || []) {
        const code = check.runtime_error || (check.plain !== 'ok' ? check.plain : check.stream !== 'ok' ? check.stream : '');
        if (code && code !== 'not_tested') failures.set(code, (failures.get(code) || 0) + 1);
      }
      const detail = c.error ? explain(c.error) : c.testing ? 'Comprobando' :
        c.model_count ? c.model_count + ' modelos verificados' : c.catalog?.reason ? explain(c.catalog.reason) :
        failures.size ? '0 modelos verificados' : 'Sin modelos verificados';
      const reasons = [...failures].map(([code, n]) => explain(code) + ' (' + n + ')').join(', ');
      return slot + ' · ' + detail + (reasons && !c.error ? ' · ' + reasons : '');
    }).join(' / ') ?? explain(p.error || (p.model_count ? p.model_count + ' modelos' : p.status));
    const status = p.model_count ? 'Activo' : p.status === 'checking' ? 'Comprobando' :
      p.status === 'disabled' ? 'Deshabilitado' : 'No disponible';
    row.append(elt('strong', p.id + ' · ' + status), elt('span', description));
    return row;
  }));
  return true;
}
byId('admin-open').addEventListener('click', () => {
  adminLocked.hidden = true;
  adminForm.hidden = false;
  byId('admin-password').focus();
});
byId('admin-cancel').addEventListener('click', () => {
  adminForm.reset(); adminForm.hidden = true; adminLocked.hidden = false; byId('admin-error').textContent = '';
});
adminForm.addEventListener('submit', async event => {
  event.preventDefault();
  byId('admin-error').textContent = '';
  try {
    const response = await fetch('/v1/admin/login', { method:'POST', credentials:'same-origin',
      headers:{'content-type':'application/json'}, body:JSON.stringify({password:byId('admin-password').value}) });
    adminForm.reset();
    if (!response.ok) throw new Error(response.status === 429 ? 'Demasiados intentos. Probá más tarde.' : 'Contraseña incorrecta.');
    await loadProviders();
  } catch (error) { byId('admin-error').textContent = error.message || 'No se pudo ingresar.'; }
});
byId('admin-lock').addEventListener('click', async () => {
  await fetch('/v1/admin/logout', {method:'POST', credentials:'same-origin'}).catch(() => {});
  byId('admin-providers').replaceChildren();
  adminContent.hidden = true; byId('admin-lock').hidden = true; adminLocked.hidden = false;
});
void loadProviders().catch(() => {});
