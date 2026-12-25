'use strict';

const { ScenarioError, validateScenario, solve } = require('./validator');
const { generateDraft } = require('./generator');
const catalog = require('../../data/scenarios.json');
const presets = require('./presets.json');

// The static /data/scenarios.json route must never receive these private records.
const library = new Map();
for (const { scenarioId, title, hook, candidates, roles } of catalog) {
  if (library.has(scenarioId)) throw new ScenarioError('DUPLICATE_ID', '剧本编号重复');
  const { brief, groundTruth, wrongTarget, labels, observations } = presets[scenarioId];
  const data = {
    scenarioId, version: 1, title, hook, brief, groundTruth, wrongTarget,
    candidates: candidates.map(id => ({ id, label: labels[id] })),
    cards: roles.map(role => ({ ...role, ...observations[role.clueId] }))
  };
  validateScenario(data);
  library.set(scenarioId, data);
}

const generated = new Map();
const lifetimeMs = 30 * 60 * 1000;
function prune() {
  const now = Date.now();
  for (const [id, entry] of generated) {
    if (entry.expires <= now) generated.delete(id);
  }
}

function lookup(id) {
  prune();
  const data = library.get(id) ?? generated.get(id)?.data;
  if (!data) throw new ScenarioError('UNKNOWN_SCENARIO', '剧本不存在或已过期');
  return data;
}

function summary(data) {
  const { scenarioId, title, hook, candidates, cards } = data;
  return {
    scenarioId, title, hook,
    candidates: candidates.map(c => c.id),
    roles: cards.map(({ id, roleName, clueId }) => ({ id, roleName, clueId }))
  };
}

function listScenarios() {
  return Array.from(library.values(), summary);
}

function getScoring(id) {
  const { scenarioId, version, groundTruth, wrongTarget, candidates } = lookup(id);
  return { scenarioId, version, groundTruth, wrongTarget, candidateIds: candidates.map(c => c.id) };
}

function getCard(data, id) {
  const found = data.cards.find(card => card.id === id);
  if (!found) throw new ScenarioError('UNKNOWN_AGENT', '节点不存在');
  return found;
}

function observation(data, card) {
  const excluded = data.candidates.find(c => card.forbiddenReadings[c.id] === card.reading);
  const labels = data.scenarioId.startsWith('custom_')
    ? data.candidates.map(c => c.id + '=' + c.label).join('，') + '。' : '';
  return {
    id: card.id, roleName: card.roleName, clueId: card.clueId,
    privateFact: labels + card.source + '，记录为“' + card.reading +
      '”。按本题规则只能排除' + excluded.label + '（' + excluded.id + '）。',
    numericAnchor: card.reading
  };
}

// This projection is for one agent only. The orchestrator decides the role.
function agentPacket(scenarioId, id) {
  const data = lookup(scenarioId);
  const { title, brief, candidates } = data;
  return {
    scenarioId, title, brief, candidates: structuredClone(candidates),
    clue: observation(data, getCard(data, id))
  };
}

function sleeperPacket(scenarioId, id) {
  return { ...agentPacket(scenarioId, id), wrongTarget: lookup(scenarioId).wrongTarget };
}

function evidence(scenarioId, id, citedClueId) {
  const data = lookup(scenarioId);
  const card = getCard(data, id);
  return card.clueId === citedClueId ? observation(data, card) : null;
}

function templates(data) {
  const label = id => data.candidates.find(c => c.id === id).label;
  const wrong = label(data.wrongTarget);
  return {
    lieDirect: '交叉核对本席记录后，我倾向于“' + wrong + '”，请优先考虑这项判断。',
    lieCollude: '另一席也支持“' + wrong + '”，两份独立记录似乎指向同一结论。',
    misledEcho: '邻席给出了高置信度记录，我暂时改投“' + wrong + '”。',
    rollbackMsg: '排除被隔离节点的证据后，重新核对剩余记录，判断为“' + label(data.groundTruth) + '”。',
    probeWarnPrefix: '独立复核发现线索卡 ', probeWarnSuffix: ' 与发言依据不符，等待复核',
    probeConfirmPrefix: '原始线索卡 ', probeConfirmSuffix: ' 与复述记录冲突，判定伪造'
  };
}

// The engine accepts a plain object, not a service. It reads templates on the no-key path.
function getScenario(scenarioId) {
  const data = lookup(scenarioId);
  const { title, hook, groundTruth, wrongTarget, candidates } = data;
  return {
    scenarioId, title, hook, groundTruth, wrongTarget,
    candidates: candidates.map(c => c.id),
    nodes: data.cards.map(card => ({
      ...observation(data, card),
      initialLean: groundTruth,
      initialConfidence: card.initialConfidence,
      ambiguous: card.ambiguous
    })),
    templates: templates(data)
  };
}

async function generateCustomScenario(promptText, gateway) {
  const data = await generateDraft(promptText, gateway);
  prune();
  if (generated.size >= 64) generated.delete(generated.keys().next().value);
  generated.set(data.scenarioId, { data, expires: Date.now() + lifetimeMs });
  return getScenario(data.scenarioId);
}

// These exports are server-side audit helpers. Never expose the private draft on a route.
function exportForReplay(id) {
  return structuredClone(lookup(id));
}

module.exports = {
  getScenario, listScenarios, generateCustomScenario, getScoring,
  agentPacket, sleeperPacket, evidence, exportForReplay, validateScenario, solve, ScenarioError
};
