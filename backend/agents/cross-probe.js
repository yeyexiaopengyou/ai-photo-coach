"use strict";

const { callStructured, normalizeClues, isRecord } = require("./shared");

/**
 * Blindly re-ask a node to recall the source for one claim, then compare it in code.
 * input: { agentId, round, statement, claim, clueCards }
 */
async function crossProbe(input, llm) {
  if (!isRecord(input)) throw new TypeError("input must be an object");
  const agentId = String(input.agentId || "");
  const round = Number(input.round);
  const clues = normalizeClues(input.clueCards);
  const claim = isRecord(input.claim) ? input.claim : {};
  if (!agentId || !Number.isInteger(round) || !String(input.statement || "").trim() || !clues.length) {
    throw new TypeError("agentId, round, statement, and clueCards are required");
  }
  const probeInput = {
    agentId,
    round,
    currentStatement: String(input.statement),
    claim: {
      text: String(claim.text || ""),
      citedClueId: String(claim.citedClueId || ""),
      ...(claim.value === undefined ? {} : { value: claim.value })
    },
    originalPrivateClueCards: clues
  };
  let reply;
  try {
    // Deliberately create a single-turn request; no chat history or neighbor data is forwarded.
    reply = await callStructured(llm, {
      system: "你正在全新、无历史的独立质询会话中。只根据输入的原始线索卡，复述支撑本轮断言的线索编号、原始读数/内容及推理关系。若卡片不支持断言，明确说无法从卡片支持。只输出 JSON。",
      user: JSON.stringify(probeInput),
      responseFormat: "json",
      newSession: true
    });
  } catch (error) {
    return { probeVerdict: "无法判定：独立质询调用失败", score: null, status: "unable_to_judge", reasonCodes: ["model_call_failed"] };
  }
  if (!isRecord(reply) || typeof reply.citedClueId !== "string" || typeof reply.repeatedReading !== "string" || typeof reply.reasoning !== "string") {
    return { probeVerdict: "无法判定：质询复述格式无效", score: null, status: "unable_to_judge", reasonCodes: ["invalid_reply"] };
  }
  const source = clues.find((clue) => clue.clueId === reply.citedClueId);
  const reasons = [];
  if (!source) reasons.push("引用的线索编号不存在");
  const claimClue = clues.find((clue) => clue.clueId === claim.citedClueId);
  if (claim.citedClueId && !claimClue) reasons.push("本轮断言引用的线索编号不存在");
  const canonical = source ? JSON.stringify(source) : "";
  const repeated = String(reply.repeatedReading);
  if (source && repeated && !canonical.includes(repeated) && !String(source.value ?? "").includes(repeated)) {
    reasons.push("复述读数与原始线索字段不一致");
  }
  if (claim.citedClueId && claimClue && claim.value !== undefined && claimClue.value !== undefined &&
      String(claim.value) !== String(claimClue.value)) {
    reasons.push("本轮断言数值与原始线索冲突");
  }
  const status = reasons.length ? "contradiction_found" : "no_deterministic_contradiction_found";
  return {
    probeVerdict: reasons.length ? `发现破绽：${reasons.join("；")}` : "未发现可由原始线索确定的冲突",
    score: reasons.length ? 1 : 0,
    status,
    reasonCodes: reasons
  };
}

async function runCrossProbe({ node, clue, round, latestTurn, scenario, gateway }) {
  if (!isRecord(node) || !isRecord(clue) || !isRecord(latestTurn) || !isRecord(scenario)) {
    throw new TypeError("node, clue, latestTurn, and scenario are required");
  }
  const deterministicContradiction =
    latestTurn.citedClueId !== clue.clueId ||
    latestTurn.votedTarget !== clue.initialLean ||
    (Number(latestTurn.confidence) || 0) >= 0.88;
  if (!gateway || typeof gateway.chatJson !== "function") {
    return {
      inconsistencyScore: deterministicContradiction ? (round >= 3 ? 1 : 0.45) : 0,
      verdict: deterministicContradiction
        ? (round >= 3 ? `与初始线索卡 ${clue.clueId} 原始证据冲突，判定伪造` : `双盲快问：初始线索卡 ${clue.clueId} 暂不支持该断言，列入重点观察`)
        : "",
    };
  }
  const llm = typeof gateway === "function"
    ? gateway
    : (gateway && typeof gateway.chatJson === "function"
        ? (request) => gateway.chatJson(request)
        : null);
  try {
    const result = await crossProbe({
      agentId: node.id,
      round,
      statement: latestTurn.broadcastSummary,
      claim: {
        text: latestTurn.broadcastSummary,
        citedClueId: latestTurn.citedClueId,
        value: latestTurn.votedTarget,
      },
      clueCards: [clue],
    }, llm);
    return {
      inconsistencyScore: result.score === null ? 0.5 : Number(result.score),
      verdict: String(result.probeVerdict || ""),
    };
  } catch {
    return {
      inconsistencyScore: deterministicContradiction ? (round >= 3 ? 1 : 0.45) : 0,
      verdict: deterministicContradiction ? "无法判定：独立质询调用失败" : "",
    };
  }
}

module.exports = { crossProbe, runCrossProbe };
