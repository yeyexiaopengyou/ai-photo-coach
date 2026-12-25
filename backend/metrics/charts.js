'use strict';

// Match AegisCharts.update. Only use measured points from the chosen source and configuration.
function chartsForPair(report, pairId, source) {
  const pairs = report.pairs.filter(p => p.status === 'matched' && p.source === source);
  const pair = pairs.find(p => p.pairId === pairId);
  if (!pair) throw new TypeError('未找到指定来源的完整对照组');
  const byId = new Map(report.ledger.map(row => [row.runId, row]));
  const primary = byId.get(pair.immune);
  const reference = pairs.filter(p => {
    const row = byId.get(p.immune);
    return row.modelConfig === primary.modelConfig && row.topologyType === primary.topologyType;
  });
  const series = [
    { side: 'baseline', id: 'bare', label: '无防护', color: '#ff5d73' },
    { side: 'immune', id: 'aegis', label: 'AegisNet 免疫', color: '#35e0a1' }
  ];
  function curve(metric) {
    return series.map(({ side, ...style }) => ({
      ...style, values: byId.get(pair[side]).rounds.map(r => r.metrics[metric])
    }));
  }
  function accuracy(side, count) {
    const rows = reference.map(p => byId.get(p[side])).filter(r =>
      r.sleepers.length === count && r.sleeperLevel === (count === 1 ? 2 : 3));
    if (!rows.length) throw new TypeError('容错对比缺少相同拓扑的单内鬼或双内鬼实测组');
    const value = rows.reduce((sum, row) => sum + row.rounds[3].metrics.honestAccuracy, 0) / rows.length;
    return Math.round(value * 1000) / 1000;
  }
  return {
    rounds: [1, 2, 3, 4], activeRound: 4,
    infection: curve('infectedRatio'),
    entropy: curve('beliefEntropy'),
    tolerance: {
      categories: ['1 内鬼潜伏', '2 内鬼串谋'],
      series: series.map(({ side, ...style }) => ({
        ...style, values: [accuracy(side, 1), accuracy(side, 2)]
      }))
    }
  };
}

module.exports = { chartsForPair };
