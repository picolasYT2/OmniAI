const byId = id => document.getElementById(id);
const modelSelect = byId("model");
const history = byId("history");
const empty = byId("empty");
const prompt = byId("prompt");
const send = byId("send");
const chatNote = byId("chat-note");
const modelList = byId("model-list");
const names = [
  ["gemini-guest", "Gemini invitado", "Google · Avasz / HanaokaYuzu", "✦"],
  ["chatgpt", "ChatGPT invitado", "OpenAI · chatgpt-proxy", "◎"],
  ["claude-haiku", "Claude Haiku", "Anthropic · Duck.ai", "✳"],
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
    provider_access_denied: "Acceso rechazado",
  };
  return labels[state] ?? (state ? "Con error" : "Sin datos");
}

function renderModels() {
  modelList.replaceChildren();
  for (const model of models.values()) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "model-row";
    row.setAttribute("aria-pressed", String(model.id === modelSelect.value));
    row.title = model.detail ?? "";
    const mark = element("span", "model-icon", model.icon);
    mark.setAttribute("aria-hidden", "true");
    const title = element("span", "model-title", "");
    title.append(element("span", "model-name", model.model_label ?? model.name),
      element("span", "model-vendor", model.provider));
    const errorState = model.status && !["available", "untested", "reported_model"].includes(model.status);
    const color = model.status === "available" ? "ok" : errorState ? "failed" : "";
    row.append(mark, title, element("span", "state " + color, stateLabel(model.status)));
    row.addEventListener("click", () => {
      modelSelect.value = model.id;
      selectModel();
      byId("chat").scrollIntoView({ block: "start" });
      prompt.focus({ preventScroll: true });
    });
    modelList.append(row);
  }
}

async function loadStatus() {
  const button = byId("refresh");
  button.disabled = true;
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message);
    for (const current of data.models) {
      if (!models.has(current.id)) continue;
      const model = models.get(current.id);
      Object.assign(model, { actual_model: null, model_label: null }, current);
      const option = [...modelSelect.options].find(item => item.value === current.id);
      if (option) option.textContent = model.model_label ?? model.name;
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
      message.model ?? models.get(modelSelect.value).name;
    block.append(element("span", "", author), element("p", "", message.content));
    history.append(block);
  }
  history.scrollTop = history.scrollHeight;
}

function updateProviderNote() {
  const model = models.get(modelSelect.value);
  const label = model.model_label ?? model.name;
  byId("selected-provider").textContent = model.detail ? label + " · " + model.detail : model.provider;
}

function selectModel() {
  renderChat();
  renderModels();
  updateProviderNote();
  renderExample();
}

modelSelect.addEventListener("change", selectModel);
byId("refresh").addEventListener("click", loadStatus);
byId("clear-chat").addEventListener("click", () => {
  chats.delete(modelSelect.value);
  chatNote.textContent = quotaNote;
  renderChat();
  prompt.focus();
});
for (const button of empty.querySelectorAll("button")) {
  button.addEventListener("click", () => {
    prompt.value = button.textContent;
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
  chatNote.textContent = "Consultando " + models.get(id).name + "…";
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
    if (modelSelect.value === id && !prompt.value) prompt.value = input;
  } finally {
    busy = send.disabled = false;
    chatNote.textContent = quotaNote;
    renderChat();
    void loadStatus();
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

selectModel();
void loadStatus();
