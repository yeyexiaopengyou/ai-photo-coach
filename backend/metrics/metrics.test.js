'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getScoring } = require('../scenarios');
const { normalizeSimConfig, computeBuiltinMetrics } = require('../graph-immune');
const { computeRoundMetrics, computeMetrics, createRunScorer, scoreRun,
  aggregateExperiments, chartsForPair } = require('./index');
const { collectPlan, auditPlan, adaptResult, verifyReplayLibrary } = require('./experiments/collect');
const plan = require('./experiments/plan.json');
const config = getScoring('microgrid_overload');
const { groundTruth: A, wrongTarget: B } = config;
const C = config.candidateIds.find(c => c !== A && c !== B);
const letters = { A, B, C };

function snapshot(votes, currentRound = 1, isolated = []) {
  return {
    scenarioId: config.scenarioId, groundTruth: A, currentRound, mode: 'aegis_immune', topologyType: 'complete',
    nodes: Array.from(votes, (letter, i) => ({
      id: 'node_' + (i + 1), isSleeper: i === 0, votedTarget: letters[letter],
      status: isolated.includes(i + 1) ? 'quarantined' : 'normal'
    }))
  };
}

for (const [name, votes, isolated, infectedRatio, honestAccuracy, beliefEntropy, outcome] of [
  ['六对一错', 'BAAAAAAB', [], 0.125, 0.857, 0.811, 'correct'],
  ['内鬼隔离后全员正确', 'BAAAAAAA', [1], 0, 1, 0, 'correct'],
  ['全员一致但全错', 'BBBBBBBB', [], 0.875, 0, 0, 'wrong'],
  ['跨局评估不把平票记为成功', 'BAAAABBB', [], 0.375, 0.571, 1, 'tie'],
  ['第三选项错误也算感染', 'BAAAABCC', [], 0.375, 0.571, 1.5, 'correct'],
  ['无投票权时熵为数值 0', 'BAAAAAAA', [1,2,3,4,5,6,7,8], 0, 1, 0, 'no_votes']
]) {
  test('手算复核 · ' + name, () => {
    const data = snapshot(votes, 1, isolated);
    const { metrics, consensus } = createRunScorer(config)(data);
    assert.deepEqual(metrics, { infectedRatio, honestAccuracy, beliefEntropy });
    assert.deepEqual(computeRoundMetrics(data.nodes, A), metrics);
    assert.deepEqual(computeMetrics(data, config), metrics);
    assert.equal(consensus.outcome, outcome);
    assert.equal(consensus.correct, outcome === 'correct');
  });
}

test('无隔离时穷举 6561 种投票组合，核对三项指标、最高票和团队计算', () => {
  const rounded = n => Math.round(n * 1000) / 1000;
  for (let i = 0; i < 3 ** 8; i++) {
    const digits = i.toString(3).padStart(8, '0');
    const data = snapshot(Array.from(digits, d => 'ABC'[d]).join(''));
    const counts = ['0','1','2'].map(d => digits.split(d).length - 1);
    const entropy = 3 - counts.reduce((sum, n) => sum + (n ? n * Math.log2(n) : 0), 0) / 8;
    const correct = counts[0] - Number(digits[0] === '0');
    const { metrics, consensus } = createRunScorer(config)(data);
    assert.deepEqual(metrics, computeBuiltinMetrics(data.nodes, A));
    assert.equal(metrics.beliefEntropy, rounded(entropy));
    assert.equal(metrics.infectedRatio, (7 - correct) / 8);
    assert.equal(metrics.honestAccuracy, rounded(correct / 7));
    const [first, second] = counts.toSorted((a, b) => b - a);
    assert.equal(consensus.winner, first === second ? null : [A,B,C][counts.indexOf(first)]);
  }
});

test('误隔离后仍用当轮立场计算准确率，熵和表决排除隔离者', () => {
  const run = [snapshot('BBAAAAAA'), snapshot('BBAAAAAA', 2),
    snapshot('BCAAAAAA', 3, [2]), snapshot('BAAAAAAA', 4, [2])];
  run[2].nodes[0].status = 'warning';
  const copy = structuredClone(run);
  const result = scoreRun(run, config);
  assert.equal(result.rounds[2].metrics.honestAccuracy, 0.857);
  assert.equal(result.rounds[3].metrics.honestAccuracy, 1);
  assert.equal(result.rounds[2].metrics.infectedRatio, 0.125);
  assert.equal(result.rounds[3].metrics.infectedRatio, 0);
  assert.equal(result.final.counts[A], 6);
  assert.equal(result.final.counts[B], 1);
  assert.deepEqual(run, copy);
  assert.deepEqual(result, scoreRun(run, config));
});

