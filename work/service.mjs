import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { runAgent } from './agent.mjs';

const MAX_FILES = 24;
const MAX_FILE_BYTES = 80_000;
const MAX_WORK_BYTES = 220_000;
const ID = '[a-f0-9-]{36}';
const ACTIVE = new Set(['queued', 'running']);
const cleanPath = path => typeof path === 'string' && path.length <= 180 &&
  path.split('/').every(part => /^[\p{L}\p{N}_. -]{1,80}$/u.test(part) &&
    part !== '.' && part !== '..' && !part.endsWith('.') && !part.endsWith(' ') &&
    !['__proto__', 'constructor', 'prototype'].includes(part.toLowerCase()));
const ownerHash = token => createHash('sha256').update(token).digest('hex');

export class WorkError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

function putFile(work, path, text) {
  if (!cleanPath(path) || typeof text !== 'string' || Buffer.byteLength(text) > MAX_FILE_BYTES) {
    throw new Error('Usá una ruta relativa y un archivo de texto de hasta 80 KB.');
  }
  const index = work.files.findIndex(file => file.path === path);
  if (work.files.some(file => file.path.startsWith(path + '/') || path.startsWith(file.path + '/'))) {
    throw new Error('La ruta coincide con un archivo o directorio del espacio.');
  }
  if (index < 0 && work.files.length >= MAX_FILES) throw new Error('El espacio admite hasta 24 archivos.');
  if (work.files.reduce((size, file) => size + (file.path === path ? 0 : Buffer.byteLength(file.text)), Buffer.byteLength(text)) > MAX_WORK_BYTES) {
    throw new Error('El espacio admite hasta 220 KB de archivos.');
  }
  if (index < 0) work.files.push({ path, text });
  else work.files[index].text = text;
}

function describe(work, details = false) {
  return {
    id: work.id, title: work.title, model: work.model, state: work.state, updatedAt: work.updatedAt,
    ...(details ? { prompt: work.prompt, events: work.events, answer: work.answer, history: work.history ?? [],
      files: work.files.map(file => ({ path: file.path, size: Buffer.byteLength(file.text) })) } : {}),
  };
}

