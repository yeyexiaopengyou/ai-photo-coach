"use strict";

function requiredEnv(name, value) {
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function createOpenAICompatibleLLM(options = {}) {
  const apiKey = options.apiKey || process.env.OPENAI_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.DASHSCOPE_API_KEY;
  const baseUrl = (options.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = options.model || process.env.OPENAI_MODEL || process.env.MODEL_NAME || "gpt-4o-mini";
  const fetchImpl = options.fetch || globalThis.fetch;
  const timeoutMs = Number(options.timeoutMs || process.env.LLM_TIMEOUT_MS || 45000);
  if (typeof fetchImpl !== "function") throw new Error("当前 Node 环境没有可用 fetch");

  return async function llm(request) {
    const key = requiredEnv("OPENAI_API_KEY（或 DEEPSEEK_API_KEY / DASHSCOPE_API_KEY）", apiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user }
          ],
          response_format: request.responseFormat === "json" ? { type: "json_object" } : undefined
        }),
        signal: controller.signal
      });
      const text = await response.text();
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error(`模型网关返回非 JSON（HTTP ${response.status}）`); }
      if (!response.ok) throw new Error(payload.error?.message || `模型请求失败（HTTP ${response.status}）`);
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) throw new Error("模型响应缺少 choices[0].message.content");
      return content;
    } finally {
      clearTimeout(timer);
    }
  };
}

module.exports = { createOpenAICompatibleLLM };
