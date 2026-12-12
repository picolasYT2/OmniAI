const byId = id => document.getElementById(id);
const modelSelect = byId("model");
const history = byId("history");
const empty = byId("empty");
const prompt = byId("prompt");
const send = byId("send");
const chatNote = byId("chat-note");
const modelList = byId("model-list");
const quickModels = byId("quick-models");
const modelSearch = byId("model-search");
const routes = { inicio: "Inicio", chat: "Chat", modelos: "Modelos", api: "API" };
const routeLinks = [...document.querySelectorAll("[data-route]")];
const names = [
  ["gemini-guest", "Gemini invitado", "Google · Avasz / HanaokaYuzu", "✦"],
  ["chatgpt", "ChatGPT invitado", "OpenAI · chatgpt-proxy", "◎"],
  ["claude", "Claude automático", "Anthropic · Duck.ai", "✳︎"],
  ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek · OVHcloud", "◈"],
  ["nemotron-3.5-lightning", "Nemotron 3.5 Lightning", "NVIDIA · Kilo Gateway", "▧"],
];
const models = new Map(names.map(([id, name, provider, icon]) => [id, { id, name, provider, icon }]));
const chats = new Map();
let example = "chat";
let busy = false;
let quotaNote = "50 consultas de chat por IP al día.";

