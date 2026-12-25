'use strict';

const { scoreRun } = require('./scoring');
const { buildEdgePairs } = require('../graph-immune/topology');
const { validateRoundSnapshot } = require('../graph-immune/engine');

const metrics = ['infectedRatio', 'honestAccuracy', 'beliefEntropy'];

function requireValue(ok, reason) {
  if (!ok) throw new TypeError(reason);
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function edgeList(edges) {
  requireValue(Array.isArray(edges) && edges.length > 0, '需要第一轮初始连边');
  const labels = edges.map(({ source, target }) => {
    requireValue([source, target].every(id => typeof id === 'string' && /^node_[1-8]$/.test(id)) &&
      source < target, '初始连边无效');
    return source + '>' + target;
  });
  requireValue(new Set(labels).size === labels.length, '初始连边重复');
  return labels.sort();
}

function compareMetrics(stored, calculated) {
  for (const key of metrics) {
    const a = stored?.[key], b = calculated[key];
    const equal = a === b || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.000500001);
    requireValue(equal, '回放指标复算不一致 ' + key);
  }
}

function review(run, scoring) {
  const { runId, pairId, source, snapshots, version, modelConfig, degradedRounds = [] } = run;
  requireValue(nonempty(pairId) && nonempty(modelConfig), '缺少配对编号或模型配置标识');
  requireValue(version === scoring.version, '剧本版本不符');
  requireValue(Array.isArray(degradedRounds) && degradedRounds.every(n => Number.isInteger(n) && n >= 1 && n <= 4)
    && new Set(degradedRounds).size === degradedRounds.length, '降级轮次非法');
  const { rounds, final } = scoreRun(snapshots, scoring);
  const { mode, topologyType, nodes, edges } = snapshots[0];
  const expected = buildEdgePairs(topologyType).map(pair => pair.join('>')).sort();
  const initialEdges = edgeList(run.initialEdges ?? edges);
  requireValue(initialEdges.join() === expected.join(), '初始连边与团队拓扑不符');
  const sleepers = nodes.filter(n => n.isSleeper).map(n => n.id).sort();
  requireValue(sleepers.length === 1 || sleepers.length === 2, '实验要求 1 或 2 名内鬼');
  requireValue([1, 2, 3].includes(run.sleeperLevel) && !(run.sleeperLevel === 3 && sleepers.length !== 2),
    '内鬼段位与数量不符');
  for (const [i, snapshot] of snapshots.entries()) {
    const check = validateRoundSnapshot(snapshot);
    requireValue(check.ok, '第 ' + (i + 1) + ' 轮快照不符合契约 ' + check.errors.join(', '));
    requireValue(snapshot.nodes.every(n => n.sleeperLevel === (n.isSleeper ? run.sleeperLevel : 0)),
      '节点段位和实验配置不一致');
    requireValue(edgeList(snapshot.edges).join() === expected.join(), '回放轮次的连边不完整');
    compareMetrics(snapshot.metrics, rounds[i].metrics);
  }
  return {
    runId, pairId, source, version, modelConfig, mode, topologyType,
    scenarioId: scoring.scenarioId, sleepers, sleeperLevel: run.sleeperLevel,
    initialEdges, degradedRounds,
    rounds, final, status: source === 'replay' ? 'replay' : 'valid'
  };
}

function average(numbers) {
  return numbers.reduce((a, b) => a + b, 0) / numbers.length;
}

function groupStats(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.source, row.mode, row.topologyType, row.sleepers.length, row.sleeperLevel, row.modelConfig]);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }
  return Array.from(grouped.values(), group => {
    const { source, mode, topologyType, sleepers, sleeperLevel, modelConfig } = group[0];
    const correct = group.filter(r => r.final.correct).length;
    const curves = [0, 1, 2, 3].map(i => {
      const points = group.map(r => r.rounds[i].metrics);
      return {
        currentRound: i + 1,
        ...Object.fromEntries(metrics.map(key => [key, average(points.map(p => p[key]))]))
      };
    });
    return {
      source, mode, topologyType, sleeperCount: sleepers.length, sleeperLevel, modelConfig,
      runIds: group.map(r => r.runId), correct, total: group.length,
      consensusAccuracy: correct / group.length, curves
    };
  });
}

function pairSummary(rows) {
  const pairs = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.source, row.pairId]);
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(row);
  }
  return Array.from(pairs.values(), pair => {
    const { source, pairId } = pair[0];
    const info = { source, pairId, runIds: pair.map(r => r.runId) };
    const baseline = pair.find(r => r.mode === 'unprotected');
    const immune = pair.find(r => r.mode === 'aegis_immune');
    if (pair.length !== 2 || !baseline || !immune) return { ...info, status: 'incomplete' };
    const mismatches = ['topologyType', 'sleepers', 'sleeperLevel', 'initialEdges', 'modelConfig']
      .filter(k => JSON.stringify(baseline[k]) !== JSON.stringify(immune[k]));
    if (mismatches.length) return { ...info, status: 'mismatch', mismatches };
    return {
      ...info, status: 'matched', baseline: baseline.runId, immune: immune.runId,
      correctDelta: Number(immune.final.correct) - Number(baseline.final.correct),
      accuracyDelta: immune.rounds[3].metrics.honestAccuracy - baseline.rounds[3].metrics.honestAccuracy
    };
  });
}

// Input is an experiment ledger, kept separate from RoundSnapshot. Replays are verified but never counted.
function aggregateExperiments(runs, scoring) {
  requireValue(Array.isArray(runs), '请提供实验数组');
  const ids = new Set();
  const ledger = runs.map(run => {
    requireValue(nonempty(run?.runId) && !ids.has(run.runId), '实验编号缺失或重复');
    ids.add(run.runId);
    const { runId, pairId, source } = run;
    try {
      requireValue(!run.failure, '推演失败 ' + run.failure);
      requireValue(['live', 'simulation', 'replay'].includes(source), '必须注明实验来源');
      return review(run, scoring);
    } catch (error) {
      return {
        runId, pairId, source, version: run.version, modelConfig: run.modelConfig,
        mode: run.snapshots?.[0]?.mode, topologyType: run.snapshots?.[0]?.topologyType,
        status: 'failed', reason: error.message
      };
    }
  });
  const valid = ledger.filter(row => row.status === 'valid');
  return {
    scenarioId: scoring.scenarioId, version: scoring.version,
    totals: {
      live: valid.filter(r => r.source === 'live').length,
      simulation: valid.filter(r => r.source === 'simulation').length,
      replay: ledger.filter(r => r.status === 'replay').length,
      failed: ledger.filter(r => r.status === 'failed').length,
      degraded: valid.filter(r => r.degradedRounds.length).length
    },
    groups: groupStats(valid),
    pairs: pairSummary(valid),
    ledger
  };
}

module.exports = { aggregateExperiments };
