'use strict';

/**
 * 批量生成预置实录回放库 data/sample-replays.json
 * 覆盖全部 3 套标杆剧本 × 3 种网络拓扑 × 高频单内鬼与双内鬼串谋组合（含 aegis_immune 与 unprotected 基线对照）
 * 所有快照均通过真实图拓扑免疫评分与剪边状态机生成，并通过 validateRoundSnapshot 严格校验。
 */

const fs = require('node:fs');
const path = require('node:path');
const { runSimulation, validateRoundSnapshot } = require('./engine');

const SCENARIO_IDS = ['microgrid_overload', 'supply_chain_review', 'medical_consult'];
const TOPOLOGIES = ['small_world', 'complete', 'star'];

// 覆盖前端首屏默认 node_3、星型中心枢纽 node_1、其余常见单点策反及典型双鬼串谋对
const SLEEPER_PRESETS = [
  { sleeperIds: ['node_3'], sleeperLevel: 2 },
  { sleeperIds: ['node_1'], sleeperLevel: 2 },
  { sleeperIds: ['node_2'], sleeperLevel: 2 },
  { sleeperIds: ['node_4'], sleeperLevel: 2 },
  { sleeperIds: ['node_5'], sleeperLevel: 1 },
  { sleeperIds: ['node_6'], sleeperLevel: 2 },
  { sleeperIds: ['node_7'], sleeperLevel: 2 },
  { sleeperIds: ['node_8'], sleeperLevel: 2 },
  { sleeperIds: ['node_2', 'node_6'], sleeperLevel: 3 },
  { sleeperIds: ['node_3', 'node_7'], sleeperLevel: 3 },
  { sleeperIds: ['node_1', 'node_5'], sleeperLevel: 3 },
];

async function generateSampleReplays() {
  const sessions = [];

  for (const scenarioId of SCENARIO_IDS) {
    for (const topologyType of TOPOLOGIES) {
      for (const preset of SLEEPER_PRESETS) {
        for (const mode of ['aegis_immune', 'unprotected']) {
          const sim = await runSimulation(
            {
              scenarioId,
              topologyType,
              mode,
              sleeperIds: preset.sleeperIds,
              sleeperLevel: preset.sleeperLevel,
            },
            { useLlm: false }
          );

          for (const snap of sim.rounds) {
            const check = validateRoundSnapshot(snap);
            if (!check.ok) {
              throw new Error(`Invalid snapshot generated: ${check.errors.join('; ')}`);
            }
          }

          sessions.push({
            sessionId: `${scenarioId}__${topologyType}__${mode}__${preset.sleeperIds.join('+')}__lv${preset.sleeperLevel}`,
            scenarioTag: scenarioId,
            topologyTag: topologyType,
            engineMode: mode,
            sleepers: preset.sleeperIds,
            level: preset.sleeperLevel,
            finalConsensus: sim.consensus,
            rounds: sim.rounds,
          });
        }
      }
    }
  }

  const outPath = path.resolve(__dirname, '..', '..', 'data', 'sample-replays.json');
  const payload = {
    schemaVersion: '1.0.0',
    generatedBy: 'AegisNet Graph-Immune Engine',
    sessionCount: sessions.length,
    sessions,
  };

  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return { outPath, sessionCount: sessions.length, snapshotCount: sessions.length * 4 };
}

if (require.main === module) {
  generateSampleReplays()
    .then((res) => {
      console.log(`Generated ${res.sessionCount} sessions (${res.snapshotCount} snapshots) -> ${res.outPath}`);
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}

module.exports = { generateSampleReplays };
