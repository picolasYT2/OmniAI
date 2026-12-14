import { historyRow, inWork, messageRow, refreshChatView, resizeInput, setDrawer, updateControls } from './playground.mjs';

const byId = id => document.getElementById(id);
const ui = Object.fromEntries([
  'mode-chat', 'mode-work', 'work-view', 'viewport', 'work-welcome', 'work-messages', 'work-spaces',
  'composer', 'input', 'send', 'stop', 'work-uploads', 'work-attach', 'work-error', 'work-selected',
  'model', 'history', 'history-title', 'search', 'new-chat', 'new-label', 'chat-title',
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
let rendered;
let loadFailed = false;
let workDraft = '';
let chatDraft = '';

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
  ui['work-error'].hidden = !message || !inWork();
  ui['work-error'].textContent = message;
}

function updateWorkControls() {
  if (!inWork()) return;
  const waiting = pending(active?.state) || Boolean(selected && !active && !loadFailed);
  ui['work-uploads'].disabled = waiting || busy;
  ui.send.hidden = false;
  ui.stop.hidden = true;
  ui.send.disabled = waiting || busy || !ui.model.value || !ui.input.value.trim();
  ui.input.placeholder = waiting ? 'Podés preparar tu próximo mensaje…' : 'Escribí tu mensaje…';
}

function renderSpaces() {
  const search = ui.search.value.trim().toLocaleLowerCase('es');
  const visible = lastSpaceList.filter(item => item.title.toLocaleLowerCase('es').includes(search));
  const space = ui['work-spaces'];
  if (!visible.length) {
    space.replaceChildren(make('p', search ? 'No hay coincidencias.' : 'Todavía no hay espacios.', 'history-empty'));
    return;
  }
  space.replaceChildren(...visible.map(item => {
    const button = make('button');
    button.append(make('span', '◌', 'history-icon'), make('span', item.title));
    button.type = 'button';
    button.title = item.title;
    if (item.id === selected) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => choose(item.id));
    return historyRow(button, 'Borrar espacio', item.title, () => deleteSpace(item), pending(item.state));
  }));
}

async function deleteSpace(item) {
  if (busy || pending(item.state) || !window.confirm('¿Borrar “' + item.title + '” y sus archivos?')) return;
  busy = true;
  updateWorkControls();
  errorText();
  try {
    await request('/' + item.id, { method: 'DELETE' });
    if (selected === item.id) {
      selected = null;
      active = undefined;
      save(recentKey, '');
    }
    ++loadNumber;
    lastSpaceList = lastSpaceList.filter(space => space.id !== item.id);
    renderSpaces();
    renderTask();
    if (inWork()) ui['new-chat'].focus();
  } catch (error) {
    errorText(error.message);
  } finally {
    busy = false;
    updateWorkControls();
    schedule();
  }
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
  updateWorkControls();
  ui['work-welcome'].hidden = Boolean(active);
  ui['work-messages'].hidden = !active;
  if (inWork()) ui['chat-title'].textContent = active?.title ?? 'Nuevo espacio';
  const snapshot = JSON.stringify(active);
  if (rendered === snapshot) return;
  rendered = snapshot;
  const viewport = ui['work-view'];
  const follow = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 110;
  const rows = [];
  if (active) {
    const turns = [...(active.history ?? []), active];
    for (const turn of turns) {
      const current = turn === active;
      rows.push(messageRow({ role: 'user', content: turn.prompt }, false));
      const waiting = pending(turn.state);
      const answer = messageRow({
        role: 'assistant', content: turn.answer || (waiting ? '' : states[turn.state] ?? 'Sin respuesta'), model: turn.model,
      }, waiting);
      if (current || turn.state !== 'completed') {
        const activity = make('details', undefined, 'work-activity');
        activity.append(make('summary', states[turn.state] ?? 'Actividad'));
        const events = make('ol');
        events.append(...turn.events.map(event => make('li', event)));
        activity.append(events);
        answer.append(activity);
      }
      if (current && active.files.length) {
        const files = make('div', undefined, 'work-downloads');
        const zip = make('button', 'Descargar ZIP');
        zip.type = 'button';
        zip.addEventListener('click', () => download());
        files.append(...active.files.map(file => {
          const button = make('button', '↓ ' + file.path);
          button.type = 'button';
          button.addEventListener('click', () => download(file.path));
          return button;
        }), zip);
        answer.append(files);
      }
      rows.push(answer);
    }
  }
  ui['work-messages'].replaceChildren(...rows);
  if (follow) viewport.scrollTop = viewport.scrollHeight;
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
    loadFailed = false;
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
    if (tokenNumber === loadNumber) {
      loadFailed = true;
      errorText(error.message);
      updateWorkControls();
    }
  } finally {
    if (tokenNumber === loadNumber) schedule();
  }
}

