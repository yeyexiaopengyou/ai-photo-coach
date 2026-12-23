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
  const env = parseEnvText('DEEPSEEK_API_KEY="sk-test-1,sk-test-2"\nRAILWAY_ENVIRONMENT=production\nPORT=7860');
  const cfg = readGatewayConfig(env);

  assert.equal(cfg.host, '0.0.0.0');
  assert.equal(cfg.port, 7860);
  assert.equal(cfg.provider, 'deepseek');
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

  const cfg = readGatewayConfig({ LLM_API_KEYS: 'key_alpha,key_beta', LLM_COOLDOWN_MS: '30000' });
  const gw = createLlmGateway({ config: cfg, fetchImpl: fakeFetch, now: () => nowMs });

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
