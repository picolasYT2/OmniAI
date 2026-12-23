import { parseAnswer, renderMarkdown } from './chat-format.mjs';

const byId = id => document.getElementById(id);
const ui = Object.fromEntries([
  'sidebar', 'scrim', 'menu', 'new-chat', 'search', 'history', 'chat-title', 'model',
  'viewport', 'welcome', 'messages', 'feedback', 'notice', 'retry', 'composer',
  'input', 'send', 'stop', 'catalog-status', 'announcement', 'refresh-models',
  'image-button', 'gemini-text-only', 'kado-hint', 'freepi-hint',
  'model-picker', 'model-trigger', 'model-logo', 'model-label', 'model-menu',
].map(id => [id, byId(id)]));

const storageKey = 'vertice-playground-chats-v1';
const names = new Map([
  ['kado', 'Kado · privado'],
  ['freepi/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash · Freepi (privado)'],
  ['openai/gpt-6.3-astra', 'GPT-6.3 Astra'],
  ['openai/gpt-6.2-astra', 'GPT-6.2 Astra'],
  ['openai/gpt-6.2-sol', 'GPT-6.2 Sol'],
  ['openai/gpt-6-luna', 'GPT-6 Luna'],
  ['google/gemma-4-31b-it', 'Gemma 4 31B'],
  ['deepseek/deepseek-v4.1-flash-latest', 'DeepSeek V4.1 Flash'],
  ['rerouter/rerouter-auto', 'Selección automática'],
  ['gpt6', 'GPT‑6'],
  ['gemini/gemini-auto', 'Gemini'],
  ['qwen/qwen3', 'Qwen3'],
  ['qwen-web/qwen3-max', 'Qwen3 Max · Web'],
  ['nvidia/nemotron3-omni-30b', 'Nemotron 3 Nano Omni'],
  ['notrack/notrack-uncensored', 'NoTrack'],
  ['duck/gpt-5.6-luna', 'GPT-5.6 Luna · Duck'],
  ['duck/gpt-5.6-terra', 'GPT-5.6 Terra · Duck'],
  ['duck/gpt-5.6-sol', 'GPT-5.6 Sol · Duck'],
  ['duck/gpt-5.4-mini', 'GPT-5.4 mini · Duck'],
  ['duck/claude-sonnet-4-6', 'Claude Sonnet 4.6 · Duck'],
  ['duck/claude-haiku-4-5', 'Claude Haiku 4.5 · Duck'],
  ['duck/claude-opus-4-8', 'Claude Opus 4.8 · Duck'],
  ['duck/mistral-small-2603', 'Mistral Small 4 · Duck'],
  ['duck/tinfoil/gpt-oss-120b', 'gpt-oss 120B · Duck'],
  ['duck/tinfoil/gemma4-31b', 'Gemma 4 31B · Duck'],
  ['glm/glm-5.3', 'GLM-5.3'],
  ['glm/glm-5.2', 'GLM-5.2'],
  ['glm/GLM-5-Turbo', 'GLM-5 Turbo'],
  ['glm/GLM-5v-Turbo', 'GLM-5v Turbo'],
  ['glm/glm-4.7', 'GLM-4.7'],
  ['ovh/DeepSeek-V4.1-Flash-1017', 'DeepSeek V4.1 Flash'],
  ['ovh/Qwen3.8-27B', 'Qwen3.8 27B'],
  ['ovh/Qwen3.5-397B-A17B', 'Qwen3.5 397B'],
  ['ovh/Qwen3.6-27B', 'Qwen3.6 27B'],
  ['ovh/qwen3.6-35b-a3b', 'Qwen3.6 35B A3B'],
  ['ovh/gpt-oss-120b', 'gpt-oss 120B'],
  ['ovh/gpt-oss-20b', 'gpt-oss 20B'],
  ['ovh/Meta-Llama-3_3-70B-Instruct', 'Llama 3.3 70B'],
  ['ovh/Mistral-Small-3.2-24B-Instruct-2506', 'Mistral Small 3.2 24B'],
  ['ovh/gemma-4-26b-a4b', 'Gemma 4 26B'],
]);
const modelName = id => {
  if (typeof id !== 'string') return '';
  const label = id.replace(/^(?:(?:freeai|free)\/)+/i, '').replace(/(?::free|-free)$/i, '').replace(/\s*\(free\)$/i, '').replace(/^free[-\s]+/i, '');
  return names.get(id) ?? names.get(label) ?? label;
};
const isPrivateChat = id => id === 'kado' || id === 'freepi/deepseek-v4.1-flash';
let freepiConsent = false;
const mobile = matchMedia('(max-width: 720px)');
const chats = loadChats();
const linkedModel = new URLSearchParams(location.search).get('model');
let requestedModel = linkedModel && /^[\w./:-]{1,180}$/.test(linkedModel) ? linkedModel : '';
let active = requestedModel ? newConversation(requestedModel) : chats.at(0) ?? newConversation();
let models = [];
let job;
let loadingCatalog = false;
let retryAction;
let streamingRow;
export const inWork = () => document.body.dataset.mode === 'work';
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
    ui.history.append(historyRow(button, 'Borrar chat', chat.title, () => deleteChat(chat)));
  }
}

