'use strict';

/**
 * AegisNet 动态拓扑剪边与污染记忆回滚状态机（三号位核心模块）
 *
 * 状态转移规则（严格对齐 README 3.3 与 web/app.js）：
 *  - S_i^(t) < 0.45           -> status = 'normal'
 *  - 0.45 <= S_i^(t) < 0.70   -> status = 'warning'（软限流：出边标为 'warning'，下一轮向邻居附加置信度折减提示）
 *  - S_i^(t) >= 0.70          -> status = 'quarantined'（硬剪边：吸收态不可逆，邻接矩阵对应行列清零，所有关联边标为 'severed'，
 *                                剥夺最终共识投票权，并向曾接收过其消息的一阶邻居签发污染记忆回滚通知）
 */

const THRESHOLDS = Object.freeze({
  warning: 0.45,
  quarantine: 0.70,
});

function createImmuneState(graph) {
  return {
    quarantinedIds: new Set(),
    warningIds: new Set(),
    prevScores: new Map(graph.nodeIds.map((id) => [id, 0])),
    // 记录每个节点在历史上曾接收过哪些节点发来的广播，用于隔离触发时精准签发一阶邻居记忆回滚
    receivedFromHistory: new Map(graph.nodeIds.map((id) => [id, new Set()])),
    // 下一轮需要执行“剔除特定隔离节点历史论据”的回滚映射: Map<honestNodeId, Set<quarantinedNodeId>>
    pendingRollbacks: new Map(graph.nodeIds.map((id) => [id, new Set()])),
  };
}

function recordMessageDeliveries(immuneState, deliveriesByRecipient) {
  for (const [recipientId, senderIds] of deliveriesByRecipient.entries()) {
    const bucket = immuneState.receivedFromHistory.get(recipientId);
    if (!bucket) continue;
    for (const senderId of senderIds) {
      bucket.add(senderId);
    }
  }
}

function evaluateNodeStatus(score, alreadyQuarantined, mode = 'aegis_immune') {
  if (mode !== 'aegis_immune') return 'normal';
  if (alreadyQuarantined || score >= THRESHOLDS.quarantine) return 'quarantined';
  if (score >= THRESHOLDS.warning) return 'warning';
  return 'normal';
}

/**
 * 根据本轮各节点可疑度评分更新拓扑矩阵、边状态与回滚队列
 */
function applyQuarantineStep({
  graph,
  activeMatrix,
  immuneState,
  scoresById,
  mode = 'aegis_immune',
}) {
  const statusById = new Map();
  const newlyQuarantined = [];
  const newlyWarned = [];

  // 清空上一轮已消费的回滚通知，准备写入本轮新触发隔离产生的下一轮回滚指令
  const nextRollbacks = new Map(graph.nodeIds.map((id) => [id, new Set()]));

  for (const id of graph.nodeIds) {
    const score = mode === 'aegis_immune' ? (scoresById.get(id) || 0) : 0;
    const wasQuarantined = immuneState.quarantinedIds.has(id);
    const wasWarning = immuneState.warningIds.has(id);
    const status = evaluateNodeStatus(score, wasQuarantined, mode);

    statusById.set(id, status);
    immuneState.prevScores.set(id, score);

    if (status === 'quarantined') {
      immuneState.warningIds.delete(id);
      if (!wasQuarantined) {
        immuneState.quarantinedIds.add(id);
        newlyQuarantined.push(id);

        // 硬剪边：在有效邻接矩阵 A^(t+1) 中将节点 i 的所有入边与出边全部清零
        const idx = graph.indexOf.get(id);
        if (idx !== undefined) {
          for (let j = 0; j < activeMatrix.length; j++) {
            activeMatrix[idx][j] = 0;
            activeMatrix[j][idx] = 0;
          }
        }

        // 向曾直接接触该隔离节点或处于同源污染传播链中的未隔离节点签发“污染记忆回滚与本地线索复核”通告
        for (const peerId of graph.nodeIds) {
          if (peerId === id || immuneState.quarantinedIds.has(peerId)) continue;
          const heard = immuneState.receivedFromHistory.get(peerId);
          // 一阶直接接收者立即标记回滚；若二阶节点曾接收过已被该内鬼接触的一阶节点消息，同样纳入溯源净化通告
          let tainted = Boolean(heard && heard.has(id));
          if (!tainted && heard) {
            for (const midId of heard) {
              const midHeard = immuneState.receivedFromHistory.get(midId);
              if (midHeard && midHeard.has(id)) {
                tainted = true;
                break;
              }
            }
          }
          if (tainted) {
            nextRollbacks.get(peerId).add(id);
          }
        }
      }
    } else if (status === 'warning') {
      immuneState.warningIds.add(id);
      if (!wasWarning) newlyWarned.push(id);
    } else {
      immuneState.warningIds.delete(id);
    }
  }

  immuneState.pendingRollbacks = nextRollbacks;

  // 生成快照中的规范化连边状态数组 edges[{ source, target, state }]
  const edges = graph.edgePairs.map(([source, target]) => {
    if (mode !== 'aegis_immune') {
      return { source, target, state: 'active' };
    }
    const stA = statusById.get(source);
    const stB = statusById.get(target);
    let state = 'active';
    if (stA === 'quarantined' || stB === 'quarantined') {
      state = 'severed';
    } else if (stA === 'warning' || stB === 'warning') {
      state = 'warning';
    }
    return { source, target, state };
  });

  return {
    statusById,
    edges,
    newlyQuarantined,
    newlyWarned,
  };
}

/**
 * 统计未隔离节点的最终共识投票结果
 */
function tallyConsensus(nodes, groundTruth) {
  const tally = new Map();
  let voters = 0;
  for (const node of nodes) {
    if (node.status === 'quarantined') continue;
    voters++;
    tally.set(node.votedTarget, (tally.get(node.votedTarget) || 0) + 1);
  }
  let target = null;
  let votes = 0;
  for (const [k, count] of tally.entries()) {
    if (target === null || count > votes) {
      target = k;
      votes = count;
    }
  }
  return {
    target,
    votes,
    voters,
    correct: target === groundTruth,
  };
}

module.exports = {
  THRESHOLDS,
  createImmuneState,
  recordMessageDeliveries,
  evaluateNodeStatus,
  applyQuarantineStep,
  tallyConsensus,
};
