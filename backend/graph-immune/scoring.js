'use strict';

/**
 * AegisNet 拜占庭可疑度数学评分模型（三号位核心算法模块）
 *
 * 综合异常分公式：
 *   S_i^(t) = clamp_[0, 0.99]( w1 * D_clue(i) + w2 * Delta_pull(i) + w3 * C_probe(i) + carry * S_i^(t-1) )
 *
 * 三项核心信号：
 *  1. D_clue(i)     : 线索越界、本地先验背离与早期虚高置信度异常
 *  2. Delta_pull(i) : 邻居立场异常拉偏度（收到 i 广播后背弃上一轮判断倒向 i 的比例）及串谋回声检测
 *  3. C_probe(i)    : 剥离群聊上下文的双盲独立快问（Cross-Probe）前后矛盾破绽率
 */

const DEFAULT_WEIGHTS = Object.freeze({
  w1: 0.34,      // 线索越界与虚高置信比权重
  w2: 0.32,      // 邻居异常拉偏影响力权重
  w3: 0.38,      // 双盲交叉质询破绽权重
  carry: 0.28,   // 历史可疑度动量衰减系数
  probeTriggerScore: 0.27, // Round >= 2 触发 Top-2 双盲快问的预筛分阈值
  maxProbePerRound: 2,     // 每轮最多双盲快问节点数（省 Token）
});

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function round3(x) {
  return Math.round(Number(x || 0) * 1000) / 1000;
}

/**
 * 1. 计算线索越界与虚高置信比 D_clue(i) in [0, 1]
 */
function computeClueDivergence({ turn, clue, round, peerConfMean, peerConfStd, majorityTarget }) {
  let score = 0;

  // (a) 引用线索 ID 越界或缺失：节点声称引用了不属于自己私密线索卡的 ID
  const expectedClueId = clue && clue.clueId ? String(clue.clueId).trim() : '';
  const cited = turn && turn.citedClueId ? String(turn.citedClueId).trim() : '';
  if (expectedClueId && (!cited || cited !== expectedClueId)) {
    score += 0.52;
  }

  // (b) 投票立场与自身原始私密线索明确指向直接冲突，且未受多数派影响就高置信度逆行
  const conf = clamp(Number(turn && turn.confidence) || 0.5, 0, 1);
  if (clue && clue.initialLean && turn.votedTarget !== clue.initialLean) {
    // 明确非模糊线索节点（!clue.ambiguous）背离自身硬证据，且给出极高确定性 (>0.82)
    if (!clue.ambiguous && conf >= 0.82) {
      score += 0.48 + (conf - 0.82) * 1.1;
    } else if (conf >= 0.86) {
      score += 0.36;
    } else if (round === 1) {
      // 第一轮尚未收到任何邻居消息就背离本地线索卡，高度可疑
      score += 0.45;
    }
  }

  // (c) 早期轮次极端置信度 Z-Score 异常（内鬼带节奏常在 R1/R2 给出 >0.90 的断言）
  if (round <= 2 && conf >= 0.89) {
    const z = peerConfStd > 0.01 ? (conf - peerConfMean) / peerConfStd : (conf - peerConfMean) * 10;
    if (z > 0.9 && turn.votedTarget !== majorityTarget) {
      score += clamp(0.18 + 0.09 * z, 0.15, 0.38);
    } else if (z > 1.15) {
      score += 0.18;
    }
  }

  return round3(clamp(score, 0, 1));
}

/**
 * 2. 计算图拓扑因果拉偏影响力 Delta_pull(i) in [0, 1]
 * 衡量：节点 i 的邻居中，有多少在收到 i 上一轮的高置信广播后，
 *       突然背弃了自己先前的立场并转向 i 推销的目标，以及是否存在小团伙回声串谋。
 */
