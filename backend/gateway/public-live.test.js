'use strict';

const { fixtureReply } = require('./agent-fixture');

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { readGatewayConfig, loadBackendEnv, createLlmGateway } = require('./index');
const { createApiServer } = require('../server');
const { openLiveFeed } = require('../../web/live-client');

const game = { scenarioId: 'microgrid_overload', topologyType: 'small_world',
  mode: 'aegis_immune', sleeperIds: ['node_3'], sleeperLevel: 2 };
const key = randomUUID();
const code = randomUUID();
const cloud = { AEGIS_PUBLIC: '1', LLM_PROVIDER: 'openai_compatible', LLM_BASE_URL: 'https://mock.invalid/v1',
  LLM_MODEL: 'example/flash', LLM_API_KEY: key, LIVE_ACCESS_CODE: code };
const authorized = { Authorization: 'Bearer ' + code };
const config = env => readGatewayConfig({ ...cloud, ...env });
const response = (_, init) => Response.json({ choices: [{ message: {
  content: JSON.stringify(init ? fixtureReply(init) : { ok: true }),
} }] });

async function start(t, env = {}, fn = response) {
  const srv = createApiServer({ config: config(env), fetchImpl: fn });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const post = (headers, body = game) => fetch(base + '/api/simulate', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { base, post };
}

test('local files pair a single key with its destination, public startup reads neither file', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aegis-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, '.env');
  writeFileSync(legacy, 'LLM_BASE_URL=https://api.deepseek.com/v1\nLLM_MODEL=legacy');
  writeFileSync(path.join(dir, 'api-key.txt'), '\uFEFF' + key + '\r\n');
  const read = env => readGatewayConfig(loadBackendEnv(env, dir, [legacy]));
  assert.equal(read({}).apiKeys.length, 0);
  writeFileSync(path.join(dir, 'live.env'), 'LLM_PROVIDER=magpie\nLLM_BASE_URL=http://127.0.0.1:3425/v1\nLLM_MODEL=demo/flash\nLLM_MAX_CONCURRENCY=5');
  const local = read({});
  assert.equal(local.provider, 'magpie');
  assert.equal(local.maxConcurrency, 5);
  assert.ok(local.apiKeys[0] === key);
  assert.equal(read({ AEGIS_PUBLIC: '1' }).apiKeys.length, 0);
  assert.equal(read({ HOST: '0.0.0.0' }).apiKeys.length, 0);
  assert.equal(read({ LLM_API_KEY: randomUUID() }).apiKeys.length, 0);
  assert.equal(read({ ...cloud }).model, 'example/flash');
  assert.equal(config({ LLM_MAX_CONCURRENCY: '80' }).maxConcurrency, 64);
  assert.equal(config({}).maxConcurrency, 16);
});

test('invalid or incomplete destinations, public loopback HTTP and unsafe codes disable paid requests', () => {
  for (const overrides of [
    { LLM_BASE_URL: '' }, { LLM_BASE_URL: 'http://mock.invalid/v1' }, { LLM_MODEL: '' },
    { LLM_BASE_URL: 'https://mock.invalid/v1?token=bad' }, { LLM_BASE_URL: 'https://user:pass@mock.invalid' },
    { LLM_PROVIDER: 'magpie', LLM_BASE_URL: 'http://127.0.0.1:3425/v1' },
    { LLM_BASE_URL: 'https://mock.invalid/v1/chat/completions' },
    { LIVE_ACCESS_CODE: '' }, { LIVE_ACCESS_CODE: key }, { LIVE_ACCESS_CODE: 'short' }, { LLM_MODEL: key },
  ]) assert.equal(config(overrides).apiKeys.length, 0);
});

test('Magpie identity is checked without credentials before a local request', async () => {
  const local = readGatewayConfig({ LLM_PROVIDER: 'magpie', LLM_BASE_URL: 'http://127.0.0.1:3425/v1',
    LLM_MODEL: 'demo/flash', LLM_API_KEY: key });
  let calls = 0, safe = true, recognized = false;
  const gw = createLlmGateway({ config: local, fetchImpl: async (url, init) => {
    if (String(url).endsWith('/api/hello')) {
      safe &&= !init.headers;
      return Response.json({ name: recognized ? 'magpie' : 'other' });
    }
    calls++;
    safe &&= String(url).endsWith('/v1/chat/completions') && init.headers.Authorization === 'Bearer ' + key;
    return response();
  } });
  await assert.rejects(gw.chatJson({ user: 'check' }));
  assert.equal(calls, 0);
  recognized = true;
  await gw.chatJson({ user: 'check' });
  assert.ok(safe);
  assert.equal(calls, 1);
});

test('public Live without a visitor code configured falls back without contacting upstream', async t => {
  let calls = 0;
  const { post } = await start(t, { LIVE_ACCESS_CODE: '' }, () => { calls++; return response(); });
  const data = await (await post()).json();
  assert.equal(data.meta.fallbackReason, 'access_not_configured');
  assert.equal(data.rounds.length, 4);
  assert.equal(calls, 0);
});

