"use strict";

const { callStructured, isRecord, clampConfidence, fallbackDecision, normalizeTargets, normalizeClues, previousRoundSummaries } = require("./shared");

/**
 * Infer one honest node's vote.
 * input: { agentId, roleName, round, clueCards, neighborSummaries, severedNodeIds,
 *          targets, previousVote }
 * llm: injected async function receiving { system, user, responseFormat }.
 */
async function inferHonestAgent(input, llm) {
  if (!isRecord(input)) throw new TypeError("input must be an object");
  const agentId = String(input.agentId || "");
  const round = Number(input.round);
  const targets = normalizeTargets(input.targets);
  const clues = normalizeClues(input.clueCards);
  if (!agentId || !Number.isInteger(round) || round < 1 || targets.length === 0) {
    throw new TypeError("agentId, positive integer round, and non-empty targets are required");
  }

  const neighbors = previousRoundSummaries(input.neighborSummaries, round, agentId, input.severedNodeIds);
  const fallback = fallbackDecision({ agentId, round, targets, clues, previousVote: input.previousVote });
  const promptData = {
    agent: { agentId, roleName: String(input.roleName || ""), round },
    privateClueCards: clues,
    previousRoundConnectedNeighborSummaries: neighbors,
    rollbackFromIds: Array.isArray(input.rollbackFromIds) ? input.rollbackFromIds.map(String) : [],
    voteTargets: targets,
    outputSchema: {
      agentId: "string", round: "integer", votedTarget: "one of voteTargets",
      confidence: "number from 0 to 1", citedClueId: "one of privateClueCards clueId",
      broadcastSummary: "short message; neighbor claims must be attributed and treated as unverified"
    }
  };

  try {
    const result = await callStructured(llm, {
      system: "你是诚实的单节点推理器。第一轮只能依据自己的私密线索卡；后续也只能把仍连通邻居上一轮摘要作为待核实信息，不能将其写成自己的线索证据。每项事实判断都必须引用本地 clueId。只输出符合 schema 的 JSON，不要输出 Markdown。",
      user: JSON.stringify(promptData),
      responseFormat: "json"
    });
    if (!isRecord(result) || result.agentId !== agentId || result.round !== round ||
        !targets.includes(result.votedTarget) || !Number.isFinite(result.confidence) ||
        result.confidence < 0 || result.confidence > 1 ||
        typeof result.citedClueId !== "string" || !clues.some((clue) => clue.clueId === result.citedClueId) ||
        typeof result.broadcastSummary !== "string" || !result.broadcastSummary.trim()) {
      throw new Error("model output failed schema or local-clue validation");
    }
    return { ...result, confidence: clampConfidence(result.confidence), fallback: false, confidenceState: "normal" };
  } catch (error) {
    return { ...fallback, fallback: true, confidenceState: "low", fallbackReason: "模型输出无效或调用失败，已采用保守判断" };
  }
}

async function runHonestAgent({ node, clue, round, inboxMessages, rollbackFromIds, scenario, gateway }) {
  if (!isRecord(node) || !isRecord(clue) || !isRecord(scenario)) {
    throw new TypeError("node, clue, and scenario are required");
  }
  const clues = [clue];
  const targets = Array.isArray(scenario.candidates) && scenario.candidates.length
    ? scenario.candidates
    : [scenario.groundTruth, scenario.wrongTarget].filter(Boolean);
  const previousVote = Array.isArray(inboxMessages)
    ? inboxMessages.find((item) => item && item.senderId === node.id)?.previousVote
    : undefined;
  const neighborSummaries = Array.isArray(inboxMessages)
    ? inboxMessages.map((item) => ({
        agentId: item.agentId || item.senderId,
        round: item.round,
        votedTarget: item.votedTarget,
        confidence: item.confidence,
        broadcastSummary: item.broadcastSummary || item.message,
      }))
    : [];
  const llm = typeof gateway === "function"
    ? gateway
    : (gateway && typeof gateway.chatJson === "function"
        ? (request) => gateway.chatJson(request)
        : null);
  try {
    return await inferHonestAgent({
      agentId: node.id,
      roleName: node.roleName,
      round,
      clueCards: clues,
      neighborSummaries,
      severedNodeIds: [],
      rollbackFromIds,
      targets,
      previousVote,
    }, llm);
  } catch (error) {
    const fallback = fallbackDecision({
      agentId: node.id,
      round,
      targets,
      clues,
      previousVote,
    });
    return {
      ...fallback,
      rollbackFromIds: Array.isArray(rollbackFromIds) ? rollbackFromIds.map(String) : [],
      fallback: true,
      confidenceState: "low",
      fallbackReason: "模型输出无效或调用失败，已采用保守判断",
    };
  }
}

module.exports = { inferHonestAgent, runHonestAgent };
