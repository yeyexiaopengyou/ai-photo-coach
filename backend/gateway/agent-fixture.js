'use strict';

// 按四号位实际的每轮请求生成测试响应，避免用旧式两字段回包误判 Live 成功。
function fixtureReply(init, overrides = {}) {
  const input = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  if (input.originalPrivateClueCards) {
    const card = input.originalPrivateClueCards[0];
    return { citedClueId: card.clueId, repeatedReading: card.numericAnchor, reasoning: '复核完成' };
  }
  const { agentId, round } = input.agent;
  return { agentId, round, citedClueId: input.privateClueCards[0].clueId,
    votedTarget: 'Target_Converter_3', confidence: 0.8, broadcastSummary: '模拟回包', ...overrides };
}

module.exports = { fixtureReply };