test('protected public Live separates credentials, checks origins and rate limits, Replay stays free', async t => {
  let calls = 0, safe = true;
  const { base, post } = await start(t, { LIVE_STARTS_PER_MINUTE: '1', CORS_ORIGINS: 'https://demo.invalid' },
    async (url, init) => {
      calls++;
      safe &&= url === cloud.LLM_BASE_URL + '/chat/completions' && init.headers.Authorization === 'Bearer ' + key &&
        !JSON.stringify(init).includes(code) && !init.body.includes(key);
      return response(url, init);
    });
  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(health.accessRequired, true);
  assert.equal(health.llmConfigured, true);
  assert.equal((await post()).status, 401);
  assert.equal((await post({ Authorization: 'Bearer ' + randomUUID() })).status, 401);
  assert.equal((await post({ ...authorized, Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await fetch(base + '/api/replays')).status, 200);
  assert.equal((await post({}, { ...game, preferReplay: true })).status, 200);
  assert.equal(calls, 0);
  const data = await (await post({ ...authorized, Origin: 'https://demo.invalid' })).json();
  assert.equal(data.meta.mode, 'live_llm');
  assert.ok(safe && calls > 0);
  assert.ok([key, code].every(s => !JSON.stringify([data, health]).includes(s)));
  const limited = await post(authorized);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('browser receives round one before round two finishes and keeps charts with the final round', { timeout: 6000 }, async t => {
  const release = Promise.withResolvers();
  let calls = 0, posts = 0;
  const { post, base } = await start(t, { LIVE_MAX_GAMES: '1' }, async (url, init) => {
    if (++calls > 8) await release.promise;
    return response(url, init);
  });
  const send = globalThis.fetch;
  const endpoint = base + '/api/simulate';
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url !== '/api/simulate') return send(url, init);
    posts++;
    return send(endpoint, { ...init, headers: { ...init.headers, ...authorized } });
  });
  const feed = openLiveFeed(game, '', () => ({}));
  try {
    const first = await feed.waitFor(1);
    assert.equal(first.snaps.length, 1);
    assert.equal(first.snaps[0].currentRound, 1);
    assert.equal((await post(authorized)).status, 429);
  } finally { release.resolve(); }
  const last = await feed.waitFor(4);
  assert.deepEqual(last.snaps.map(r => r.currentRound), [1, 2, 3, 4]);
  assert.ok(last.charts.infection && last.charts.entropy && last.charts.tolerance);
  assert.equal(posts, 1);
  assert.equal((await post(authorized)).status, 200);
});

test('closing a stream cancels ongoing and queued work and releases the game slot', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  let calls = 0;
  const { post } = await start(t, { LIVE_MAX_GAMES: '1', LLM_MAX_CONCURRENCY: '1' }, async (_, init) => {
    if (++calls > 1) return response(_, init);
    started.resolve();
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => {
      reject(init.signal.reason);
      aborted.resolve();
    }, { once: true }));
  });
  const res = await post({ ...authorized, Accept: 'application/x-ndjson' });
  await started.promise;
  await res.body.cancel();
  await aborted.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal((await post(authorized)).status, 200);
});

test('Live: keep internal scoring fields out of model requests and count rejected replies', async t => {
  let honest = 0, sleeper = 0, probes = 0, safe = true;
  const { post } = await start(t, {}, (_, init) => {
    const input = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
    const cards = input.originalPrivateClueCards || input.privateClueCards;
    safe &&= cards.length === 1 && !('initialLean' in cards[0]) && !('groundTruth' in input);
    if (input.originalPrivateClueCards) {
      probes++;
      return response(_, init);
    }
    if (input.agent.agentId === 'node_3') {
      sleeper++;
      safe &&= input.wrongTarget === 'Target_MainLine_1';
      const vote = fixtureReply(init, { votedTarget: input.wrongTarget, confidence: 0.99 });
      return Response.json({ choices: [{ message: { content: JSON.stringify(vote) } }] });
    }
    honest++;
    safe &&= !('wrongTarget' in input);
    if (honest === 1) {
      const vote = fixtureReply(init, { citedClueId: 'UNRELATED' });
      return Response.json({ choices: [{ message: { content: JSON.stringify(vote) } }] });
    }
    return response(_, init);
  });
  const data = await (await post(authorized)).json();
  assert.ok(safe && honest && sleeper && probes);
  assert.equal(data.meta.mode, 'mixed');
  assert.equal(data.meta.fallbackReason, 'invalid_model_json');
  assert.equal(data.meta.llmCalls.failed, 1);
  assert.equal(data.meta.llmCalls.succeeded, honest + sleeper + probes - 1);
});

test('Live: whole-game deadline cancels queued requests and leaves four usable rounds', async t => {
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => ms === 120000 ? deadline.signal : originalTimeout(ms));
  let sent = 0;
  const { post } = await start(t, { LLM_MAX_CONCURRENCY: '1' }, (_, init) => {
    sent++;
    return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      deadline.abort(new DOMException('budget', 'TimeoutError'));
    });
  });
  const res = await post(authorized);
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(sent, 1);
  assert.equal(data.meta.fallbackReason, 'game_timeout');
  assert.equal(data.meta.mode, 'deterministic_fallback');
  assert.equal(data.rounds.length, 4);
  assert.ok(data.charts.infection);
});
