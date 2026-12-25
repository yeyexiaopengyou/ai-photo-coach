'use strict';

const { runSimulation } = require('../../graph-immune/engine');
const { getScoring } = require('../../scenarios');
const { aggregateExperiments } = require('../comparison');
const plan = require('./plan.json');

function matchesTask(task, snapshot) {
  if (!Array.isArray(snapshot?.nodes)) return false;
  const sleepers = snapshot.nodes.filter(n => n.isSleeper);
  return snapshot.scenarioId === task.scenarioId && snapshot.mode === task.mode &&
    snapshot.topologyType === task.topologyType &&
    sleepers.map(n => n.id).sort().join() === task.sleeperIds.slice().sort().join() &&
    sleepers.every(n => n.sleeperLevel === task.sleeperLevel);
}

function adaptResult(task, result) {
  // Only the requested primary rounds count. An opposite mode may be cached or synthetic.
  const snapshots = result?.rounds ?? result?.snapshots;
  const mode = result?.meta?.mode;
  let source = result?.source;
  if (mode === 'sample_replays' || source === 'replay') source = 'replay';
  else if (['deterministic_engine', 'deterministic_fallback'].includes(mode) ||
           result?.usedLiveLlm === false) source = 'simulation';
  else if (mode === 'live_llm' || result?.usedLiveLlm === true) source = 'live';
  if (!['simulation', 'live', 'replay'].includes(source)) return { failure: 'MISSING_SOURCE' };
  if (!Array.isArray(snapshots) || snapshots.length !== 4 ||
      !snapshots.every(s => matchesTask(task, s))) return { failure: 'CONFIG_MISMATCH' };
  const modelConfig = result.modelConfig ?? (source === 'simulation' ? 'graph-immune' :
    source === 'replay' ? 'sample-replays' : undefined);
  if (!modelConfig) return { failure: 'MISSING_MODEL_CONFIG' };
  return structuredClone({ source, snapshots, modelConfig, degradedRounds: result.degradedRounds ?? [] });
}

// Sequential by design. Running the CLI never loads credentials or requests a live model.
async function collectPlan(runExperiment = config => runSimulation(config, { useLlm: false }), { onRun } = {}) {
  const runs = [];
  for (const task of plan) {
    const { runId, pairId, version, sleeperLevel, scenarioId, mode, topologyType, sleeperIds } = task;
    const entry = { runId, pairId, version, sleeperLevel };
    const config = { scenarioId, mode, topologyType, sleeperIds: sleeperIds.slice(), sleeperLevel };
    try {
      const result = await runExperiment(config, structuredClone(task));
      Object.assign(entry, adaptResult(task, result));
    } catch {
      // Do not copy upstream errors or credentials into the ledger.
      entry.failure = 'RUNNER_ERROR';
    }
    runs.push(entry);
    if (onRun) await onRun(structuredClone(entry));
  }
  return { scenarioId: plan[0].scenarioId, runs };
}

function auditPlan(report) {
  const byId = new Map(report.ledger.map(row => [row.runId, row]));
  const differences = [];
  for (const task of plan) {
    const row = byId.get(task.runId);
    if (!row || row.status !== 'valid') {
      differences.push(task.runId + ' 未完成');
      continue;
    }
    for (const key of ['scenarioId', 'version', 'pairId', 'mode', 'topologyType', 'sleeperLevel']) {
      if (task[key] !== row[key]) differences.push(task.runId + ' ' + key);
    }
    if (task.sleeperIds.slice().sort().join() !== row.sleepers.join()) differences.push(task.runId + ' sleeperIds');
  }
  for (const id of byId.keys()) {
    if (!plan.some(task => task.runId === id)) differences.push(id + ' 不在计划中');
  }
  return differences;
}

function verifyReplayLibrary(library) {
  const groups = new Map();
  const seen = new Set();
  if (!Array.isArray(library.sessions) || library.sessionCount !== library.sessions.length ||
      !library.sessionCount) throw new TypeError('回放数量不一致');
  for (const session of library.sessions) {
    const { scenarioTag, sessionId, topologyTag, engineMode, level, sleepers, rounds } = session;
    if (!sessionId || seen.has(sessionId)) throw new TypeError('回放编号缺失或重复');
    seen.add(sessionId);
    const scoring = getScoring(scenarioTag);
    const task = { scenarioId: scenarioTag, topologyType: topologyTag, mode: engineMode,
      sleeperIds: sleepers, sleeperLevel: level };
    const entry = adaptResult(task, { source: 'replay', rounds, modelConfig: library.generatedBy });
    if (!groups.has(scenarioTag)) groups.set(scenarioTag, []);
    groups.get(scenarioTag).push({ ...entry, runId: sessionId, pairId: sessionId,
      sleeperLevel: level, version: scoring.version });
  }
  return Array.from(groups, ([id, runs]) => aggregateExperiments(runs, getScoring(id)));
}

module.exports = { collectPlan, adaptResult, auditPlan, verifyReplayLibrary };
