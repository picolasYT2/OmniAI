import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFreeProviders, verifyFreeProvider, freeModelRoute, verifiedFreeModels, recordRouteOutcome, stillFree } from './free-providers.mjs';

test('Dahl does not publish a zero-balance key or request inference', async () => {
  const old = globalThis.fetch;
  try {
    const [provider] = createFreeProviders({ DAHL_API_KEY: 'test' });
    globalThis.fetch = async url => {
      assert.equal(url.pathname, '/tokens/current');
      return Response.json({ available_tokens: 0 });
    };
    await verifyFreeProvider(provider);
    assert.equal(provider.error, 'quota_exhausted');
    assert.equal(verifiedFreeModels(provider).length, 0);
    assert.equal(await stillFree(provider, 'MiniMaxAI/MiniMax-M2.7'), false);
  } finally { globalThis.fetch = old; }
});

test('Dahl only publishes tested exact models, verifies both modes and rechecks balance', async () => {
  const old = globalThis.fetch;
  const model = 'MiniMaxAI/MiniMax-M2.7';
  const unseen = 'zai-org/GLM-5.3-Flash';
  let balance = 100000, probes = 0;
  try {
    const [provider] = createFreeProviders({ DAHL_API_KEY: 'test' });
    globalThis.fetch = async (url, options) => {
      if (url.pathname === '/tokens/current') return Response.json({ available_tokens: balance });
      if (url.pathname === '/v1/models') return Response.json({ data: [{ id: model }, { id: unseen }, { id: 'Qwen/test' }, { id: 'unlisted/test' }] });
      const body = JSON.parse(options.body);
      probes++;
      if (body.model === unseen) return new Response(null, { status: 503 });
      assert.equal(body.model, model);
      if (!body.stream) return Response.json({ model, choices: [{ message: { content: 'PONG' } }] });
      return new Response('data: ' + JSON.stringify({ model, choices: [{ delta: { content: 'PO' } }] }) +
        '\n\ndata: ' + JSON.stringify({ model, choices: [{ delta: { content: 'NG' }, finish_reason: 'stop' }] }) +
        '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    await verifyFreeProvider(provider);
    assert.equal(probes, 3);
    assert.deepEqual(verifiedFreeModels(provider).map(x => x.id), ['dahl/' + model]);
    assert.equal(freeModelRoute([provider], 'dahl/' + model).model, model);
    balance = 0;
    provider.catalog.expiresAt = 0;
    assert.equal(await stillFree(provider, model), false);
    assert.equal(verifiedFreeModels(provider).length, 0);
  } finally { globalThis.fetch = old; }
});

test('verified backup is preferred after a route fails; catalog aliases keep working', () => {
  const routes = createFreeProviders({ TOKENHARBOR_API_KEY: 'main', TOKENHARBOR_API_KEY_BACKUP: 'backup' });
  const model = 'openai/test:free';
  for (const p of routes) {
    p.catalog = { models: new Map([[model, {}]]), expiresAt: Date.now() + 60000 };
    p.results.set(model, { plain: 'ok', stream: 'ok' });
  }
  assert.equal(freeModelRoute(routes, model).provider.slot, 'primary');
  recordRouteOutcome(routes[0], model, { status: 502, code: 'provider_error' });
  assert.equal(freeModelRoute(routes, model).provider.slot, 'backup');
  routes[0].catalog = undefined;
  assert.equal(freeModelRoute(routes, model).provider.slot, 'backup');
});
