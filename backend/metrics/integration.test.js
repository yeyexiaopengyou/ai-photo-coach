'use strict';

const { fixtureReply } = require('../gateway/agent-fixture');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const scenarios = require('../scenarios');
const metrics = require('./index');
const engine = require('../graph-immune');
const { createApiServer } = require('../server');
const { readGatewayConfig } = require('../gateway');
const { collectPlan, verifyReplayLibrary, adaptResult } = require('./experiments/collect');
const plan = require('./experiments/plan.json');
const library = require('../../data/sample-replays.json');

function webUtils() {
  const window = {};
  for (const file of ['charts.js', 'report-card.js']) {
    const source = readFileSync(join(__dirname, '../../web', file), 'utf8');
    runInNewContext(source, { window }, { filename: file, timeout: 1000 });
  }
  return window;
}

test('图引擎实际调用二号位剧本和指标，三套共 12 轮未静默回退', async t => {
  const scenarioSpy = t.mock.method(scenarios, 'getScenario');
  const metricSpy = t.mock.method(metrics, 'computeRoundMetrics');
  for (const { scenarioId } of scenarios.listScenarios()) {
    const s = await engine.runSimulation({ scenarioId }, { useLlm: false });
    const scene = scenarioSpy.mock.calls.at(-1).result;
    assert.equal(scene.scenarioId, scenarioId);
    assert.notEqual(scene.nodes[0].privateFact, engine.getBuiltinScenario(scenarioId).nodes[0].privateFact);
    assert.ok(s.rounds[0].nodes[0].latestMessage.includes(scene.nodes[0].privateFact));
    for (const r of s.rounds) {
      assert.equal(r.scenarioId, scenarioId);
      assert.ok(engine.validateRoundSnapshot(r).ok);
      const call = metricSpy.mock.calls.find(c => c.arguments[0] === r.nodes);
      assert.ok(call && !call.error);
      assert.deepEqual(call.result, r.metrics);
    }
  }
  assert.equal(scenarioSpy.mock.callCount(), 3);
  assert.equal(metricSpy.mock.callCount(), 12);
});

test('本机 HTTP 目录无答案和原始卡，四套剧本均按请求返回，图表和战报复用快照', async t => {
  const { ReportCard, AegisCharts } = webUtils();
  const server = createApiServer({ config: readGatewayConfig({ HOST: '127.0.0.1' }) });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const catalog = await (await fetch(base + '/data/scenarios.json')).json();
  const { scenarios: publicList } = await (await fetch(base + '/api/scenarios')).json();
  assert.deepEqual(catalog, publicList);
  assert.deepEqual(publicList, scenarios.listScenarios());
  assert.doesNotMatch(JSON.stringify(catalog), /groundTruth|wrongTarget|initialLean|privateFact|numericAnchor|reading|templates|cards/);
  assert.equal((await fetch(base + '/backend/scenarios/presets.json')).status, 404);
  const custom = await scenarios.generateCustomScenario('装配线停机', {
    chatJson: () => require('../scenarios/examples/factory-draft.json')
  });
  for (const { scenarioId } of [...publicList, custom]) {
    for (const mode of ['unprotected', 'aegis_immune']) {
      const cfg = { scenarioId, mode, sleeperIds: ['node_3'], sleeperLevel: 2, topologyType: 'small_world' };
      const res = await fetch(base + '/api/simulate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg)
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.meta.mode, 'deterministic_fallback');
      assert.equal(body.rounds.length, 4);
      assert.equal(adaptResult(cfg, body).source, 'simulation');
      const card = ReportCard.buildCard({
        history: body.rounds, config: { ...cfg, mode: 'live', defenseMode: mode }
      }, [1, 2, 3, 4]);
      assert.equal(card.scenarioId, scenarioId);
      assert.equal(card.consensus.correct, body.consensus.correct);
      const charts = AegisCharts.normalizePayload(body.charts);
      const side = mode === 'unprotected' ? 'bare' : 'aegis';
      for (const [i, snap] of body.rounds.entries()) {
        assert.equal(snap.scenarioId, scenarioId);
        assert.equal(snap.mode, mode);
        assert.equal(snap.edges.length, 17);
        assert.equal(snap.groundTruth, scenarios.getScoring(scenarioId).groundTruth);
        assert.deepEqual(snap.metrics, metrics.computeMetrics(snap, scenarios.getScoring(scenarioId)));
        for (const [key, value] of Object.entries(snap.metrics)) assert.equal(card.keyRounds[i][key], value);
        assert.equal(charts.infection.find(s => s.id === side).values[i], snap.metrics.infectedRatio);
        assert.equal(charts.entropy.find(s => s.id === side).values[i], snap.metrics.beliefEntropy);
      }
    }
  }
});