for (const { id, name } of models.values()) {
  modelSelect.add(new Option(name, id));
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

function stateLabel(state) {
  const labels = {
    available: "Disponible",
    untested: "Sin probar",
    reported_model: "ID declarado",
    unconfigured: "Sin conexión",
    provider_rate_limit: "Con límite",
    model_unavailable: "No disponible",
    model_mismatch: "Modelo distinto",
    model_unverified: "Sin confirmar",
    provider_timeout: "Tiempo agotado",
    duck_connection_failed: "Duck.ai sin conexión",
    duck_subscription_required: "Requiere suscripción",
    provider_access_denied: "Acceso rechazado",
  };
  return labels[state] ?? (state ? "Con error" : "Sin datos");
}

function currentRoute() {
  const route = location.hash.slice(1);
  return Object.hasOwn(routes, route) ? route : "inicio";
}

function showRoute() {
  const current = currentRoute();
  const previous = document.activeElement?.closest(".view");
  for (const route of Object.keys(routes)) byId(route).hidden = route !== current;
  for (const link of routeLinks) {
    if (link.dataset.route === current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = current === "inicio" ? "OmniAI Glass · Picolas" : routes[current] + " · OmniAI Glass";
  if (previous?.hidden) {
    const heading = byId(current).querySelector("h1");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

function modelTitle(model) {
  return model.id === "claude" ? model.name : model.model_label ?? model.name;
}

function modelButton(model, compact) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "model-row";
  row.dataset.model = model.id;
  row.setAttribute("aria-pressed", String(model.id === modelSelect.value));
  row.title = model.detail ?? "";
  row.disabled = Boolean(model.access && model.access !== "free");
  const mark = element("span", "model-icon", model.icon);
  mark.setAttribute("aria-hidden", "true");
  const title = element("span", "model-title", "");
  title.append(element("span", "model-name", modelTitle(model)),
    element("span", "model-vendor", model.access
      ? "Duck.ai · " + ({ free: "Gratis", plus: "Plus", pro: "Pro" }[model.access] ?? "Acceso restringido")
      : model.id === "claude" ? model.model_label ?? model.provider : model.provider));

  const errorState = model.status && !["available", "untested", "reported_model"].includes(model.status);
  const color = model.status === "available" ? "ok" : errorState ? "failed" : "";
  const state = element("span", "state " + color, stateLabel(model.status));
  if (compact) state.classList.add("dot-state");
  row.append(mark, title, state);
  row.addEventListener("click", () => {
    modelSelect.value = model.id;
    selectModel();
    if (currentRoute() !== "chat") {
      window.addEventListener("hashchange", () => prompt.focus({ preventScroll: true }), { once: true });
      location.hash = "chat";
    } else {
      prompt.focus({ preventScroll: true });
    }
  });
  return row;
}

function renderModelList() {
  const term = modelSearch.value.trim().toLowerCase();
  const rows = [...models.values()].filter(model =>
    [model.name, model.model_label, model.id, model.provider].some(value => value?.toLowerCase().includes(term))
  ).map(model => modelButton(model, false));
  modelList.replaceChildren(...rows);
  if (!rows.length) modelList.append(element("p", "models-note", "No hay modelos que coincidan con tu búsqueda."));
}

function renderModels() {
  const focused = document.activeElement;
  const container = focused?.closest("#quick-models, #model-list");
  const focusedId = focused?.dataset.model;
  quickModels.replaceChildren(...[...models.values()].filter(model => !model.access).map(model => modelButton(model, true)));
  renderModelList();
  if (focusedId) container?.querySelector('[data-model="' + focusedId + '"]')?.focus({ preventScroll: true });
}

function updateModels(entries) {
  for (const current of entries) {
    const existing = models.get(current.id) ?? { id: current.id, icon: "◈" };
    const model = Object.assign(existing, { actual_model: null, model_label: null }, current);
    models.set(model.id, model);
    const option = [...modelSelect.options].find(item => item.value === model.id);
    if (model.access && model.access !== "free") option?.remove();
    else if (option) option.textContent = modelTitle(model);
    else modelSelect.add(new Option(modelTitle(model), model.id));
  }
}

let loadingDuck = false;
async function loadDuckModels() {
  if (loadingDuck) return;
  loadingDuck = true;
  const note = byId("duck-catalog-note");
  try {
    const response = await fetch("/api/duck/models", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message);
    const currentIds = new Set(data.models.map(model => model.id));
    for (const [id, model] of models) {
      if (model.access && !currentIds.has(id)) {
        models.delete(id);
        [...modelSelect.options].find(option => option.value === id)?.remove();
      }
    }
    updateModels(data.models);
    if (modelSelect.selectedIndex < 0) modelSelect.selectedIndex = 0;
    note.textContent = data.live ? "Catálogo de Duck.ai actualizado."
      : "Duck.ai · Último catálogo registrado. " + (data.error ?? "");
    selectModel();
  } catch {
    note.textContent = "No se pudo cargar el catálogo de Duck.ai.";
  } finally {
    loadingDuck = false;
  }
}

async function loadStatus() {
  const button = byId("refresh");
  if (button.disabled) return;
  button.disabled = true;
  byId("models-note").textContent = "Actualizando estado…";
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message);
    updateModels(data.models);
    if (data.limits) {
      const { chat, key, ip } = data.limits;
      const numbers = new Intl.NumberFormat("es-AR", { useGrouping: "always" });
      if (Number.isFinite(key) && Number.isFinite(ip)) {
        byId("api-limits").textContent = numbers.format(key) + " consultas por clave y " +
          numbers.format(ip) + " solicitudes por IP al día. Las cuotas se reinician a las 00:00 UTC.";
      }
      if (Number.isFinite(chat) && !quotaNote.startsWith("Te quedan")) {
        quotaNote = numbers.format(chat) + " consultas de chat por IP al día.";
        if (!busy) chatNote.textContent = quotaNote;
      }
    }
    byId("models-note").textContent = "El estado se actualiza al consultar un modelo.";
  } catch (error) {
    byId("models-note").textContent = error.message || "No se pudo actualizar el estado.";
  } finally {
    button.disabled = false;
    renderModels();
    updateProviderNote();
  }
}

function turns() {
  return chats.get(modelSelect.value) ?? [];
}

function renderChat() {
  const messages = turns();
  history.replaceChildren();
  if (messages.length === 0) history.append(empty);
  for (const message of messages) {
    const block = element("article", "message " + message.role, "");
    const author = message.role === "user" ? "Vos" :
      message.role === "error" ? "Error del proveedor" :
        message.model ?? models.get(modelSelect.value).name;
    block.append(element("span", "", author), element("p", "", message.content));
    history.append(block);
  }
  history.scrollTop = history.scrollHeight;
}

function updateProviderNote() {
  const model = models.get(modelSelect.value);
  const label = model.model_label ?? model.name;
  const note = byId("selected-provider");
  note.textContent = label + " · " + stateLabel(model.status);
  note.title = model.detail ?? model.provider;
}

function selectModel() {
  renderChat();
  renderModels();
  updateProviderNote();
  renderExample();
}

modelSelect.addEventListener("change", selectModel);
modelSearch.addEventListener("input", renderModelList);
window.addEventListener("hashchange", () => {
  showRoute();
  window.scrollTo(0, 0);
});
byId("refresh").addEventListener("click", () => {
  void loadStatus();
  void loadDuckModels();
});
byId("clear-chat").addEventListener("click", () => {
  chats.delete(modelSelect.value);
  prompt.value = "";
  if (!busy) chatNote.textContent = quotaNote;
  renderChat();
  prompt.focus();
});
for (const button of empty.querySelectorAll("button")) {
  button.addEventListener("click", () => {
    prompt.value = button.dataset.prompt;
    prompt.focus();
  });
}

byId("chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = prompt.value.trim();
  if (busy || !input) return;
  const id = modelSelect.value;
  const previous = turns();
  const messages = previous.filter(message => message.role === "user" || message.role === "assistant").slice(-18);
  while (messages[0]?.role === "assistant") messages.shift();
  messages.push({ role: "user", content: input });
  const context = [];
  let size = 0;
  for (const message of [...messages].reverse()) {
    size += new TextEncoder().encode(JSON.stringify(message)).length;
    if (size > 70_000) break;
    context.unshift(message);
  }
  while (context[0]?.role === "assistant") context.shift();
  const current = [...previous, { role: "user", content: input }];
  chats.set(id, current);
  busy = send.disabled = true;
  prompt.value = "";
  chatNote.textContent = id === "claude"
    ? "Buscando un Claude disponible. Puede tardar varios minutos."
    : "Consultando " + models.get(id).name + "…";
  renderChat();
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: id, messages: context })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || "No se pudo completar la consulta.");
    const reported = data.x_omniai?.reported_model;
    const suffix = data.x_omniai?.model_verified === false ? " (ID declarado)" : "";
    current.push({ role: "assistant", content: data.choices[0].message.content,
      model: reported ? reported + suffix : undefined });
    const quota = response.headers.get("X-RateLimit-Remaining");
    quotaNote = quota === null ? quotaNote : "Te quedan " + quota + " consultas de chat hoy.";
  } catch (error) {
    current.pop();
    current.push({ role: "error", content: error.message || "No pudimos contactar al servidor. Probá de nuevo." });
    if (chats.get(id) === current && modelSelect.value === id && !prompt.value) prompt.value = input;
  } finally {
    busy = send.disabled = false;
    chatNote.textContent = quotaNote;
    renderChat();
    void loadStatus();
    if (id === "claude" || id.startsWith("duck/")) void loadDuckModels();
  }
});
prompt.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    byId("chat-form").requestSubmit();
  }
});

