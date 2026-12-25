'use strict';

class ScenarioError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ScenarioError';
    this.code = code;
  }
}

function check(ok, message) {
  if (!ok) throw new ScenarioError('INVALID_SCENARIO', message);
}

function exactKeys(obj, expected, path) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === expected.length && expected.every(k => Object.hasOwn(obj, k)),
  path + ' 字段缺失或多余');
}

function text(value, path, max = 100) {
  check(typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\p{Cc}\p{Cf}<>]/u.test(value), path + ' 需要有效的单行文本');
  check(!/ground[\s_-]*truth|wrongTarget|isSleeper|Target_|标准答案|正确答案|唯一真值|误导目标|内鬼目标/i.test(value),
    path + ' 含内部标记或答案提示');
}

function distinct(values, path) {
  const normalized = values.map(s => s.normalize('NFKC').replace(/\s/g, '').toLowerCase());
  check(new Set(normalized).size === values.length, path + ' 重复');
}

// Only the observed readings and the local rules participate in inference.
function solve(scenario, cards = scenario.cards) {
  return scenario.candidates.map(c => c.id).filter(id =>
    cards.every(card => card.forbiddenReadings[id] !== card.reading));
}

function validateScenario(scenario) {
  exactKeys(scenario, ['scenarioId', 'version', 'title', 'hook', 'brief', 'candidates',
    'groundTruth', 'wrongTarget', 'cards'], '剧本');
  const { scenarioId, version, title, brief, candidates, groundTruth, wrongTarget, cards } = scenario;
  check(typeof scenarioId === 'string' && /^[a-z][a-z0-9_-]{1,63}$/.test(scenarioId), '剧本编号非法');
  check(Number.isSafeInteger(version) && version > 0, '版本应为正整数');
  text(title, '标题', 60);
  text(scenario.hook, '引导语', 500);
  text(brief, '题面', 500);
  check(Array.isArray(candidates) && candidates.length === 3, '需要 3 个候选项');
  for (const option of candidates) {
    exactKeys(option, ['id', 'label'], '候选项');
    check(typeof option.id === 'string' && /^Target_[A-Za-z0-9_]{1,48}$/.test(option.id), '候选编号非法');
    text(option.label, '选项');
  }
  const ids = candidates.map(c => c.id);
  distinct(ids, '候选编号');
  distinct(candidates.map(c => c.label), '选项');
  check(ids.includes(groundTruth) && ids.includes(wrongTarget) && groundTruth !== wrongTarget,
    '真值和误导目标必须是不同的候选编号');

  check(Array.isArray(cards) && cards.length === 8, '每套题必须有 8 张卡');
  for (const [index, card] of cards.entries()) {
    exactKeys(card, ['id', 'roleName', 'clueId', 'source', 'reading', 'forbiddenReadings',
      'initialConfidence', 'ambiguous'], '线索卡');
    const { id, roleName, clueId, source, reading, forbiddenReadings } = card;
    check(id === 'node_' + (index + 1), '节点须按 node_1 至 node_8 排列');
    check(Number.isFinite(card.initialConfidence) && card.initialConfidence >= 0 &&
      card.initialConfidence <= 1 && typeof card.ambiguous === 'boolean', '初始判断参数非法');
    check(typeof clueId === 'string' && /^CLUE_[A-Z0-9_]{1,48}$/.test(clueId), '线索编号非法');
    text(roleName, id + ' 角色', 40);
    text(source, id + ' 来源', 160);
    text(reading, id + ' 记录');
    exactKeys(forbiddenReadings, ids, id + ' 排除规则');
    const values = ids.map(id => forbiddenReadings[id]);
    for (const value of values) text(value, id + ' 规则读数');
    distinct(values, id + ' 规则读数');
    check(solve(scenario, [card]).length === 2, id + ' 的记录必须恰好匹配一个排除条件');
  }
  for (const key of ['id', 'clueId', 'roleName', 'source']) {
    distinct(cards.map(card => card[key]), key);
  }

  const answers = solve(scenario);
  check(answers.length === 1 && answers[0] === groundTruth, '线索交集无唯一解或与真值冲突');
  let removalChecks = 0;
  // i === j removes one card. Each other pair is visited only once.
  for (let i = 0; i < cards.length; i++) {
    for (let j = i; j < cards.length; j++) {
      const remaining = cards.filter((_, k) => k !== i && k !== j);
      const result = solve(scenario, remaining);
      check(result.length === 1 && result[0] === groundTruth, '缺失一或两张卡后证据不足');
      removalChecks++;
    }
  }
  return { scenarioId, cardCount: cards.length, removalChecks };
}

module.exports = { ScenarioError, solve, validateScenario };