function choose(id) {
  if (busy) return;
  selected = id;
  active = undefined;
  loadFailed = false;
  setDrawer(false);
  save(recentKey, id);
  errorText();
  renderSpaces();
  renderTask();
  void refresh();
}

function changeMode(mode) {
  const work = mode === 'work';
  if (work !== inWork()) {
    if (work) chatDraft = ui.input.value;
    else workDraft = ui.input.value;
    ui.input.value = work ? workDraft : chatDraft;
  }
  document.body.dataset.mode = mode;
  ui.input.maxLength = work ? 12000 : 24000;
  ui['mode-chat'].setAttribute('aria-pressed', String(!work));
  ui['mode-work'].setAttribute('aria-pressed', String(work));
  ui.viewport.hidden = work;
  ui.history.hidden = work;
  ui['work-spaces'].hidden = !work;
  ui['history-title'].textContent = work ? 'Espacios' : 'Conversaciones';
  ui['new-label'].textContent = work ? 'Nuevo espacio' : 'Nuevo chat';
  ui.search.placeholder = work ? 'Buscar espacios' : 'Buscar chats';
  ui.search.setAttribute('aria-label', ui.search.placeholder);
  ui['work-view'].hidden = !work;
  ui['work-attach'].hidden = !work;
  ui['work-selected'].hidden = !work || !ui['work-uploads'].files.length;
  ui['work-error'].hidden = !work || !ui['work-error'].textContent;
  document.querySelector('.suggestions').hidden = work || document.getElementById('welcome').hidden;
  save(modeKey, mode);
  if (work) {
    renderTask();
    renderSpaces();
    void refresh();
  } else {
    ui.input.placeholder = 'Escribí tu mensaje…';
    ui['chat-title'].textContent = chatTitle;
    refreshChatView();
    schedule();
  }
  resizeInput();
  updateControls();
}

let chatTitle = ui['chat-title'].textContent;
ui['mode-chat'].addEventListener('click', () => changeMode('chat'));
ui['mode-work'].addEventListener('click', () => {
  if (!inWork()) chatTitle = ui['chat-title'].textContent;
  changeMode('work');
});
ui['new-chat'].addEventListener('click', () => {
  if (!inWork() || busy) return;
  choose(null);
  ui.input.value = '';
  resizeInput();
  updateWorkControls();
  ui.input.focus();
});
ui.search.addEventListener('input', () => { if (inWork()) renderSpaces(); });
document.addEventListener('vertice:work-controls', updateWorkControls);
ui['work-uploads'].addEventListener('change', () => {
  const files = [...ui['work-uploads'].files];
  ui['work-selected'].textContent = files.map(file => file.name).join(', ');
  ui['work-selected'].hidden = !files.length;
});
ui.composer.addEventListener('submit', async event => {
  if (!inWork()) return;
  event.preventDefault();
  const prompt = ui.input.value.trim();
  const model = ui.model.value;
  if (!prompt || !model || busy || pending(active?.state) || (selected && !active && !loadFailed)) {
    if (!model) errorText('Elegí un modelo disponible en el selector.');
    else if (!prompt) ui.input.focus();
    return;
  }
  busy = true;
  updateWorkControls();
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
    if (inWork() && ui.input.value.trim() === prompt) {
      ui.input.value = '';
      resizeInput();
    } else if (!inWork() && workDraft.trim() === prompt) {
      workDraft = '';
    }
    ui['work-uploads'].value = '';
    ui['work-selected'].hidden = true;
    renderTask();
    ui['work-view'].scrollTop = ui['work-view'].scrollHeight;
    await refresh();
  } catch (error) {
    errorText(error.message);
  } finally {
    busy = false;
    updateWorkControls();
    schedule();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !ui['work-view'].hidden) void refresh();
  else schedule();
});

const query = new URLSearchParams(location.search);
changeMode(query.get('mode') === 'work' || (!query.has('model') && get(modeKey) === 'work') ? 'work' : 'chat');
