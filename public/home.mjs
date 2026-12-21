import { revealSections } from './visual.mjs';

const byId = id => document.getElementById(id);
const numbers = new Intl.NumberFormat('es-AR');
const clock = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Buenos_Aires' });
const families = [
  [/gpt|openai/i,'openai'], [/claude|anthropic/i,'claude'], [/gemini|gemma/i,'gemini'],
  [/qwen/i,'qwen'], [/deepseek/i,'deepseek'], [/nemotron|nvidia/i,'nvidia'], [/glm|z-ai/i,'zai'],
  [/mistral/i,'mistral'], [/llama|meta/i,'meta'], [/cohere/i,'cohere'],
];
const names = new Map(Object.entries({
  gpt6: 'GPT-6', 'openai/gpt-6-luna': 'GPT-6 Luna', 'openai/gpt-6.2-astra': 'GPT-6.2 Astra',
  'anthropic/claude-haiku-5.5': 'Claude Haiku 5.5', 'gemini/gemini-auto': 'Gemini',
  'google/gemma-4-31b-it': 'Gemma 4 31B', 'qwen/qwen3': 'Qwen3',
  'nvidia/nemotron3-omni-30b': 'Nemotron 3 Nano Omni', 'z-ai/glm-5.3-flash': 'GLM 5.3 Flash',
  'rerouter/rerouter-auto': 'Selección automática',
}));
const preferred = ['openai/gpt-6.2-astra','anthropic/claude-haiku-5.5','gemini/gemini-auto','qwen/qwen3','z-ai/glm-5.3-flash','openai/gpt-6-luna','google/gemma-4-31b-it','nvidia/nemotron3-omni-30b','gpt6'];
const label = id => names.get(id) ?? id.replace(/^(?:(?:free|freeai)\/)+/i, '').replace(/(?::free|-free)$/i, '');
const playground = id => '/playground?model=' + encodeURIComponent(id);
let catalogSignature;
let fetching = false;
let refreshTimer;

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content !== undefined) element.textContent = content;
  if (className) element.className = className;
  return element;
}
function modelLink(id, card = false) {
  const link = node('a');
  link.href = playground(id);
  if (card) {
    link.className = 'model-card';
    const icon = families.find(([pattern]) => pattern.test(id))?.[1];
    if (icon) {
      const image = node('img');
      image.src = '/model-' + icon + '.svg';
      image.alt = '';
      image.width = 23;
      image.height = 23;
      link.append(image);
    }
  }
  const arrow = node('span', '→');
  arrow.setAttribute('aria-hidden', 'true');
  link.append(node(card ? 'strong' : 'span', label(id)), arrow);
  return link;
}
function updateCatalog(models) {
  const ids = new Set(models.map(model => model.id));
  const featured = [...new Set([...preferred.filter(id => ids.has(id)), ...ids])].slice(0, 8);
  const signature = JSON.stringify(featured);
  if (signature === catalogSignature) return;
  catalogSignature = signature;
  const preview = byId('console-models');
  const grid = byId('model-grid');
  preview.replaceChildren();
  grid.replaceChildren();
  if (!featured.length) {
    preview.append(node('li', 'Todavía no hay modelos publicados.', 'muted'));
    grid.append(node('p', 'Todavía no hay modelos publicados.', 'muted'));
    return;
  }
  featured.forEach((id, index) => {
    if (index < 5) {
      const row = node('li');
      row.append(modelLink(id));
      preview.append(row);
    }
    grid.append(modelLink(id, true));
  });
}
function updateActivity(top) {
  const activity = byId('activity');
  activity.replaceChildren();
  if (!top.length) {
    activity.append(node('li', 'Todavía no se registraron peticiones.', 'muted'));
    return;
  }
  const max = Math.max(...top.map(row => row.requests));
  for (const row of top.slice(0, 3)) {
    const item = node('li', undefined, 'activity-line');
    const name = node('span', label(row.id));
    const progress = node('progress');
    progress.max = max;
    progress.value = row.requests;
    progress.setAttribute('aria-label', 'Peticiones de ' + name.textContent);
    item.append(name, progress, node('span', numbers.format(row.requests)));
    activity.append(item);
  }
}
function formatUptime(seconds) {
  if (seconds < 60) return Math.floor(seconds) + ' s';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' h';
  return Math.floor(seconds / 86400) + ' d';
}
function serviceStatus(state, label) {
  const signal = byId('signal');
  signal.className = ('signal ' + state).trim();
  if (signal.lastElementChild.textContent !== label) signal.lastElementChild.textContent = label;
}
async function refresh() {
  if (fetching || document.hidden) return;
  fetching = true;
  try {
    const response = await fetch('/v1/dashboard', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('dashboard');
    const data = await response.json();
    const models = data.models.filter(model => model.state !== 'offline');
    byId('metric-models').textContent = numbers.format(models.length);
    byId('metric-requests').textContent = numbers.format(data.traffic.requests);
    byId('metric-uptime').textContent = formatUptime(data.uptime_seconds);
    byId('console-time').textContent = clock.format(data.updated_at) + ' · AR';
    serviceStatus(data.status, data.status === 'ok' ? 'Operativo' : 'Degradado');
    updateCatalog(models);
    updateActivity(data.top);
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, models.length ? 45000 : 8000);
  } catch {
    serviceStatus('', 'Sin datos recientes');
    if (!catalogSignature) {
      byId('model-grid').replaceChildren(node('p', 'El catálogo no se pudo cargar.', 'muted'));
      byId('console-models').replaceChildren(node('li', 'El catálogo no se pudo cargar.', 'muted'));
      byId('activity').replaceChildren(node('li', 'Sin datos de actividad.', 'muted'));
    }
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 45000);
  } finally {
    fetching = false;
  }
}

const buttons = [...document.querySelectorAll('[data-view]')];
for (const button of buttons) {
  button.addEventListener('click', () => {
    for (const candidate of buttons) {
      const selected = candidate === button;
      candidate.setAttribute('aria-pressed', String(selected));
      document.querySelector('[data-panel="' + candidate.dataset.view + '"]').hidden = !selected;
    }
  });
}
for (const button of document.querySelectorAll('[data-copy]')) {
  if (!navigator.clipboard?.writeText) continue;
  button.hidden = false;
  let restore;
  button.addEventListener('click', async () => {
    const id = button.dataset.copy;
    const status = byId(id + '-status');
    try {
      await navigator.clipboard.writeText(byId(id).textContent);
      button.textContent = 'Copiado';
      status.textContent = 'Copiado al portapapeles.';
    } catch {
      button.textContent = 'Reintentar';
      status.textContent = 'No se pudo copiar.';
    }
    clearTimeout(restore);
    restore = setTimeout(() => { button.textContent = 'Copiar'; }, 1800);
  });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
void refresh();

revealSections('main > .section, .closing');
