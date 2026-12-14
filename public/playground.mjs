import { parseAnswer, renderMarkdown } from './chat-format.mjs';

const byId = id => document.getElementById(id);
const ui = Object.fromEntries([
  'sidebar', 'scrim', 'menu', 'new-chat', 'search', 'history', 'chat-title', 'model',
  'viewport', 'welcome', 'messages', 'feedback', 'notice', 'retry', 'composer',
  'input', 'send', 'stop', 'catalog-status', 'announcement', 'refresh-models',
  'image-button', 'image-file', 'image-preview', 'image-thumbnail', 'image-remove',
  'model-picker', 'model-trigger', 'model-logo', 'model-label', 'model-menu',
].map(id => [id, byId(id)]));

const storageKey = 'vertice-playground-chats-v1';
const names = new Map([
  ['gpt6', 'GPT‑6'],
  ['gemini/gemini-auto', 'Gemini'],
  ['qwen/qwen3', 'Qwen3'],
  ['notrack/notrack-uncensored', 'NoTrack'],
]);
const modelName = id => names.get(id) ?? id;
const mobile = matchMedia('(max-width: 720px)');
const chats = loadChats();
const linkedModel = new URLSearchParams(location.search).get('model');
let requestedModel = linkedModel && names.has(linkedModel) ? linkedModel : '';
let active = requestedModel ? newConversation(requestedModel) : chats.at(0) ?? newConversation();
let models = [];
let job;
let loadingCatalog = false;
let retryAction;
let streamingRow;
let attachment;
let imageLoading = false;
let imageSelection = 0;
export const inWork = () => document.body.dataset.mode === 'work';
const supportsImage = () => !inWork() && ui.model.value.startsWith('gemini/');
const validImage = value => typeof value === 'string' && value.startsWith('data:image/jpeg;base64,');


function loadChats() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(stored) ? stored.filter(chat =>
      typeof chat?.id === 'string' && typeof chat.title === 'string' &&
      Array.isArray(chat.messages) && chat.messages.every(message =>
        ['user', 'assistant'].includes(message?.role) && typeof message.content === 'string',
      ),
    ) : [];
  } catch {
    return [];
  }
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(chats));
  } catch {
    // Chat stays available for the current page when storage is unavailable.
  }
}

function newConversation(model = '') {
  return { id: crypto.randomUUID(), title: 'Nuevo chat', model, messages: [] };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function remember(chat) {
  const index = chats.indexOf(chat);
  if (index !== -1) chats.splice(index, 1);
  chats.unshift(chat);
  persist();
}

export function renderHistory() {
  if (inWork()) return;
  const search = ui.search.value.trim().toLocaleLowerCase('es');
  const visible = chats.filter(chat => chat.title.toLocaleLowerCase('es').includes(search));
  ui.history.replaceChildren();
  if (!visible.length) {
    ui.history.append(element('p', 'history-empty', search ? 'No hay coincidencias.' : 'Todavía no hay chats.'));
    return;
  }
  for (const chat of visible) {
    const button = element('button');
    button.type = 'button';
    button.title = chat.title;
    if (chat === active) button.setAttribute('aria-current', 'true');
    const icon = element('span', 'history-icon', '◌');
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, element('span', '', chat.title));
    button.addEventListener('click', () => openConversation(chat));
    ui.history.append(button);
  }
}

const logoFiles = new Map([
  ['gpt6', 'openai'],
  ['gemini/gemini-auto', 'gemini'],
  ['qwen/qwen3', 'qwen'],
]);

function setModelLogo(image, id) {
  const file = logoFiles.get(id);
  image.hidden = !file;
  image.className = 'ai-logo' + (file === 'openai' ? ' openai' : '');
  if (file) image.src = '/model-' + file + '.svg';
}

function draftPrompt(text) {
  ui.input.value = text.slice(0, ui.input.maxLength);
  resizeInput();
  updateControls();
  ui.input.focus();
}

function updateMessage(node, message, live) {
  const body = node.querySelector('.message-body');
  node.dataset.streaming = String(live);
  if (message.role === 'user') {
    body.textContent = message.content;
    if (validImage(message.image)) {
      const img = element('img', 'message-image');
      img.src = message.image;
      img.alt = 'Imagen adjunta';
      body.prepend(img);
    }
    return;
  }
  const { text, groups } = parseAnswer(message.content, live);
  body.classList.toggle('has-text', Boolean(text));
  if (live && !text) {
    if (!body.querySelector('.typing')) {
      const typing = element('span', 'typing');
      typing.setAttribute('aria-label', 'Esperando respuesta');
      typing.append(element('i'), element('i'), element('i'));
      body.replaceChildren(typing);
    }
  } else {
    // markdown-it renders Markdown with raw HTML disabled.
    body.innerHTML = renderMarkdown(text);
  }

  const options = node.querySelector('.message-options');
  options.replaceChildren();
  if (!live) {
    for (const group of groups) {
      const row = element('div', 'answer-options');
      if (group.title) row.append(element('p', '', group.title));
      for (const choice of group.choices) {
        const button = element('button', '', choice.label);
        button.type = 'button';
        button.addEventListener('click', () => draftPrompt(choice.query));
        row.append(button);
      }
      options.append(row);
    }
  }
  node.querySelector('.copy-button').hidden = live || !text;
}