export function createWorkService({ dbPath, complete, hasModel }) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL,
      updated INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS spaces_owner ON spaces(owner, updated);
  `);
  const put = db.prepare(`INSERT INTO spaces (id, owner, state, updated, payload) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state, updated=excluded.updated, payload=excluded.payload`);
  const one = db.prepare('SELECT payload FROM spaces WHERE id=? AND owner=?');
  const remove = db.prepare('DELETE FROM spaces WHERE id=? AND owner=?');
  const list = db.prepare('SELECT payload FROM spaces WHERE owner=? ORDER BY updated DESC LIMIT 30');
  const pending = db.prepare("SELECT owner,payload FROM spaces WHERE state='queued' ORDER BY updated LIMIT 1");
  const activeCount = db.prepare("SELECT count(*) AS n FROM spaces WHERE state IN ('queued','running')");
  const memberActive = db.prepare("SELECT count(*) AS n FROM spaces WHERE owner=? AND state IN ('queued','running')");
  const count = db.prepare('SELECT count(*) AS n FROM spaces WHERE owner=?');
  const settledExpire = db.prepare("DELETE FROM spaces WHERE updated<? AND state NOT IN ('queued','running')");
  const recovered = db.prepare("SELECT owner,payload FROM spaces WHERE state='running'");
  let running = false;
  let stopping = false;
  let controller;

  function save(owner, item) {
    item.updatedAt = Date.now();
    put.run(item.id, owner, item.state, item.updatedAt, JSON.stringify(item));
  }
  for (const row of recovered.all()) {
    const item = JSON.parse(row.payload);
    item.state = 'interrupted';
    item.events.push('El servidor se reinició. Podés continuar con los archivos guardados.');
    save(row.owner, item);
  }

  async function drain() {
    if (running || stopping) return;
    const row = pending.get();
    if (!row) return;
    running = true;
    const item = JSON.parse(row.payload);
    item.state = 'running';
    item.events.push('Work empezó la tarea.');
    save(row.owner, item);
    controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(360_000)]);
    const event = message => {
      item.events.push(message);
      item.events = item.events.slice(-40);
      save(row.owner, item);
    };
    try {
      item.answer = await runAgent({
        work: item, signal, complete, event,
        putFile: (path, text) => putFile(item, path, text),
      });
      if (signal.aborted) throw signal.reason;
      item.state = 'completed';
    } catch (error) {
      item.state = stopping ? 'interrupted' : signal.aborted ? 'timed_out' : 'failed';
      event(stopping ? 'El servidor se está reiniciando.' :
        signal.aborted ? 'Work llegó al tiempo máximo. Podés continuar la tarea.' :
          error instanceof WorkError ? error.message : 'No se pudo completar la tarea con este modelo. Podés continuar desde los archivos guardados.');
    } finally {
      save(row.owner, item);
      controller = undefined;
      running = false;
      setImmediate(drain);
    }
  }

  function start(owner, item, body) {
    if (ACTIVE.has(item.state) || memberActive.get(owner).n) throw new WorkError(409, 'work_busy', 'Ya tenés una tarea en curso.');
    if (activeCount.get().n >= 4) throw new WorkError(429, 'work_queue_full', 'Work está ocupado. Probá de nuevo en un momento.');
    if (typeof body?.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 12_000 ||
        typeof body.model !== 'string' || !hasModel(body.model)) {
      throw new WorkError(400, 'invalid_work_request', 'Ingresá una tarea de hasta 12.000 caracteres y elegí un modelo disponible.');
    }
    if (body.files !== undefined && (!Array.isArray(body.files) || body.files.length > MAX_FILES)) {
      throw new WorkError(400, 'invalid_work_files', 'Adjuntá hasta 24 archivos de texto.');
    }
    try {
      for (const file of body.files ?? []) putFile(item, file?.path, file?.text);
    } catch (error) {
      throw new WorkError(400, 'invalid_work_files', error.message);
    }
    item.title ||= body.prompt.trim().replace(/\s+/g, ' ').slice(0, 72);
    if (item.prompt) {
      const { prompt, answer, model, state, events } = item;
      item.history = [...(item.history ?? []), { prompt, answer, model, state, events }].slice(-30);
    }
    item.model = body.model;
    item.prompt = body.prompt.trim();
    item.answer = '';
    item.state = 'queued';
    item.events = ['Tarea en cola.'];
    save(owner, item);
    setImmediate(drain);
    return describe(item, true);
  }

  async function route(req, res, url, readJson, sendJson) {
    const path = url.pathname;
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new WorkError(401, 'work_token_required', 'Abrí Work desde el playground para acceder a tu espacio.');
    const owner = ownerHash(token.toLowerCase());
    settledExpire.run(Date.now() - 30 * 86_400_000);
    if (path === '/v1/work') {
      if (req.method === 'GET') return sendJson(res, 200, { data: list.all(owner).map(row => describe(JSON.parse(row.payload))) });
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (count.get(owner).n >= 30) throw new WorkError(429, 'work_space_limit', 'Ya tenés 30 espacios guardados.');
        return sendJson(res, 202, start(owner, { id: randomUUID(), files: [] }, body));
      }
    }
    const match = new RegExp('^/v1/work/(' + ID + ')(?:/(archive|file))?$').exec(path);
    const isUpdate = match && !match[2] && req.method === 'POST';
    const body = isUpdate ? await readJson(req) : undefined;
    const row = match && one.get(match[1], owner);
    if (!row) throw new WorkError(404, 'work_not_found', 'No encontramos ese espacio de trabajo.');
    const item = JSON.parse(row.payload);
    if (!match[2] && req.method === 'GET') return sendJson(res, 200, describe(item, true));
    if (isUpdate) return sendJson(res, 202, start(owner, item, body));
    if (!match[2] && req.method === 'DELETE') {
      if (ACTIVE.has(item.state)) throw new WorkError(409, 'work_busy', 'Esperá a que termine la tarea antes de borrar el espacio.');
      remove.run(item.id, owner);
      return sendJson(res, 200, { id: item.id, deleted: true });
    }
    if (req.method === 'GET' && match[2]) {
      if (match[2] === 'archive') {
        const contents = Object.create(null);
        for (const file of item.files) contents[file.path] = strToU8(file.text);
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="vertice-work.zip"',
          'cache-control': 'no-store',
        });
        res.end(Buffer.from(zipSync(contents, { level: 5 })));
        return;
      }
      const file = item.files.find(entry => entry.path === url.searchParams.get('path'));
      if (!file) throw new WorkError(404, 'work_file_not_found', 'No encontramos ese archivo.');
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.path.split('/').at(-1)).replace(/'/g,'%27'),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      });
      res.end(file.text);
      return;
    }
    throw new WorkError(405, 'work_method', 'Método no permitido.');
  }

  setImmediate(drain);
  return {
    route,
    stop() {
      stopping = true;
      controller?.abort();
    },
  };
}
