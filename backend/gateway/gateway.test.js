'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  parseEnvText,
  readGatewayConfig,
  SAFE_REASONS,
  extractJsonObject,
  createLlmGateway,
  flattenSnapshots,
  createReplayStore,
} = require('./index');

const { createApiServer } = require('../server');
const { randomUUID } = require('node:crypto');
const { validateRoundSnapshot } = require('../graph-immune');

function startTestServer(options = {}) {
  const config = readGatewayConfig({ HOST: '127.0.0.1', PORT: '0', ...(options.env || {}) });
  const gateway = createLlmGateway({
    config,
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
  const server = createApiServer({ config, gateway });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const liveScenario = {
  scenarioId: 'microgrid_overload',
  topologyType: 'small_world',
  sleeperIds: ['node_3'],
  sleeperLevel: 2,
  mode: 'aegis_immune',
};

async function simulate(ctx, extra = {}) {
  const res = await fetch(ctx.baseUrl + '/api/simulate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...liveScenario, ...extra }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.rounds.length, 4);
  assert.ok(data.rounds.every(r => validateRoundSnapshot(r).ok));
  assert.ok(data.charts.infection && data.charts.entropy && data.charts.tolerance);
  return data;
}

test('Live: a provider key cannot inherit a different vendor URL from the template', () => {
  const template = parseEnvText(fs.readFileSync(path.join(__dirname, 'env.example'), 'utf8'));
  const env = { ...template, DASHSCOPE_API_KEY: randomUUID() };
  const cfg = readGatewayConfig(env);
  assert.equal(cfg.provider, 'qwen');
  assert.equal(cfg.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.equal(cfg.model, 'qwen-plus');
  const conflict = readGatewayConfig({ ...env, LLM_BASE_URL: 'https://api.deepseek.com/v1' });
  const status = createLlmGateway({ config: conflict }).status();
  assert.equal(status.llmConfigured, false);
  assert.equal(status.fallbackReason, SAFE_REASONS.PROVIDER_MISMATCH);
});

test('Live: DeepSeek requests short structured replies at its own endpoint', async () => {
  let body, endpoint;
  const config = readGatewayConfig({ DEEPSEEK_API_KEY: randomUUID(), LLM_BASE_URL: 'https://api.deepseek.com' });
  const gateway = createLlmGateway({ config, fetchImpl: async (url, options) => {
    endpoint = url;
    body = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  } });
  await gateway.chatJson({ user: '返回 JSON' });
  assert.equal(endpoint, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.thinking.type, 'disabled');
  assert.equal(body.response_format.type, 'json_object');
});

test('Live: configured, missing, replay, mixed and successful runs have different sources', async t => {
  const key = randomUUID();
  const offline = await startTestServer();
  t.after(offline.close);
  const fallback = await simulate(offline);
  assert.equal(fallback.meta.mode, 'deterministic_fallback');
  assert.equal(fallback.meta.fallbackReason, 'missing_credentials');
  assert.equal(fallback.meta.model, null);
  assert.match(fallback.meta.sourceLabel, /未配置密钥/);

  let requests = 0;
  let validRequest = true;
  const ctx = await startTestServer({
    env: { LLM_API_KEY: key, LLM_MODEL: 'test-model', LLM_BASE_URL: 'https://test.invalid/v1/' },
    fetchImpl: async (url, init) => {
      const request = JSON.parse(init.body);
      validRequest &&= url === 'https://test.invalid/v1/chat/completions' &&
        init.headers.Authorization === 'Bearer ' + key && init.redirect === 'error' &&
        request.model === 'test-model' && !request.thinking && !init.body.includes(key);
      const result = ++requests === 1 ? {} : {
        votedTarget: 'Target_Converter_3', confidence: 0.85,
        broadcastSummary: '测试发言 ' + requests, contradicts: false,
      };
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    },
  });
  t.after(ctx.close);
  const health = await (await fetch(ctx.baseUrl + '/api/health')).json();
  assert.equal(health.llmConfigured, true);
  assert.equal(health.mode, 'configured');
  const replay = await simulate(ctx, { preferReplay: true });
  assert.equal(replay.meta.fallbackReason, 'prefer_replay');
  assert.equal(requests, 0);
  const mixed = await simulate(ctx);
  assert.equal(mixed.meta.mode, 'mixed');
  assert.equal(mixed.meta.fallbackReason, 'invalid_model_json');
  assert.equal(mixed.meta.llmCalls.failed, 1);
  assert.equal(mixed.meta.llmCalls.succeeded, requests - 1);
  assert.match(mixed.meta.sourceLabel, /部分降级/);
  const live = await simulate(ctx);
  assert.equal(live.meta.mode, 'live_llm');
  assert.equal(live.meta.llmCalls.failed, 0);
  assert.equal(live.meta.fallbackReason, null);
  assert.match(live.meta.sourceLabel, /test-model/);
  assert.match(live.rounds[0].nodes[0].latestMessage, /测试发言/);
  assert.ok(validRequest);
  assert.ok(!JSON.stringify([health, mixed, live]).includes(key));
});

for (const [status, reason] of [[401, 'auth_error'], [429, 'rate_or_quota_limited']]) {
  test('Live: HTTP ' + status + ' keeps the cause, cools queued calls and hides upstream details', async t => {
    let sent = 0;
    const key = randomUUID();
    const ctx = await startTestServer({
      env: { DEEPSEEK_API_KEY: key, LLM_MAX_CONCURRENCY: '1' },
      fetchImpl: async () => {
        sent++;
        return new Response(key, { status });
      },
    });
    t.after(ctx.close);
    const data = await simulate(ctx);
    const health = await (await fetch(ctx.baseUrl + '/api/health')).json();
    assert.equal(sent, 1);
    assert.equal(data.meta.mode, 'deterministic_fallback');
    assert.equal(data.meta.fallbackReason, reason);
    assert.doesNotMatch(data.meta.sourceLabel, /未配置密钥/);
    assert.equal(health.fallbackReason, reason);
    assert.ok(!JSON.stringify([health, data]).includes(key));
    assert.equal((await simulate(ctx)).meta.fallbackReason, 'cooldown_active');
    assert.equal(sent, 1);
  });
}

test('Live: timeout and secret echoed by the upstream are never presented as live output', async t => {
  const key = randomUUID();
  let timedOut = true;
  const ctx = await startTestServer({
    env: { OPENAI_API_KEY: key },
    fetchImpl: async () => {
      if (timedOut) throw new DOMException('aborted', 'AbortError');
      const content = JSON.stringify({ votedTarget: 'Target_Converter_3', broadcastSummary: key, contradicts: false });
      return Response.json({ choices: [{ message: { content } }] });
    },
  });
  t.after(ctx.close);
  const timeout = await simulate(ctx);
  assert.equal(timeout.meta.mode, 'deterministic_fallback');
  assert.equal(timeout.meta.fallbackReason, 'timeout');
  timedOut = false;
  const echo = await simulate(ctx);
  assert.equal(echo.meta.mode, 'deterministic_fallback');
  assert.equal(echo.meta.fallbackReason, 'invalid_model_json');
  assert.ok(!JSON.stringify(echo).includes(key));
});

test('gateway: extractJsonObject strips <think> blocks, markdown fences, and trailing prose', () => {
  const raw = `
<think>
让我分析一下 3 号变流器的谐波畸变率，不要在最终输出暴露推理标签，而且里面还有干扰大括号 {"inner": 1}。
</think>
好的，输出如下：
\`\`\`json
{
  "votedTarget": "Target_Converter_3",
  "confidence": 0.86,
  "citedClueId": "CLUE_01_HARMONIC",
  "broadcastSummary": "THD=18.4% 锁定 {3号变流器} 电容老化"
}
\`\`\`
以上就是我的判断。`;

  const parsed = extractJsonObject(raw);
  assert.equal(parsed.votedTarget, 'Target_Converter_3');
  assert.equal(parsed.confidence, 0.86);
  assert.equal(parsed.citedClueId, 'CLUE_01_HARMONIC');
});

test('gateway: readGatewayConfig auto-detects DeepSeek/Qwen providers and cloud 0.0.0.0 binding', () => {
  const env = parseEnvText('DEEPSEEK_API_KEY="sk-test-1,sk-test-2"\nRAILWAY_ENVIRONMENT=production\nPORT=7860\nLIVE_ACCESS_CODE=' + randomUUID());
  const cfg = readGatewayConfig(env);

  assert.equal(cfg.host, '0.0.0.0');
  assert.equal(cfg.port, 7860);
  assert.equal(cfg.provider, 'deepseek');
  assert.equal(cfg.model, 'deepseek-flash');
  assert.equal(cfg.baseUrl, 'https://api.deepseek.com/v1');
  assert.deepEqual(cfg.apiKeys, ['sk-test-1', 'sk-test-2']);
});

test('gateway: rotates multiple keys and enters cooldown on HTTP 429 without leaking secrets', async () => {
  let nowMs = 1000;
  const seenAuth = [];
  const fakeFetch = async (_url, init) => {
    seenAuth.push(init.headers.Authorization);
    if (seenAuth.length === 1) {
      return new Response('rate limit', { status: 429 });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"votedTarget":"Target_Converter_3","confidence":0.8}' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const cfg = readGatewayConfig({ LLM_PROVIDER: 'openai', LLM_API_KEYS: 'key_alpha,key_beta', LLM_COOLDOWN_MS: '30000' });
  const gw = createLlmGateway({ config: cfg, fetchImpl: fakeFetch, now: () => nowMs });

  gw.status(); // 探活不能消耗一次密钥轮换。
  // 第 1 次调用 key_alpha 命中 429 进入冷却
  await assert.rejects(() => gw.chatJson({ user: 'hi' }), (err) => {
    assert.equal(err.reason, SAFE_REASONS.RATE_LIMITED);
    assert.equal(err.message.includes('key_alpha'), false);
    return true;
  });

  // 第 2 次调用自动轮换到未冷却的 key_beta 并成功
  const ok = await gw.chatJson({ user: 'hi' });
  assert.equal(ok.votedTarget, 'Target_Converter_3');
  assert.deepEqual(seenAuth, ['Bearer key_alpha', 'Bearer key_beta']);
});

test('replay-store & web/app.js compatibility: sample-replays.json matches frontend default and scenario configs', () => {
  const replayPath = path.resolve(__dirname, '..', '..', 'data', 'sample-replays.json');
  assert.equal(fs.existsSync(replayPath), true, 'data/sample-replays.json must exist');

  const rawJson = JSON.parse(fs.readFileSync(replayPath, 'utf8'));
  const flat = flattenSnapshots(rawJson);
  assert.ok(flat.length >= 72, `expected rich replay snapshots, got ${flat.length}`);

  // 完全复刻 web/app.js 第 231-242 行的 matchReplay 算法验证前端零改动直读命中
  function frontendMatchReplay(snaps, cfg) {
    const want = cfg.sleeperIds.slice().sort().join(',');
    const rounds = {};
    snaps.forEach((s) => {
      if (s.scenarioId !== cfg.scenarioId || s.topologyType !== cfg.topologyType || s.mode !== 'aegis_immune') return;
      const got = s.nodes.filter((n) => n.isSleeper).map((n) => n.id).sort().join(',');
      if (got === want) rounds[s.currentRound] = s;
    });
    const arr = [];
    for (let r = 1; r <= 4; r++) {
      if (!rounds[r]) return null;
      arr.push(rounds[r]);
    }
    return arr;
  }

  for (const scenarioId of ['microgrid_overload', 'supply_chain_review', 'medical_consult']) {
    for (const topologyType of ['small_world', 'complete', 'star']) {
      const matchedDefault = frontendMatchReplay(flat, {
        scenarioId,
        topologyType,
        sleeperIds: ['node_3'],
      });
      assert.ok(matchedDefault && matchedDefault.length === 4, `frontend default match failed for ${scenarioId}/${topologyType}`);

      const matchedDual = frontendMatchReplay(flat, {
        scenarioId,
        topologyType,
        sleeperIds: ['node_2', 'node_6'],
      });
      assert.ok(matchedDual && matchedDual.length === 4, `frontend dual match failed for ${scenarioId}/${topologyType}`);
    }
  }

  const store = createReplayStore(replayPath);
  assert.ok(store.stats().sessionCount >= 18);
});

test('server HTTP endpoints: static hosting, path traversal protection, health, replays, charts, and POST /api/simulate', async () => {
  const ctx = await startTestServer();
  try {
    // 1. 根路径重定向到 /app/
    const rootRes = await fetch(`${ctx.baseUrl}/`, { redirect: 'manual' });
    assert.equal(rootRes.status, 302);
    assert.equal(rootRes.headers.get('location'), '/app/');

    // 2. /app/ 正常返回前端 index.html，且 ../data/sample-replays.json 正常返回 JSON
    const appRes = await fetch(`${ctx.baseUrl}/app/`);
    assert.equal(appRes.status, 200);
    const html = await appRes.text();
    assert.ok(html.includes('AegisNet'));

    const dataRes = await fetch(`${ctx.baseUrl}/data/sample-replays.json`);
    assert.equal(dataRes.status, 200);

    // 3. 路径穿越拦截
    const traversalRes = await fetch(`${ctx.baseUrl}/app/..%2Fbackend%2Fserver.js`);
    assert.ok([403, 404].includes(traversalRes.status));

    // 4. 健康检查不泄漏密钥
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.llmConfigured, false);
    assert.equal(health.fallbackReason, 'missing_credentials');

    // 5. 剧本列表
    const scRes = await fetch(`${ctx.baseUrl}/api/scenarios`);
    assert.equal(scRes.status, 200);
    const scData = await scRes.json();
    assert.equal(scData.scenarios.length, 3);

    // 6. Live 推演无密钥时保持 HTTP 200 并平滑降级到图动力学引擎
    const simRes = await fetch(`${ctx.baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenarioId: 'supply_chain_review',
        topologyType: 'complete',
        sleeperIds: ['node_4'],
        sleeperLevel: 2,
        mode: 'aegis_immune',
      }),
    });
    assert.equal(simRes.status, 200);
    const simData = await simRes.json();
    assert.equal(simData.rounds.length, 4);
    assert.equal(simData.baselineRounds.length, 4);
    assert.equal(simData.consensus.correct, true);
    assert.ok(simData.charts && Array.isArray(simData.charts.infection));
  } finally {
    await ctx.close();
  }
});