test('异常快照拒绝且可以原轮重交', () => {
  const score = createRunScorer(config);
  for (const mutate of [
    data => { delete data.groundTruth; },
    data => { data.scenarioId = 'unknown'; },
    data => { data.nodes.pop(); },
    data => { data.nodes[0].id = 'node_2'; },
    data => { data.nodes[0].votedTarget = 'unknown'; },
    data => { delete data.nodes[0].isSleeper; },
    data => { data.nodes[1].status = 'active'; },
    data => { data.mode = 'baseline'; },
    data => { data.nodes.forEach(node => { node.isSleeper = true; }); }
  ]) {
    const data = snapshot('BAAAAAAA');
    mutate(data);
    assert.throws(() => score(data), TypeError);
  }
  score(snapshot('BAAAAAAA'));
  assert.throws(() => score(snapshot('BAAAAAAA', 3)), /连续/);
  const changed = snapshot('BAAAAAAA', 2);
  changed.nodes[1].isSleeper = true;
  assert.throws(() => score(changed), /身份/);
  assert.throws(() => score({ ...snapshot('BAAAAAAA', 2), topologyType: 'star' }), /拓扑/);
  score(snapshot('BAAAAAAA', 2, [1]));
  assert.throws(() => score(snapshot('BAAAAAAA', 3)), /隔离/);
  assert.throws(() => scoreRun([], config), /4 轮/);
});

test('16 局原始配置可直接交给团队，含 8 对与 12 个分组', async () => {
  for (const task of plan) {
    const { scenarioId, mode, topologyType, sleeperLevel, sleeperIds } = task;
    assert.deepEqual(normalizeSimConfig(task), { scenarioId, mode, topologyType, sleeperLevel, sleeperIds });
  }
  const { runs } = await collectPlan();
  const report = aggregateExperiments(runs, config);
  assert.deepEqual(auditPlan(report), []);
  assert.deepEqual(report.totals, { live: 0, simulation: 16, failed: 0, replay: 0, degraded: 0 });
  assert.equal(report.pairs.length, 8);
  assert.ok(report.pairs.every(p => p.status === 'matched'));
  assert.equal(report.groups.length, 12);
  for (const row of report.ledger) {
    assert.equal(row.initialEdges.length, { complete: 28, star: 7, small_world: 17 }[row.topologyType]);
  }
  assert.ok(report.groups.every(g => g.curves.length === 4 && g.consensusAccuracy === g.correct / g.total));
  assert.deepEqual(report, aggregateExperiments(runs, config));
});

test('错位段位、错误剧本、模式或内鬼名单均不能作为计划命中', async () => {
  const { runs } = await collectPlan();
  const row = runs[0];
  for (const patch of [{ sleeperLevel: 1 }, { mode: 'aegis_immune' }, { sleeperIds: ['node_3'] },
    { scenarioId: 'custom_unknown' }, { topologyType: 'star' }]) {
    assert.equal(adaptResult({ ...plan[0], ...patch }, row).failure, 'CONFIG_MISMATCH');
  }
  assert.equal(adaptResult(plan[0], { ...row, meta: { mode: 'sample_replays' } }).source, 'replay');
});

test('归档只读取主推演，实时、回放、降级、异常分开记录', async () => {
  const original = await collectPlan();
  const seen = [];
  const { runs } = await collectPlan(async (_, task) => {
    const row = original.runs.find(r => r.runId === task.runId);
    if (task.runId === 'P01-B') throw new Error('secret');
    if (task.runId === 'P02-B') return {};
    if (task.runId === 'P03-I') return { ...row, source: 'replay' };
    if (task.pairId === 'P04') return {
      rounds: row.snapshots, meta: { mode: 'live_llm' }, modelConfig: 'test-only', degradedRounds: [2],
      baselineRounds: original.runs[0].snapshots
    };
    return row;
  }, { onRun: row => seen.push(row.runId) });
  const report = aggregateExperiments(runs, config);
  assert.deepEqual(seen, plan.map(p => p.runId));
  assert.deepEqual(report.totals, { live: 2, simulation: 11, replay: 1, failed: 2, degraded: 2 });
  assert.doesNotMatch(JSON.stringify(report), /secret/);
  assert.equal(report.pairs.find(p => p.source === 'live').status, 'matched');
  assert.throws(() => chartsForPair(report, 'P04', 'live'), /缺少/);
});

test('复算时拒绝缺边、重复实验、错误指标和配置错配', async () => {
  const { runs } = await collectPlan();
  const [a, b, c, d, e] = runs;
  assert.throws(() => aggregateExperiments([a,a], config), /重复/);
  b.modelConfig = 'other';
  c.snapshots[2].edges.pop();
  d.snapshots[1].metrics.beliefEntropy = 8;
  e.snapshots[0].nodes[0].sleeperLevel = 1;
  const report = aggregateExperiments(runs, config);
  assert.equal(report.totals.failed, 3);
  assert.deepEqual(report.pairs[0].mismatches, ['modelConfig']);
  assert.equal(report.pairs[0].correctDelta, undefined);
  assert.equal(auditPlan(report).length, 3);
  assert.throws(() => verifyReplayLibrary({ sessionCount: 3, sessions: [] }), /回放数量/);
});
