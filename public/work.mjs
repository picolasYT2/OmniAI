import { parseAnswer, renderMarkdown } from './chat-format.mjs';

const byId = id => document.getElementById(id);
const ui = Object.fromEntries([
  'mode-chat','mode-work','work-view','viewport','chat-composer-zone','work-task','work-title','work-status',
  'work-prompt','work-events','work-answer','work-files','work-artifacts','work-zip','work-new','work-spaces',
  'work-form','work-input','work-input-label','work-uploads','work-submit','work-error','work-selected','model',
].map(id => [id, byId(id)]));
const ownerKey = 'vertice-work-access-v1';
const recentKey = 'vertice-work-recent-v1';
const modeKey = 'vertice-mode-v1';
const states = {
  queued: 'En cola', running: 'En curso', completed: 'Terminada',
  failed: 'Con error', timed_out: 'Tiempo agotado', interrupted: 'Interrumpida',
};
const pending = state => state === 'queued' || state === 'running';
const get = key => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key, value) => {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
};
let token;
let selected = get(recentKey);
let active;
let pollTimer;
let busy = false;
let lastSpaceList = [];
let loadNumber = 0;

function make(tag, text, css) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (css) node.className = css;
  return node;
}

function credentials() {
  if (token) return token;
  token = get(ownerKey);
  if (!/^[a-f0-9]{64}$/i.test(token ?? '')) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
    save(ownerKey, token);
  }
  return token;
}

async function request(path = '', options = {}, binary = false) {
  const headers = { ...options.headers, Authorization: 'Bearer ' + credentials() };
  if (options.body) headers['Content-Type'] = 'application/json';
  const res = await fetch('/v1/work' + path, { ...options, headers, signal: AbortSignal.timeout(30_000) });
  if (res.ok) return binary ? res.blob() : res.json();
  const data = await res.json().catch(() => null);
  const error = new Error(data?.error?.message ?? 'Work respondió HTTP ' + res.status + '.');
  error.status = res.status;
  throw error;
}

function errorText(message = '') {
  ui['work-error'].hidden = !message;
  ui['work-error'].textContent = message;
}

function consentToContinue() {
  const waiting = pending(active?.state);
  ui['work-input'].disabled = waiting || busy;
  ui['work-uploads'].disabled = waiting || busy;
  ui['work-submit'].disabled = waiting || busy;
  ui['work-input-label'].textContent = active ? 'Continuar en este espacio' : '¿Qué necesitás que haga?';
  ui['work-submit'].textContent = waiting ? 'Tarea en curso' : active ? 'Continuar tarea ↗' : 'Iniciar tarea ↗';
}

function renderSpaces() {
  const space = ui['work-spaces'];
  if (!lastSpaceList.length) {
    space.replaceChildren(make('p', 'Todavía no hay espacios.', 'work-subtle'));
    return;
  }
  space.replaceChildren(...lastSpaceList.map(item => {
    const button = make('button', item.title);
    button.type = 'button';
    button.title = item.title;
    if (item.id === selected) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => choose(item.id));
    return button;
  }));
}

async function download(path) {
  if (!active) return;
  const id = active.id;
  try {
    const blob = await request('/' + id + (path ? '/file?path=' + encodeURIComponent(path) : '/archive'), {}, true);
    const object = URL.createObjectURL(blob);
    const link = make('a');
    link.href = object;
    link.download = path?.split('/').at(-1) ?? 'vertice-work.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(object), 1500);
  } catch (error) {
    errorText(error.message);
  }
}

function renderTask() {
  ui['work-task'].hidden = !active;
  consentToContinue();
  if (!active) return;
  ui['work-title'].textContent = active.title;
  ui['work-status'].textContent = states[active.state] ?? active.state;
  ui['work-prompt'].textContent = active.prompt;
  ui['work-events'].replaceChildren(...active.events.map(text => make('li', text)));
  ui['work-answer'].hidden = !active.answer;
  ui['work-answer'].innerHTML = active.answer ? renderMarkdown(parseAnswer(active.answer, false).text) : '';
  ui['work-artifacts'].hidden = !active.files.length;
  ui['work-files'].replaceChildren(...active.files.map(file => {
    const row = make('li');
    const button = make('button', '↓ ' + file.path);
    button.type = 'button';
    button.addEventListener('click', () => download(file.path));
    row.append(button);
    return row;
  }));
}