export function messageRow(message, live) {
  const node = element('article', 'message ' + message.role);
  node.setAttribute('aria-label', message.role === 'user' ? 'Tu mensaje' : modelName(message.model));
  if (message.role === 'assistant') {
    const heading = element('div', 'message-header');
    const logo = element('img', 'ai-logo');
    logo.alt = '';
    setModelLogo(logo, message.model);
    if (logo.hidden) logo.removeAttribute('src');
    heading.append(logo, element('span', '', modelName(message.model)));
    node.append(heading);
  }
  node.append(element('div', 'message-body'));
  if (message.role === 'assistant') {
    node.append(element('div', 'message-options'));
    const copy = element('button', 'copy-button', 'Copiar');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(node.querySelector('.message-body').innerText);
        copy.textContent = 'Copiado';
      } catch {
        copy.textContent = 'No se pudo copiar';
      }
      setTimeout(() => { copy.textContent = 'Copiar'; }, 1500);
    });
    node.append(copy);
  }
  updateMessage(node, message, live);
  return node;
}

function scrollDown() {
  ui.viewport.scrollTop = ui.viewport.scrollHeight;
}

function nearBottom() {
  return ui.viewport.scrollHeight - ui.viewport.scrollTop - ui.viewport.clientHeight < 110;
}

function renderMessages() {
  ui['chat-title'].textContent = active.title;
  ui.welcome.hidden = active.messages.length > 0;
  document.querySelector('.suggestions').hidden = inWork() || ui.welcome.hidden;
  ui.messages.hidden = !active.messages.length;
  streamingRow = undefined;
  const rows = active.messages.map(message => {
    const live = message === job?.answer && !job.controller.signal.aborted;
    const row = messageRow(message, live);
    if (live) streamingRow = row;
    return row;
  });
  ui.messages.replaceChildren(...rows);
  scrollDown();
}

export function setNotice(message, retry) {
  retryAction = retry;
  ui.feedback.hidden = !message;
  ui.notice.textContent = message;
  ui.retry.hidden = !retry;
}

export function setDrawer(open, returnFocus = true) {
  const visible = mobile.matches && open;
  document.body.classList.toggle('drawer-open', visible);
  ui.sidebar.inert = mobile.matches && !visible;
  document.querySelector('.workspace').inert = visible;
  ui.scrim.hidden = !visible;
  ui.menu.setAttribute('aria-expanded', String(visible));
  if (visible) ui.sidebar.querySelector('#new-chat').focus();
  if (!visible && returnFocus && mobile.matches) ui.menu.focus();
}

function openConversation(chat) {
  if (chat !== active) job?.controller.abort();
  active = chat;
  requestedModel = '';
  ui.input.value = '';
  clearImage();
  resizeInput();
  setDrawer(false, document.body.classList.contains('drawer-open'));
  setNotice('');
  syncModel();
  renderHistory();
  renderMessages();
  updateControls();
  updateModelPicker();
}

function syncModel() {
  ui.model.querySelector('option[value=""]')?.remove();
  const preferred = requestedModel || active.model;
  if (requestedModel && !models.includes(requestedModel)) {
    ui.model.prepend(new Option(modelName(requestedModel) + ' · sin conexión', ''));
    ui.model.value = '';
    return;
  }
  ui.model.value = models.includes(preferred) ? preferred : models[0] ?? '';
  if (requestedModel && ui.model.value === requestedModel) requestedModel = '';
  if (ui.model.value) active.model = ui.model.value;
}

