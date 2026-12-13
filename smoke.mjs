const base = (process.env.VERTICE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
async function call(path, options = {}) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(240_000),
    ...options,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error('HTTP ' + response.status + ' · ' + (body?.error?.code ?? path));
  }
  return response;
}

const { data } = await (await call('/v1/models')).json();
const requested = process.argv.slice(2).filter(value => value !== '--stream');
const models = requested.length ? requested : [
  'gpt6',
  ...['glm/', 'qwen/'].map(prefix => data.find(row => row.id.startsWith(prefix))?.id ?? prefix),
];
const stream = process.argv.includes('--stream');

for (const model of models) {
  try {
    if (!data.some(row => row.id === model)) throw new Error('Modelo ausente del catálogo');
    const response = await call('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream, messages: [{ role: 'user', content: 'Respondé solamente PONG.' }] }),
    });
    if (stream) {
      const events = (await response.text()).split(/\r?\n/).filter(line => line.startsWith('data: '));
      if (!events.some(line => /"content"\s*:\s*"[^"]+/.test(line)) || events.at(-1) !== 'data: [DONE]') {
        throw new Error('Secuencia SSE vacía o incompleta');
      }
    } else {
      const payload = await response.json();
      if (!payload.choices?.some(choice => choice.message?.content?.trim?.())) {
        throw new Error('Respuesta sin texto');
      }
    }
    console.log('OK · ' + model);
  } catch (error) {
    console.error('ERROR · ' + model + ' · ' + error.message);
    process.exitCode = 1;
  }
}
