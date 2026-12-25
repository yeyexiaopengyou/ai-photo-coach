'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  getScenario, listScenarios, agentPacket, sleeperPacket, evidence,
  exportForReplay, validateScenario, solve, generateCustomScenario
} = require('./index');
const { getBuiltinScenario } = require('../graph-immune/scenarios-fallback');
const { createLlmGateway, readGatewayConfig } = require('../gateway');
const draft = require('./examples/factory-draft.json');

const catalog = listScenarios();
const first = 'microgrid_overload';

test('三套预置题对齐团队候选、岗位、线索及推演参数', () => {
  assert.deepEqual(catalog.map(s => s.scenarioId), [first, 'supply_chain_review', 'medical_consult']);
  assert.deepEqual(catalog, require('../../data/scenarios.json'));
  for (const { scenarioId } of catalog) {
    const actual = getScenario(scenarioId);
    const expected = getBuiltinScenario(scenarioId);
    for (const key of ['scenarioId', 'title', 'hook', 'groundTruth', 'wrongTarget']) {
      assert.equal(actual[key], expected[key]);
    }
    assert.deepEqual(actual.candidates.slice().sort(), expected.candidates.slice().sort());
    assert.equal(actual.nodes.length, 8);
    for (const [i, n] of actual.nodes.entries()) {
      for (const key of ['id', 'roleName', 'clueId', 'initialLean', 'initialConfidence', 'ambiguous']) {
        assert.equal(n[key], expected.nodes[i][key]);
      }
      assert.ok(n.privateFact.includes(n.numericAnchor));
    }
    for (const key of Object.keys(expected.templates)) assert.ok(actual.templates[key]);
  }
});

test('24 张卡均保留两个选项，独立枚举 108 种缺失组合', () => {
  let checks = 0;
  for (const { scenarioId } of catalog) {
    const data = exportForReplay(scenarioId);
    assert.equal(validateScenario(data).removalChecks, 36);
    assert.deepEqual(solve(data), [data.groundTruth]);
    for (const c of data.cards) assert.equal(solve(data, [c]).length, 2);
    for (let mask = 1; mask < 256; mask++) {
      const cards = data.cards.filter((_, i) => !(mask & (1 << i)));
      if (cards.length < 6) continue;
      const excluded = new Set(cards.map(c => Object.keys(c.forbiddenReadings)
        .find(k => c.forbiddenReadings[k] === c.reading)));
      assert.equal(excluded.size, 2);
      assert.ok(!excluded.has(data.groundTruth));
      checks++;
    }
  }
  assert.equal(checks, 108);
});

test('诚实包不带答案、先验和其他卡，168 次跨节点线索请求全部拒绝', () => {
  let count = 0;
  for (const { scenarioId } of catalog) {
    const scene = getScenario(scenarioId);
    for (const { id, clueId } of scene.nodes) {
      const p = agentPacket(scenarioId, id);
      const json = JSON.stringify(p);
      assert.doesNotMatch(json, /groundTruth|wrongTarget|initialLean|templates|forbiddenReadings/);
      assert.deepEqual(evidence(scenarioId, id, clueId), p.clue);
      assert.deepEqual(sleeperPacket(scenarioId, id), { ...p, wrongTarget: scene.wrongTarget });
      for (const other of scene.nodes.filter(n => n.id !== id)) {
        assert.ok(!json.includes(other.clueId));
        assert.equal(evidence(scenarioId, id, other.clueId), null);
        count++;
      }
    }
  }
  assert.equal(count, 168);
});

test('取卡和导出的副本不能篡改后续结果，未知节点和场景均拒绝', () => {
  getScenario(first).nodes.pop();
  listScenarios()[0].roles.pop();
  exportForReplay(first).cards.pop();
  agentPacket(first, 'node_1').candidates.pop();
  assert.equal(getScenario(first).nodes.length, 8);
  assert.equal(agentPacket(first, 'node_1').candidates.length, 3);
  assert.throws(() => getScenario('unknown'), { code: 'UNKNOWN_SCENARIO' });
  assert.throws(() => agentPacket(first, 'node_0'), { code: 'UNKNOWN_AGENT' });
});