function updateModelPicker() {
  const selected = ui.model.value;
  setModelLogo(ui['model-logo'], selected || requestedModel);
  ui['model-label'].textContent = selected ? modelName(selected) :
    requestedModel ? modelName(requestedModel) + ' · sin conexión' :
      models.length ? 'Elegir modelo' : ui.model.options[0]?.textContent ?? 'Sin modelos';
  const trigger = ui['model-trigger'];
  trigger.setAttribute('aria-label', selected ? 'Elegir modelo. Actual: ' + modelName(selected) : 'Elegir modelo');
  trigger.setAttribute('aria-disabled', String(ui.model.disabled));
  if (ui.model.disabled) ui['model-picker'].open = false;
  ui['model-menu'].replaceChildren();
  for (const model of models) {
    const button = element('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(model === selected));
    const image = element('img', 'ai-logo');
    image.alt = '';
    setModelLogo(image, model);
    button.append(image, element('span', '', modelName(model)));
    button.addEventListener('click', () => {
      ui.model.value = model;
      ui.model.dispatchEvent(new Event('change'));
      ui['model-picker'].open = false;
      trigger.focus();
    });
    ui['model-menu'].append(button);
  }
}

export function updateControls() {
  ui['image-button'].hidden = !supportsImage();
  ui['image-preview'].hidden = !supportsImage() || !attachment;
  ui['image-file'].disabled = Boolean(job);
  if (inWork()) {
    ui.model.disabled = !models.length;
    document.dispatchEvent(new Event('vertice:work-controls'));
    return;
  }
  const generating = Boolean(job && job.chat === active);
  ui.send.hidden = generating;
  ui.stop.hidden = !generating;
  ui.model.disabled = !models.length || generating;
  ui['model-trigger'].setAttribute('aria-disabled', String(ui.model.disabled));
  if (ui.model.disabled) ui['model-picker'].open = false;
  ui['refresh-models'].disabled = loadingCatalog || Boolean(job);
  ui.send.disabled = Boolean(job) || imageLoading || !ui.model.value || (!ui.input.value.trim() && !(supportsImage() && attachment));
}

export function resizeInput() {
  ui.input.style.height = 'auto';
  ui.input.style.height = Math.min(ui.input.scrollHeight, 136) + 'px';
}

async function loadCatalog() {
  if (loadingCatalog) return;
  loadingCatalog = true;
  updateControls();
  setNotice('');
  try {
    const result = await fetch('/v1/models', { signal: AbortSignal.timeout(60_000) });
    const data = await result.json();
    if (!result.ok || !Array.isArray(data?.data)) throw new Error(data?.error?.message);
    const available = [...new Set(data.data.map(row => row?.id).filter(id => typeof id === 'string' && id))];
    if (!available.length) throw new Error();
    models = available;
    ui.model.replaceChildren(...models.map(id => new Option(modelName(id), id)));
    syncModel();
    ui['catalog-status'].textContent = models.length === 1 ? '1 modelo en el catálogo' : models.length + ' modelos en el catálogo';
  } catch (error) {
    if (!models.length) {
      ui.model.replaceChildren(new Option('Sin modelos', ''));
      ui['catalog-status'].textContent = 'Catálogo no disponible';
    }
    setNotice(error.message || 'No hay modelos disponibles en este momento.', loadCatalog);
  } finally {
    loadingCatalog = false;
    updateControls();
    updateModelPicker();
  }
}

async function consumeStream(response, onText) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('El modelo no inició la respuesta.');
  let pending = '';
  let dataLines = [];
  let complete = false;
  try {
    while (!complete) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
          continue;
        }
        if (line || !dataLines.length) continue;
        const data = dataLines.join('\n').trim();
        dataLines = [];
        if (data === '[DONE]') {
          complete = true;
          break;
        }
        if (!data) continue;
        const chunk = JSON.parse(data);
        if (chunk.error) throw new Error(chunk.error.message || 'El modelo devolvió un error.');
        const content = chunk.choices?.[0]?.delta?.content;
        if (typeof content === 'string' && content) onText(content);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!complete) throw new Error('La conexión se cortó antes de completar la respuesta.');
}

async function generate(chat) {
  if (job || !ui.model.value || chat !== active) return;
  const model = ui.model.value;
  const latestImage = model.startsWith('gemini/') ? chat.messages.findLast(message => message.role === 'user' && validImage(message.image)) : undefined;
  const messages = chat.messages.map(message => ({
    role: message.role,
    content: message === latestImage ? [
      { type: 'text', text: message.content || 'Describí la imagen.' },
      { type: 'image_url', image_url: { url: message.image } },
    ] : message.role === 'assistant' ? parseAnswer(message.content, false).text : message.content,
  })).filter(message => message.content);
  const answer = { role: 'assistant', content: '', model };
  const controller = new AbortController();
  job = { chat, answer, controller };
  chat.messages.push(answer);
  renderMessages();
  updateControls();
  setNotice('');
  ui.announcement.textContent = 'Esperando respuesta de ' + modelName(model) + '.';
  let frame;
  try {
    const response = await fetch('/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ model, messages, stream: true }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error?.message || 'La API devolvió HTTP ' + response.status + '.');
    }
    await consumeStream(response, content => {
      answer.content += content;
      if (frame || chat !== active || !streamingRow) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (chat !== active || !streamingRow) return;
        const follow = nearBottom();
        updateMessage(streamingRow, answer, true);
        if (follow) scrollDown();
      });
    });
    if (!answer.content.trim()) throw new Error('El modelo devolvió una respuesta vacía.');
    if (chat === active) ui.announcement.textContent = 'Respuesta completada.';
  } catch (error) {
    if (!answer.content || !controller.signal.aborted) chat.messages.pop();
    if (chat === active) {
      if (controller.signal.aborted) {
        setNotice('Respuesta detenida.');
      } else {
        setNotice(error.message || 'No se pudo generar la respuesta.', () => generate(chat));
      }
    }
  } finally {
    if (frame) cancelAnimationFrame(frame);
    job = undefined;
    persist();
    if (chat === active) {
      if (chat.messages.includes(answer) && streamingRow) updateMessage(streamingRow, answer, false);
      else renderMessages();
    }
    updateControls();
  }
}

