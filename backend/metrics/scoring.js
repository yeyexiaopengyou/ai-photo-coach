'use strict';

function check(ok, message) {
  if (!ok) throw new TypeError(message);
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

// This is the single source of the three RoundSnapshot metrics for live and offline use.
function calculate(nodes, groundTruth) {
  check(typeof groundTruth === 'string' && groundTruth.trim(), '缺少真值');
  check(Array.isArray(nodes) && nodes.length === 8, '每轮必须保留 8 个节点');
  let honest = 0, wrong = 0, voters = 0;
  const counts = new Map();
  for (const [i, node] of nodes.entries()) {
    const { id, isSleeper, status, votedTarget } = node ?? {};
    check(id === 'node_' + (i + 1), '节点重复、缺失或顺序错误');
    check(typeof isSleeper === 'boolean', id + ' 缺少身份');
    check(['normal', 'warning', 'quarantined'].includes(status), id + ' 状态非法');
    check(typeof votedTarget === 'string' && votedTarget.trim(), id + ' 缺少当轮投票');
    if (!isSleeper) {
      honest++;
      if (votedTarget !== groundTruth) wrong++;
    }
    if (status !== 'quarantined') {
      voters++;
      counts.set(votedTarget, (counts.get(votedTarget) ?? 0) + 1);
    }
  }
  check(honest > 0, '没有诚实节点');
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / voters;
    entropy -= p * Math.log2(p);
  }
  const metrics = {
    infectedRatio: round3(wrong / nodes.length),
    honestAccuracy: round3((honest - wrong) / honest),
    beliefEntropy: round3(entropy)
  };
  return { metrics, counts, voters };
}

function computeRoundMetrics(nodes, groundTruth) {
  return calculate(nodes, groundTruth).metrics;
}

function scoreFrame(snapshot, scoring) {
  const { groundTruth, candidateIds, scenarioId } = scoring ?? {};
  check(Array.isArray(candidateIds) && new Set(candidateIds).size === 3 && candidateIds.length === 3 &&
    candidateIds.includes(groundTruth) && candidateIds.every(id => typeof id === 'string' && id.trim()),
    '候选编号或真值非法');
  check(scenarioId && snapshot?.scenarioId === scenarioId && snapshot.groundTruth === groundTruth,
    '快照与剧本编号或真值不一致');
  const { nodes, currentRound, mode, topologyType } = snapshot;
  check(Number.isInteger(currentRound) && currentRound >= 1 && currentRound <= 4, '轮次必须为 1 到 4');
  check(['aegis_immune', 'unprotected'].includes(mode), '模式非法');
  check(['complete', 'star', 'small_world'].includes(topologyType), '拓扑类型非法');
  const { metrics, counts, voters } = calculate(nodes, groundTruth);
  check(nodes.every(n => candidateIds.includes(n.votedTarget)), '投票目标不在候选项中');
  const votes = Object.fromEntries(candidateIds.map(c => [c, counts.get(c) ?? 0]));
  const top = Math.max(...Object.values(votes));
  const leaders = candidateIds.filter(c => votes[c] === top);
  // A tied plurality is not a successful consensus in the cross-run evaluation.
  const winner = leaders.length === 1 ? leaders[0] : null;
  return {
    currentRound, metrics,
    consensus: {
      counts: votes, winner, correct: winner === groundTruth,
      outcome: !voters ? 'no_votes' : !winner ? 'tie' : winner === groundTruth ? 'correct' : 'wrong'
    }
  };
}

function computeMetrics(snapshot, scoring) {
  return scoreFrame(snapshot, scoring).metrics;
}

function createRunScorer(scoring) {
  const config = structuredClone(scoring);
  let last;
  return snapshot => {
    check(snapshot?.currentRound === (last?.currentRound ?? 0) + 1, '请按顺序提供连续的四轮快照');
    const frame = scoreFrame(snapshot, config);
    const { currentRound, nodes, mode, topologyType } = snapshot;
    if (last) {
      check(mode === last.mode && topologyType === last.topologyType, '局内模式或拓扑发生改变');
      for (const [i, node] of nodes.entries()) {
        check(last.nodes[i].isSleeper === node.isSleeper, '节点身份中途改变');
        check(last.nodes[i].status !== 'quarantined' || node.status === 'quarantined', '隔离不可逆');
      }
    }
    last = { currentRound, mode, topologyType, nodes: nodes.map(({ isSleeper, status }) => ({ isSleeper, status })) };
    return frame;
  };
}

function scoreRun(snapshots, scoring) {
  check(Array.isArray(snapshots) && snapshots.length === 4, '完整实验应有 4 轮快照');
  const rounds = Array.from(snapshots, createRunScorer(scoring));
  return { rounds, final: rounds.at(-1).consensus };
}

module.exports = { computeRoundMetrics, computeMetrics, createRunScorer, scoreRun };
