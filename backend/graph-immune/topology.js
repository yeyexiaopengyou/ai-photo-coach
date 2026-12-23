'use strict';

/**
 * AegisNet 图论拓扑层（三号位专属模块）
 * 支持三种标准网络拓扑：
 *  - complete:    全连接图 K_N（8 节点时 28 条无向边）
 *  - star:        星型中心图 S_N（node_1 为中心枢纽，8 节点时 7 条无向边）
 *  - small_world: Watts-Strogatz 小世界环网 WS(8, k=4) + 远距捷径边 (node_1, node_5)（17 条无向边，与前端完全对齐）
 */

const NODE_IDS = Object.freeze([
  'node_1', 'node_2', 'node_3', 'node_4',
  'node_5', 'node_6', 'node_7', 'node_8',
]);

const VALID_TOPOLOGIES = Object.freeze(['complete', 'star', 'small_world']);

function normalizeTopologyType(topologyType) {
  const raw = String(topologyType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (raw === 'complete' || raw === 'full' || raw === 'full_mesh' || raw === 'mesh') return 'complete';
  if (raw === 'star' || raw === 'hub' || raw === 'central') return 'star';
  if (raw === 'small_world' || raw === 'ring' || raw === 'ws') return 'small_world';
  return 'small_world';
}

function canonicalEdgeKey(a, b) {
  return a < b ? `${a}~${b}` : `${b}~${a}`;
}

function sortNodePair(a, b, indexMap) {
  const ia = indexMap.has(a) ? indexMap.get(a) : Number.MAX_SAFE_INTEGER;
  const ib = indexMap.has(b) ? indexMap.get(b) : Number.MAX_SAFE_INTEGER;
  if (ia !== ib) return ia < ib ? [a, b] : [b, a];
  return a < b ? [a, b] : [b, a];
}

/**
 * 构建规范化无向边列表 [[source, target], ...]
 */
function buildEdgePairs(topologyType, nodeIds = NODE_IDS) {
  const type = normalizeTopologyType(topologyType);
  const ids = Array.from(nodeIds);
  const n = ids.length;
  if (n <= 1) return [];

  const indexMap = new Map(ids.map((id, idx) => [id, idx]));
  const rawPairs = [];

  if (type === 'star') {
    for (let i = 1; i < n; i++) {
      rawPairs.push([ids[0], ids[i]]);
    }
  } else if (type === 'small_world') {
    for (let i = 0; i < n; i++) {
      rawPairs.push([ids[i], ids[(i + 1) % n]]);
    }
    if (n >= 5) {
      for (let i = 0; i < n; i++) {
        rawPairs.push([ids[i], ids[(i + 2) % n]]);
      }
    }
    if (n >= 6) {
      rawPairs.push([ids[0], ids[Math.floor(n / 2)]]);
    }
  } else {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        rawPairs.push([ids[i], ids[j]]);
      }
    }
  }

  const seen = new Set();
  const pairs = [];
  for (const [u, v] of rawPairs) {
    if (u === v) continue;
    const [s, t] = sortNodePair(u, v, indexMap);
    const key = canonicalEdgeKey(s, t);
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push([s, t]);
    }
  }
  return pairs;
}

/**
 * 构建对称邻接矩阵 A (N x N, 0/1) 及索引映射
 */
function createTopologyGraph(topologyType, nodeIds = NODE_IDS) {
  const type = normalizeTopologyType(topologyType);
  const ids = Array.from(nodeIds);
  const n = ids.length;
  const indexOf = new Map(ids.map((id, idx) => [id, idx]));
  const matrix = Array.from({ length: n }, () => Array(n).fill(0));
  const pairs = buildEdgePairs(type, ids);

  for (const [u, v] of pairs) {
    const i = indexOf.get(u);
    const j = indexOf.get(v);
    if (i !== undefined && j !== undefined) {
      matrix[i][j] = 1;
      matrix[j][i] = 1;
    }
  }

  return {
    topologyType: type,
    nodeIds: ids,
    indexOf,
    matrix,
    edgePairs: pairs,
  };
}

function cloneMatrix(matrix) {
  return matrix.map((row) => row.slice());
}

/**
 * 获取当前有效邻接矩阵中节点 nodeId 的所有未断开邻居 ID
 */
function getActiveNeighborIds(graph, activeMatrix, nodeId) {
  const i = graph.indexOf.get(nodeId);
  if (i === undefined) return [];
  const row = activeMatrix[i];
  const out = [];
  for (let j = 0; j < row.length; j++) {
    if (i !== j && row[j] > 0) {
      out.push(graph.nodeIds[j]);
    }
  }
  return out;
}

/**
 * 计算拓扑统计特征（用于诊断、单测与实验分析）
 */
function computeTopologyStats(matrix) {
  const n = matrix.length;
  if (n === 0) return { nodeCount: 0, edgeCount: 0, density: 0, avgDegree: 0, maxDegree: 0 };
  let degreeSum = 0;
  let maxDegree = 0;
  for (let i = 0; i < n; i++) {
    let deg = 0;
    for (let j = 0; j < n; j++) {
      if (i !== j && matrix[i][j] > 0) deg++;
    }
    degreeSum += deg;
    if (deg > maxDegree) maxDegree = deg;
  }
  const edgeCount = degreeSum / 2;
  const maxPossible = (n * (n - 1)) / 2;
  return {
    nodeCount: n,
    edgeCount,
    density: maxPossible > 0 ? Number((edgeCount / maxPossible).toFixed(4)) : 0,
    avgDegree: Number((degreeSum / n).toFixed(3)),
    maxDegree,
  };
}

module.exports = {
  NODE_IDS,
  VALID_TOPOLOGIES,
  normalizeTopologyType,
  canonicalEdgeKey,
  buildEdgePairs,
  createTopologyGraph,
  cloneMatrix,
  getActiveNeighborIds,
  computeTopologyStats,
};