function clearImage() {
  imageSelection++;
  attachment = undefined;
  imageLoading = false;
  ui['image-file'].value = '';
  ui['image-thumbnail'].removeAttribute('src');
  updateControls();
}

async function compressImage(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) {
    throw new Error('Elegí una imagen JPG, PNG o WebP de hasta 15 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    for (const limit of [1440, 1080, 720, 480]) {
      const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const result = canvas.toDataURL('image/jpeg', 0.82);
      if (validImage(result) && result.length <= 480_000) return result;
    }
    throw new Error('La imagen es demasiado grande.');
  } finally {
    bitmap.close();
  }
}

ui['image-file'].addEventListener('change', async () => {
  const file = ui['image-file'].files[0];
  if (!file) return;
  clearImage();
  const selection = imageSelection;
  imageLoading = true;
  updateControls();
  setNotice('');
  try {
    const data = await compressImage(file);
    if (selection !== imageSelection) return;
    attachment = data;
    ui['image-thumbnail'].src = data;
  } catch (error) {
    if (selection === imageSelection) setNotice(error.message || 'No se pudo leer la imagen.');
  } finally {
    if (selection === imageSelection) {
      imageLoading = false;
      updateControls();
    }
  }
});
ui['image-remove'].addEventListener('click', clearImage);
export function refreshChatView() {
  renderHistory();
  const follow = nearBottom();
  document.querySelector('.suggestions').hidden = ui.welcome.hidden;
  if (follow) scrollDown();
  updateControls();
  updateModelPicker();
}

ui.composer.addEventListener('submit', event => {
  event.preventDefault();
  if (inWork()) return;
  const content = ui.input.value.trim();
  const image = supportsImage() ? attachment : undefined;
  if ((!content && !image) || !ui.model.value || job || imageLoading) return;
  if (!active.messages.length) active.title = content.replace(/\s+/g, ' ').slice(0, 65) || 'Imagen adjunta';
  active.messages.push({ role: 'user', content, ...(image ? { image } : {}) });
  clearImage();
  remember(active);
  renderHistory();
  ui.input.value = '';
  resizeInput();
  generate(active);
});
ui.input.addEventListener('input', () => { resizeInput(); updateControls(); });
ui.input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!ui.send.disabled && !ui.send.hidden) ui.composer.requestSubmit();
  }
});
ui.model.addEventListener('change', () => {
  if (!ui.model.value) return;
  requestedModel = '';
  ui.model.querySelector('option[value=""]')?.remove();
  if (!inWork()) active.model = ui.model.value;
  persist();
  updateControls();
  updateModelPicker();
});
ui['refresh-models'].addEventListener('click', loadCatalog);
ui.stop.addEventListener('click', () => job?.controller.abort());
ui.retry.addEventListener('click', () => retryAction?.());
ui.search.addEventListener('input', renderHistory);
ui['new-chat'].addEventListener('click', () => { if (!inWork()) openConversation(newConversation(ui.model.value)); });
ui.menu.addEventListener('click', () => setDrawer(true));
ui.scrim.addEventListener('click', () => setDrawer(false));
mobile.addEventListener('change', () => setDrawer(false, false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('drawer-open')) setDrawer(false);
  if (event.key.toLowerCase() === 'n' && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !event.target.closest('input, textarea, select, [contenteditable]')) {
    event.preventDefault();
    ui['new-chat'].click();
  }
});
ui['model-trigger'].addEventListener('click', event => {
  if (ui.model.disabled) event.preventDefault();
});
document.addEventListener('click', event => {
  if (!ui['model-picker'].contains(event.target)) ui['model-picker'].open = false;
});
ui['model-picker'].addEventListener('keydown', event => {
  if (event.key === 'Escape' && ui['model-picker'].open) {
    ui['model-picker'].open = false;
    ui['model-trigger'].focus();
  }
});
for (const suggestion of document.querySelectorAll('[data-prompt]')) {
  suggestion.addEventListener('click', () => draftPrompt(suggestion.dataset.prompt));
}

setDrawer(false, false);
renderHistory();
renderMessages();
loadCatalog();