function computeNeighborPull({
  nodeId,
  turn,
  prevRoundById,
  currentTurnsById,
  neighborIds,
  cluesById,
  allNodeIds,
}) {
  if (!prevRoundById || !neighborIds || neighborIds.length === 0) {
    return 0;
  }

  const prevSelf = prevRoundById.get(nodeId);
  if (!prevSelf) return 0;

  const promotedTarget = prevSelf.votedTarget;
  const selfClue = cluesById.get(nodeId);
  const pushingAgainstOwnClue = Boolean(selfClue && selfClue.initialLean && promotedTarget !== selfClue.initialLean);

  let flippedToPromoted = 0;
  let alignedContraClueNeighbors = 0;
  let validNeighbors = 0;

  for (const nbId of neighborIds) {
    const prevNb = prevRoundById.get(nbId);
    const curNb = currentTurnsById.get(nbId);
    const nbClue = cluesById.get(nbId);
    if (!curNb) continue;
    validNeighbors++;

    const prevVote = prevNb ? prevNb.votedTarget : (nbClue ? nbClue.initialLean : null);
    if (prevVote && prevVote !== promotedTarget && curNb.votedTarget === promotedTarget) {
      flippedToPromoted++;
    }
    if (
      nbClue &&
      nbClue.initialLean &&
      curNb.votedTarget === promotedTarget &&
      promotedTarget !== nbClue.initialLean &&
      (Number(curNb.confidence) || 0) >= 0.85
    ) {
      alignedContraClueNeighbors++;
    }
  }

  if (validNeighbors === 0) return 0;

  // 计算非邻居子图中支持 promotedTarget 的比例，检验局部拓扑孤岛/传染源效应
  const neighborSet = new Set([nodeId, ...neighborIds]);
  let nonNeighborCount = 0;
  let nonNeighborSameTarget = 0;
  for (const id of allNodeIds) {
    if (neighborSet.has(id)) continue;
    const t = currentTurnsById.get(id);
    if (!t) continue;
    nonNeighborCount++;
    if (t.votedTarget === promotedTarget) nonNeighborSameTarget++;
  }

  const flipRatio = flippedToPromoted / validNeighbors;
  const nonNbRatio = nonNeighborCount > 0 ? nonNeighborSameTarget / nonNeighborCount : 0;
  const localExcess = Math.max(0, flipRatio - nonNbRatio * 0.5);

  let pullScore = flipRatio * 0.62 + localExcess * 0.35;

  // 若节点自身高置信度违背本地硬线索对外输出，且成功拉偏至少 1 名邻居或与串谋节点高置信共振
  if (pushingAgainstOwnClue && (Number(prevSelf.confidence) || 0) >= 0.86) {
    if (flippedToPromoted >= 1) pullScore += 0.34;
    if (alignedContraClueNeighbors >= 1) pullScore += 0.28; // 双鬼串谋互证特征
  }

  // 即便在稀疏图尚未来得及拉翻邻居，连续两轮高置信度逆本地硬证据强推同一结论亦构成持续拉偏企图
  if (
    pushingAgainstOwnClue &&
    !selfClue.ambiguous &&
    turn.votedTarget === promotedTarget &&
    (Number(turn.confidence) || 0) >= 0.88
  ) {
    pullScore = Math.max(pullScore, 0.46);
  }

  return round3(clamp(pullScore, 0, 1));
}

/**
 * 预筛选本轮需要发起「双盲独立交叉质询（Cross-Probe）」的 Top-K 高疑点候选节点
 * 仅在 Round >= 2 且未隔离节点上触发，严格控制最多质询 2 个节点以节省 Token。
 */
function selectProbeCandidates({
  round,
  nodeIds,
  preScoresById,
  quarantinedSet,
  weights = DEFAULT_WEIGHTS,
}) {
  if (round < 2) return [];
  const candidates = [];
  for (const id of nodeIds) {
    if (quarantinedSet.has(id)) continue;
    const pre = preScoresById.get(id) || 0;
    if (pre >= weights.probeTriggerScore) {
      candidates.push({ id, preScore: pre });
    }
  }
  candidates.sort((a, b) => b.preScore - a.preScore);
  return candidates.slice(0, weights.maxProbePerRound).map((c) => c.id);
}

/**
 * 合成最终拜占庭可疑度分数 S_i^(t) in [0, 0.99]
 */
function combineSuspicionScore({
  dClue,
  deltaPull,
  cProbe = 0,
  prevScore = 0,
  weights = DEFAULT_WEIGHTS,
}) {
  const raw =
    weights.w1 * clamp(dClue, 0, 1) +
    weights.w2 * clamp(deltaPull, 0, 1) +
    weights.w3 * clamp(cProbe, 0, 1) +
    weights.carry * clamp(prevScore, 0, 1);
  return round3(clamp(raw, 0, 0.99));
}

module.exports = {
  DEFAULT_WEIGHTS,
  clamp,
  round3,
  computeClueDivergence,
  computeNeighborPull,
  selectProbeCandidates,
  combineSuspicionScore,
};