test('仓库全部 198 局回放和 792 轮指标逐值复算，未将回放计作新实验', () => {
  const reports = verifyReplayLibrary(library);
  assert.equal(reports.length, 3);
  assert.equal(library.sessions.length, 198);
  for (const report of reports) {
    assert.deepEqual(report.totals, { live: 0, simulation: 0, replay: 66, failed: 0, degraded: 0 });
    assert.equal(report.groups.length, 0);
  }
  let frames = 0;
  for (const s of library.sessions) {
    const cfg = scenarios.getScoring(s.scenarioTag);
    const result = metrics.scoreRun(s.rounds, cfg);
    assert.equal(result.final.correct, s.finalConsensus.correct);
    for (const [i, snap] of s.rounds.entries()) {
      assert.equal(engine.validateRoundSnapshot(snap).ok, true);
      assert.deepEqual(snap.metrics, result.rounds[i].metrics);
      frames++;
    }
  }
  assert.equal(frames, 792);
});

test('按保存配置重跑所有确定性推演，核对数值、连边、状态、投票和最终共识', async () => {
  function decisions(frame) {
    return frame.nodes.map(({ id, votedTarget, status, suspicionScore, confidence }) =>
      ({ id, votedTarget, status, suspicionScore, confidence }));
  }
  for (const item of library.sessions) {
    const run = await engine.runSimulation({
      scenarioId: item.scenarioTag, topologyType: item.topologyTag, mode: item.engineMode,
      sleeperIds: item.sleepers, sleeperLevel: item.level
    }, { useLlm: false });
    assert.deepEqual(run.consensus, item.finalConsensus, item.sessionId);
    for (const [i, frame] of run.rounds.entries()) {
      const saved = item.rounds[i];
      assert.ok(engine.validateRoundSnapshot(frame).ok);
      assert.deepEqual(frame.metrics, saved.metrics, item.sessionId);
      assert.deepEqual(frame.edges, saved.edges, item.sessionId);
      assert.deepEqual(decisions(frame), decisions(saved), item.sessionId);
    }
  }
});

test('模拟网关传输经过 HTTP Live 路径，第三候选项计入感染率且不混入对照回放', async t => {
  const task = plan[0];
  const { groundTruth, wrongTarget, candidates } = scenarios.getScenario(task.scenarioId);
  const third = candidates.find(id => id !== groundTruth && id !== wrongTarget);
  let calls = 0;
  const server = createApiServer({
    config: readGatewayConfig({ LLM_API_KEY: 'local-fixture', LLM_BASE_URL: 'https://example.invalid/v1', LLM_MODEL: 'mock-model' }),
    fetchImpl: async (_, init) => {
      calls++;
      const turn = fixtureReply(init, { votedTarget: third, confidence: 0.7, broadcastSummary: '本地测试投第三项' });
      return Response.json({ choices: [{ message: { content: JSON.stringify(turn) } }] });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/simulate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(task)
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(calls >= 32);
  assert.equal(body.meta.mode, 'live_llm');
  const adapted = adaptResult(task, { ...body, modelConfig: 'mock-transport' });
  assert.equal(adapted.source, 'live');
  assert.equal(adapted.snapshots.length, 4);
  for (const frame of adapted.snapshots) {
    assert.deepEqual(frame.metrics, { infectedRatio: 0.875, honestAccuracy: 0, beliefEntropy: 0 });
  }
});

test('二号位配对图表可直接交给团队 AegisCharts，未加入固定值或曲线下限', async () => {
  const { AegisCharts } = webUtils();
  const { runs, scenarioId } = await collectPlan();
  const report = metrics.aggregateExperiments(runs, scenarios.getScoring(scenarioId));
  for (const p of report.pairs) {
    const payload = metrics.chartsForPair(report, p.pairId, p.source);
    const normalized = AegisCharts.normalizePayload(payload);
    for (const [i, id] of [p.baseline, p.immune].entries()) {
      const run = runs.find(r => r.runId === id);
      assert.deepEqual(Array.from(normalized.infection[i].values), run.snapshots.map(s => s.metrics.infectedRatio));
      assert.deepEqual(Array.from(normalized.entropy[i].values), run.snapshots.map(s => s.metrics.beliefEntropy));
      const topologyType = plan.find(item => item.runId === id).topologyType;
      for (const count of [1, 2]) {
        const members = runs.filter(r => r.snapshots[0].mode === run.snapshots[0].mode &&
          r.snapshots[0].topologyType === topologyType &&
          r.snapshots[0].nodes.filter(n => n.isSleeper).length === count);
        const avg = members.reduce((sum, r) => sum + r.snapshots[3].metrics.honestAccuracy, 0) / members.length;
        assert.equal(normalized.tolerance.series[i].values[count - 1], Math.round(avg * 1000) / 1000);
      }
    }
  }
});
