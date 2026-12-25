'use strict';

const { readFileSync } = require('node:fs');
const { getScoring } = require('../../scenarios');
const { aggregateExperiments, chartsForPair } = require('../index');
const { collectPlan, auditPlan, verifyReplayLibrary } = require('./collect');

function printSummary(report) {
  console.log(report.scenarioId, report.totals);
  if (report.groups.length) console.table(report.groups.map(g => ({
    '来源': g.source, '拓扑': g.topologyType, '模式': g.mode, '内鬼数': g.sleeperCount,
    '判对局数/有效局数': g.correct + '/' + g.total,
    '最终共识准确率': (g.consensusAccuracy * 100).toFixed(1) + '%'
  })));
  if (report.totals.replay) console.log('复核回放轮数', report.totals.replay * 4);
  if (report.pairs.length) console.log('有效配对', report.pairs.filter(p => p.status === 'matched').length);
  for (const p of report.pairs.filter(p => p.status !== 'matched')) console.warn(p);
  for (const r of report.ledger.filter(r => r.status === 'failed')) console.warn(r.runId, r.reason);
  if (report.planDifferences?.length) console.warn('计划差异', report.planDifferences);
}

async function main(args) {
  const [input] = args;
  if (!input || input === '--help') {
    console.log('node backend/metrics/experiments/report.js <文件.json|--demo|--replays> [--json] [--check-plan]');
    console.log('node backend/metrics/experiments/report.js --example');
    return;
  }
  const data = input === '--demo' || input === '--example' ? await collectPlan()
    : input === '--replays' ? require('../../../data/sample-replays.json')
      : JSON.parse(readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
  if (input === '--example') {
    console.log(JSON.stringify({ scenarioId: data.scenarioId, runs: data.runs.slice(0, 2) }, null, 2));
    return;
  }
  const reports = data.sessions ? verifyReplayLibrary(data)
    : [aggregateExperiments(data.runs, getScoring(data.scenarioId))];
  for (const report of reports) {
    if (args.includes('--check-plan')) report.planDifferences = auditPlan(report);
    if (report.totals.failed || report.pairs.some(p => p.status !== 'matched') ||
        report.planDifferences?.length) process.exitCode = 1;
    if (input === '--demo' && !process.exitCode) report.charts = chartsForPair(report, 'P07', 'simulation');
    if (!args.includes('--json')) printSummary(report);
  }
  if (args.includes('--json')) console.log(JSON.stringify(data.sessions ? reports : reports[0], null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