function schedule() {
  clearTimeout(pollTimer);
  if (ui['work-view'].hidden || document.hidden) return;
  if (pending(active?.state) || lastSpaceList.some(item => pending(item.state))) {
    pollTimer = setTimeout(() => void refresh(), 3000);
  }
}

async function refresh() {
  const tokenNumber = ++loadNumber;
  const id = selected;
  try {
    const { data } = await request();
    let item;
    if (id && data.some(space => space.id === id)) item = await request('/' + id);
    if (tokenNumber !== loadNumber) return;
    lastSpaceList = data;
    if (selected && !item) {
      if (active?.id === id) errorText('El espacio ya no está disponible en el servidor.');
      selected = null;
      save(recentKey, '');
    }
    active = item;
    renderSpaces();
    renderTask();
  } catch (error) {
    if (tokenNumber === loadNumber) errorText(error.message);
  } finally {
    if (tokenNumber === loadNumber) schedule();
  }
}

function choose(id) {
  if (busy) return;
  selected = id;
  active = undefined;
  save(recentKey, id);
  errorText();
  renderSpaces();
  renderTask();
  void refresh();
}

function changeMode(mode) {
  const work = mode === 'work';
  ui['mode-chat'].setAttribute('aria-pressed', String(!work));
  ui['mode-work'].setAttribute('aria-pressed', String(work));
  ui.viewport.hidden = work;
  ui['chat-composer-zone'].hidden = work;
  ui['work-view'].hidden = !work;
  save(modeKey, mode);
  if (work) void refresh();
  else schedule();
}

ui['mode-chat'].addEventListener('click', () => changeMode('chat'));
ui['mode-work'].addEventListener('click', () => changeMode('work'));
ui['work-new'].addEventListener('click', () => {
  if (busy) return;
  choose(null);
  ui['work-input'].value = '';
  ui['work-input'].focus();
});
ui['work-zip'].addEventListener('click', () => download());
ui['work-uploads'].addEventListener('change', () => {
  const files = [...ui['work-uploads'].files];
  ui['work-selected'].textContent = files.map(file => file.name).join(', ');
  ui['work-selected'].hidden = !files.length;
});
ui['work-form'].addEventListener('submit', async event => {
  event.preventDefault();
  const prompt = ui['work-input'].value.trim();
  const model = ui.model.value;
  if (!prompt || !model || busy || pending(active?.state)) {
    if (!model) errorText('Elegí un modelo disponible en el selector.');
    else if (!prompt) ui['work-input'].focus();
    return;
  }
  busy = true;
  consentToContinue();
  errorText();
  try {
    const files = [];
    const uploads = [...ui['work-uploads'].files];
    if (uploads.length > 24) throw new Error('Adjuntá hasta 24 archivos de texto.');
    for (const file of uploads) {
      if (file.size > 80_000) throw new Error(file.name + ' supera 80 KB.');
      const bytes = await file.arrayBuffer();
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (text.includes('\0')) throw new Error();
        files.push({ path: file.name, text });
      } catch {
        throw new Error(file.name + ' debe ser un archivo de texto UTF-8.');
      }
    }
    ++loadNumber;
    active = await request(selected ? '/' + selected : '', {
      method: 'POST', body: JSON.stringify({ prompt, model, files }),
    });
    selected = active.id;
    save(recentKey, selected);
    ui['work-input'].value = '';
    ui['work-uploads'].value = '';
    ui['work-selected'].hidden = true;
    renderTask();
    await refresh();
  } catch (error) {
    errorText(error.message);
  } finally {
    busy = false;
    consentToContinue();
    schedule();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !ui['work-view'].hidden) void refresh();
  else schedule();
});

const query = new URLSearchParams(location.search);
changeMode(query.get('mode') === 'work' || (!query.has('model') && get(modeKey) === 'work') ? 'work' : 'chat');