function renderExample() {
  const url = location.origin + "/v1";
  const model = modelSelect.value;
  const chat = [
    "curl " + url + "/chat/completions",
    "  -H 'Authorization: Bearer TU_CLAVE'",
    "  -H 'Content-Type: application/json'",
    "  -d '{",
    '    "model": "' + model + '",',
    '    "messages": [{"role": "user", "content": "Hola"}]',
    "  }'"
  ];
  const list = ["curl " + url + "/models", "  -H 'Authorization: Bearer TU_CLAVE'"];
  const lines = example === "chat" ? chat : list;
  byId("example").textContent = lines.map(
    (line, index) => index < (example === "chat" ? 3 : 1) ? line + " " + String.fromCharCode(92) : line
  ).join("\n");
}

for (const tab of document.querySelectorAll("[data-example]")) {
  tab.addEventListener("click", () => {
    example = tab.dataset.example;
    for (const button of document.querySelectorAll("[data-example]")) {
      button.setAttribute("aria-pressed", String(tab === button));
    }
    renderExample();
  });
}

async function copy(value, note, success) {
  try {
    await navigator.clipboard.writeText(value);
    note.textContent = success;
  } catch {
    note.textContent = "Seleccioná el texto para copiarlo manualmente.";
    if (note === byId("key-status")) byId("key").select();
  }
}

byId("copy-example").addEventListener("click", () =>
  copy(byId("example").textContent, byId("example-note"), "Ejemplo copiado."));
byId("copy-key").addEventListener("click", () =>
  copy(byId("key").value, byId("key-status"), "Clave copiada. Guardala en un lugar seguro."));
byId("issue").addEventListener("click", async () => {
  const button = byId("issue");
  const note = byId("key-status");
  button.disabled = true;
  note.textContent = "Generando clave…";
  try {
    const response = await fetch("/api/keys", { method: "POST" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || "No se pudo generar la clave.");
    byId("key").value = data.key;
    byId("key-box").hidden = false;
    note.textContent = "Copiá la clave ahora. Tenés " + data.daily_quota + " consultas por día con esta clave.";
  } catch (error) {
    note.textContent = error.message || "No se pudo generar la clave.";
  } finally {
    button.disabled = false;
  }
});

showRoute();
selectModel();
void loadStatus();
void loadDuckModels();