export function historyRow(open, action, title, remove, disabled = false) {
  const row = element('div', 'history-row');
  const button = element('button', 'history-delete');
  button.type = 'button';
  button.disabled = disabled;
  button.title = action;
  button.setAttribute('aria-label', action + ': ' + title);
  button.addEventListener('click', remove);
  row.append(open, button);
  return row;
}

function deleteChat(chat) {
  if (!window.confirm('¿Borrar “' + chat.title + '”?')) return;
  const index = chats.indexOf(chat);
  if (index < 0) return;
  chats.splice(index, 1);
  persist();
  if (chat === active) openConversation(newConversation(ui.model.value));
  else renderHistory();
  if (!mobile.matches || document.body.classList.contains('drawer-open')) ui['new-chat'].focus();
}

const modelBrands = [
  ['openai', /(?:^|\/)(?:openai\/|gpt)/i],
  ['gemini', /(?:^|\/)(?:google\/|gemini|gemma)/i],
  ['qwen', /(?:^|\/)qwen/i],
  ['nvidia', /(?:^|\/)(?:nvidia\/|nemotron)/i],
  ['claude', /(?:^|\/)(?:anthropic\/|claude)/i],
  ['cohere', /^cohere\//i],
  ['deepseek', /(?:^|\/)deepseek/i],
  ['meta', /(?:^|\/)(?:meta\/|meta-llama|llama)/i],
  ['mistral', /(?:^|\/)(?:mistralai\/|mistral)/i],
  ['reflection', /^reflection\//i],
  ['sensenova', /^sensenova\//i],
  ['zai', /(?:^|\/)(?:z-ai\/|glm)/i],
];

function setModelLogo(image, id) {
  image.hidden = typeof id !== 'string' || !id;
  if (image.hidden) return;

  const brand = modelBrands.find(([, match]) => match.test(id))?.[0];
  image.className = 'ai-logo' + (brand === 'openai' || brand === 'zai' ? ' invert-logo' : '');
  if (brand) {
    image.src = '/model-' + brand + '.svg';
    return;
  }

  const [vendor, model] = id.split('/');
  const label = vendor === 'stealth' ? model ?? vendor : vendor;
  const letters = label.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || 'AI';
  image.src = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<rect width="32" height="32" rx="8" fill="#592e28"/>' +
    '<text x="16" y="21" fill="#f8e9e2" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700">' +
    letters + '</text></svg>'
  );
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
  ui['model-label'].textContent = selected ? (selected.startsWith('nvidia/') ? 'Nemotron' : modelName(selected)) :
    requestedModel ? modelName(requestedModel) + ' · sin conexión' :
      models.length ? 'Elegir modelo' : ui.model.options[0]?.textContent ?? 'Sin modelos';
  const trigger = ui['model-trigger'];
  trigger.setAttribute('aria-label', selected ? 'Elegir modelo. Actual: ' + modelName(selected) : 'Elegir modelo');
  updateModelTrigger();
  ui['model-menu'].replaceChildren();
  for (const model of models.filter(id => !inWork() || !isPrivateChat(id))) {
    const button = element('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(model === selected));
    const image = element('img', 'ai-logo');
    image.alt = '';
    setModelLogo(image, model);
    button.append(image, element('span', 'model-option-label', modelName(model)));
    button.addEventListener('click', () => {
      ui.model.value = model;
      ui.model.dispatchEvent(new Event('change'));
      ui['model-picker'].open = false;
      trigger.focus();
    });
    ui['model-menu'].append(button);
  }
}

function updateModelTrigger() {
  const blocked = !models.length || (!inWork() && Boolean(job && job.chat === active));
  ui['model-trigger'].setAttribute('aria-disabled', String(blocked));
  if (blocked) ui['model-picker'].open = false;
}

export function updateControls() {
  const kadoChat = !inWork() && isPrivateChat(ui.model.value);
  ui['kado-hint'].hidden = !kadoChat;
  if (inWork() && ui.model.value === 'kado') ui.model.value = models.find(id => !isPrivateChat(id)) ?? '';
  ui['freepi-hint'].hidden = inWork() || ui.model.value !== 'freepi/deepseek-v4.1-flash';
  for (const opt of ui.model.options) if (isPrivateChat(opt.value)) opt.disabled = inWork();
  const geminiChat = !inWork() && ui.model.value.startsWith('gemini/');
  ui['image-button'].hidden = !geminiChat;
  ui['gemini-text-only'].hidden = !geminiChat;
  updateModelTrigger();
  if (inWork()) {
    ui.model.disabled = !models.some(id => !isPrivateChat(id));
    updateModelPicker();
    document.dispatchEvent(new Event('vertice:work-controls'));
    return;
  }
  const generating = Boolean(job && job.chat === active);
  ui.send.hidden = generating;
  ui.stop.hidden = !generating;
  ui.model.disabled = !models.length || generating;
  ui['refresh-models'].disabled = loadingCatalog || Boolean(job);
  ui.send.disabled = Boolean(job) || !ui.model.value || !ui.input.value.trim();
}

export function resizeInput() {
  ui.input.style.height = 'auto';
  ui.input.style.height = Math.min(ui.input.scrollHeight, 136) + 'px';
}

async function loadCatalog() {
  if (loadingCatalog) return;
  loadingCatalog = true;
  updateControls();
  updateModelPicker();
  setNotice('');
  try {
    const [result, kado, freepi] = await Promise.all([
      fetch('/v1/models', { signal: AbortSignal.timeout(60_000) }),
      fetch('/v1/kado/status', { signal: AbortSignal.timeout(5000), cache: 'no-store' })
        .then(r => r.ok ? r.json() : null).catch(() => null),
      fetch('/v1/freepi/status', { signal: AbortSignal.timeout(5000), cache: 'no-store' })
        .then(r => r.ok ? r.json() : null).catch(() => null),
    ]);
    const data = await result.json();
    if (!result.ok || !Array.isArray(data?.data)) throw new Error(data?.error?.message);
    const available = [...new Set(data.data.map(row => row?.id).filter(id => typeof id === 'string' && id))];
    if (kado?.available) available.push('kado');
    if (freepi?.available) available.push('freepi/deepseek-v4.1-flash');
    if (!freepi?.available && requestedModel === 'freepi/deepseek-v4.1-flash') setNotice('Freepi es privado. Ingresá como administrador desde el Dashboard y actualizá el catálogo.');
    if (!kado?.available && requestedModel === 'kado') setNotice('Kado está en prueba privada. Ingresá como administrador desde el Dashboard y actualizá el catálogo.');
    if (available.length !== models.length || available.some((id, i) => id !== models[i])) {
      const previous = ui.model.value;
      models = available;
      ui.model.replaceChildren(...models.map(id => new Option(modelName(id), id)));
      if (inWork() && models.includes(previous)) ui.model.value = previous;
      else syncModel();
    }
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
  if (model === 'freepi/deepseek-v4.1-flash' && !freepiConsent) {
    freepiConsent = window.confirm('Freepi puede conservar, utilizar para entrenamiento y licenciar tus conversaciones. Usa la cuota de tu cuenta y no es ilimitado. No envíes secretos ni datos personales. ¿Aceptás sus condiciones y política de privacidad?');
    if (!freepiConsent) { setNotice('No se envió nada a Freepi.'); return; }
  }
  const messages = chat.messages.map(({ role, content }) => ({
    role, content: role === 'assistant' ? parseAnswer(content, false).text : content,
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
    const response = await fetch(model === 'kado' ? '/v1/kado/chat' : model === 'freepi/deepseek-v4.1-flash' ? '/v1/freepi/chat' : '/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ model, messages, stream: true, ...(model === 'freepi/deepseek-v4.1-flash' ? { consent: freepiConsent } : {}) }),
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

export function refreshChatView() {
  if (isPrivateChat(active.model) && models.includes(active.model)) ui.model.value = active.model;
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
  if (!content || !ui.model.value || job) return;
  if (!active.messages.length) active.title = content.replace(/\s+/g, ' ').slice(0, 65);
  active.messages.push({ role: 'user', content });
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
ui['refresh-models'].addEventListener('click', () => loadCatalog());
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
  if (ui['model-trigger'].getAttribute('aria-disabled') === 'true') event.preventDefault();
});
ui['model-picker'].addEventListener('toggle', () => {
  if (!ui['model-picker'].open) return;
  const menu = ui['model-menu'];
  const selected = menu.querySelector('[aria-pressed="true"]');
  if (!selected) return;
  const top = selected.offsetTop;
  const bottom = top + selected.offsetHeight;
  if (top < menu.scrollTop) menu.scrollTop = top;
  else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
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
const examplePrompt = new URLSearchParams(location.search).get('prompt');
if (requestedModel && examplePrompt?.trim() && examplePrompt.length <= 1000) draftPrompt(examplePrompt);
loadCatalog();
