"use strict";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clampConfidence(value) {
  return Math.max(0, Math.min(1, Number(value)));
}

function normalizeTargets(value) {
  return Array.isArray(value) ? [...new Set(value.filter((item) => typeof item === "string" && item.trim()))] : [];
}

function normalizeClues(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => isRecord(item) && typeof item.clueId === "string")
    .map((item) => ({ ...item, clueId: item.clueId }));
}

function normalizeNeighborSummaries(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => isRecord(item) && typeof item.agentId === "string")
    .map((item) => ({ agentId: item.agentId, round: item.round, votedTarget: item.votedTarget,
      confidence: item.confidence, broadcastSummary: item.broadcastSummary }));
}

function previousRoundSummaries(value, round, agentId, severedNodeIds) {
  const severed = new Set(Array.isArray(severedNodeIds) ? severedNodeIds.map(String) : []);
  return round === 1 ? [] : normalizeNeighborSummaries(value)
    .filter((item) => item.agentId !== agentId && !severed.has(item.agentId) && item.round === round - 1);
}

function parseJson(value) {
  if (isRecord(value)) return value;
  if (typeof value !== "string") throw new Error("llm must return an object or JSON string");
  const text = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(text);
}

function resolveStructuredCaller(gatewayOrLlm) {
  if (typeof gatewayOrLlm === "function") return gatewayOrLlm;
  if (gatewayOrLlm && typeof gatewayOrLlm.chatJson === "function") {
    return (request) => gatewayOrLlm.chatJson(request);
  }
  throw new TypeError("gateway must expose chatJson");
}

async function callStructured(gatewayOrLlm, request) {
  const caller = resolveStructuredCaller(gatewayOrLlm);
  return parseJson(await caller(request));
}

function fallbackDecision({ agentId, round, targets, clues, previousVote }) {
  const previousTarget = previousVote && targets.includes(previousVote.votedTarget) ? previousVote.votedTarget : null;
  const citedClueId = clues.length ? clues[0].clueId : "";
  const votedTarget = previousTarget || targets[0];
  return {
    agentId,
    round,
    votedTarget,
    confidence: previousTarget ? Math.min(0.35, Number(previousVote.confidence) || 0.25) : 0.2,
    citedClueId,
    broadcastSummary: "当前证据不足，暂作低置信度保守判断。",
    fallback: true,
    confidenceState: "low"
  };
}

function stableJson(value) {
  return JSON.stringify(value);
}

module.exports = {
  isRecord,
  clampConfidence,
  normalizeTargets,
  normalizeClues,
  normalizeNeighborSummaries,
  previousRoundSummaries,
  callStructured,
  fallbackDecision,
  stableJson
};