test('拒绝重复、缺项、非法先验、脆弱证据、答案外泄和真值冲突', () => {
  for (const mutate of [
    s => s.cards.pop(),
    s => { s.cards[0].clueId = s.cards[1].clueId; },
    s => { s.cards[0].id = 'node_2'; },
    s => { s.cards[0].initialConfidence = NaN; },
    s => { s.cards[0].reading = '不存在'; },
    s => { s.cards[0].source = '正确答案是 A'; },
    s => { s.cards[0].unexpected = true; },
    s => { s.groundTruth = s.wrongTarget; },
    s => { s.cards[0].reading = s.cards[0].forbiddenReadings[s.groundTruth]; },
    s => { for (const c of s.cards.slice(0, 2)) c.reading = c.forbiddenReadings.Target_Storage_BMS_5; }
  ]) {
    const data = exportForReplay(first);
    mutate(data);
    assert.throws(() => validateScenario(data), { code: 'INVALID_SCENARIO' });
  }
});

test('通过团队真实网关类和模拟传输生成独立场景，可按编号取回且不污染列表', async () => {
  let sent;
  const gateway = createLlmGateway({
    config: readGatewayConfig({ LLM_API_KEY: 'local-test', LLM_BASE_URL: 'https://example.invalid/v1', LLM_MODEL: 'mock-model' }),
    fetchImpl: async (_, init) => {
      sent = JSON.parse(init.body);
      return Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] });
    }
  });
  const scene = await generateCustomScenario('装配线停机', gateway);
  assert.equal(sent.max_tokens, 3000);
  assert.equal(JSON.parse(sent.messages[1].content).topic, '装配线停机');
  assert.match(scene.scenarioId, /^custom_/);
  assert.deepEqual(getScenario(scene.scenarioId), scene);
  assert.equal(scene.groundTruth, 'Target_B');
  assert.deepEqual(solve(exportForReplay(scene.scenarioId)), [scene.groundTruth]);
  assert.deepEqual(listScenarios(), catalog);
});

test('无效 JSON、重复角色、真值冲突各重试一次且不回传原请求', async () => {
  const bad = structuredClone(draft);
  bad.cards[0].roleName = bad.cards[1].roleName;
  for (const item of ['{', bad, { ...draft, groundTruth: 'A' }, { reason: 'invalid_model_json' }]) {
    let calls = 0;
    await generateCustomScenario('工厂停机', { chatJson({ system }) {
      if (++calls === 1) {
        if (item.reason) throw item;
        return item;
      }
      assert.match(system, /上一次未通过/);
      return draft;
    } });
    assert.equal(calls, 2);
  }
});

test('无密钥、未接入、超时、限流和空输入显式报错，服务异常不泄漏敏感细节', async () => {
  await assert.rejects(generateCustomScenario(' '), { code: 'INVALID_TOPIC' });
  await assert.rejects(generateCustomScenario('工厂'), { code: 'GATEWAY_UNAVAILABLE' });
  const gateway = createLlmGateway({ config: readGatewayConfig({}) });
  await assert.rejects(generateCustomScenario('工厂', gateway), { code: 'NO_KEY' });
  for (const [reason, code] of [['timeout','TIMEOUT'], ['auth_error','GATEWAY_UNAVAILABLE'],
    ['missing_credentials','NO_KEY'], ['rate_or_quota_limited','RATE_LIMITED']]) {
    let calls = 0;
    await assert.rejects(generateCustomScenario('工厂', { chatJson() {
      calls++;
      throw Object.assign(new Error('sensitive'), { reason });
    } }), err => err.code === code && !err.message.includes('sensitive'));
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(generateCustomScenario('工厂', { chatJson() { calls++; return {}; } }),
    { code: 'INVALID_GENERATION' });
  assert.equal(calls, 2);
});

test('过期场景不可再读取', async t => {
  const now = Date.now();
  const scene = await generateCustomScenario('装配线', { chatJson: () => draft });
  t.mock.method(Date, 'now', () => now + 31 * 60 * 1000);
  assert.throws(() => getScenario(scene.scenarioId), { code: 'UNKNOWN_SCENARIO' });
});
