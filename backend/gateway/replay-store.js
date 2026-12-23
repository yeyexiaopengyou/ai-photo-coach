'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROOT_DIR } = require('./config');
const {
  TOTAL_ROUNDS,
  normalizeSimConfig,
  validateRoundSnapshot,
} = require('../graph-immune/engine');

/**
 * 递归提取 JSON 结构中的全部 RoundSnapshot（与 web/app.js 的 flattenSnapshots 逻辑严格一致）
 */
function flattenSnapshots(json) {
  const out = [];
  (function walk(node) {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else if (node && typeof node === 'object') {
      if (Array.isArray(node.nodes) && node.currentRound != null && node.scenarioId) {
        out.push(node);
      } else {
        for (const k of Object.keys(node)) walk(node[k]);
      }
    }
  })(json);
  return out;
}

function buildReplayKey({ scenarioId, topologyType, mode, sleeperIds }) {
  const sortedIds = Array.from(sleeperIds || []).slice().sort().join(',');
  return `${scenarioId}|${topologyType}|${mode}|${sortedIds}`;
}

function createReplayStore(filePath = path.join(ROOT_DIR, 'data', 'sample-replays.json')) {
  let byExactKey = new Map();
  let loadedCount = 0;

  function reload() {
    byExactKey = new Map();
    loadedCount = 0;
    if (!fs.existsSync(filePath)) return;

    let raw;
    try {
      const text = fs.readFileSync(filePath, 'utf8').trim();
      if (!text) return;
      raw = JSON.parse(text);
    } catch {
      return;
    }

    const flat = flattenSnapshots(raw);
    const grouped = new Map();

    for (const snap of flat) {
      const check = validateRoundSnapshot(snap);
      if (!check.ok) continue;
      const sleeperIds = snap.nodes.filter((n) => n.isSleeper).map((n) => n.id);
      const key = buildReplayKey({
        scenarioId: snap.scenarioId,
        topologyType: snap.topologyType,
        mode: snap.mode,
        sleeperIds,
      });
      if (!grouped.has(key)) grouped.set(key, new Map());
      grouped.get(key).set(snap.currentRound, snap);
    }

    for (const [key, roundMap] of grouped.entries()) {
      const rounds = [];
      let complete = true;
      for (let r = 1; r <= TOTAL_ROUNDS; r++) {
        if (!roundMap.has(r)) {
          complete = false;
          break;
        }
        rounds.push(roundMap.get(r));
      }
      if (complete) {
        byExactKey.set(key, rounds);
        loadedCount++;
      }
    }
  }

  reload();

  function findRounds(rawConfig) {
    const cfg = normalizeSimConfig(rawConfig);
    const key = buildReplayKey(cfg);
    const found = byExactKey.get(key);
    return found ? structuredClone(found) : null;
  }

  function stats() {
    return {
      filePath,
      sessionCount: loadedCount,
    };
  }

  return {
    reload,
    findRounds,
    stats,
  };
}

module.exports = {
  flattenSnapshots,
  buildReplayKey,
  createReplayStore,
};
