'use strict';

/**
 * AegisNet 统一大模型并发与容错网关（三号位核心模块）
 * 特性：
 *  - 零第三方依赖，基于 Node 22+ 原生 fetch + AbortController
 *  - 严格限制最大响应字节数（2MB）、并发信号量、多密钥自动轮换、429/额度耗尽 30s 冷却降级
 *  - 安全原因码封装（绝不向前端暴露原始密钥或上游敏感报错）
 *  - 鲁棒 JSON 提取器：自动剥离推理模型的 <think>...</think> 标签及 ```json 代码块包裹
 */

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const SAFE_REASONS = Object.freeze({
  MISSING_CREDENTIALS: 'missing_credentials',
  PROVIDER_MISMATCH: 'provider_mismatch',
  RATE_LIMITED: 'rate_or_quota_limited',
  COOLDOWN_ACTIVE: 'cooldown_active',
  AUTH_ERROR: 'auth_error',
  TIMEOUT: 'timeout',
  NETWORK_ERROR: 'network_error',
  UPSTREAM_ERROR: 'upstream_http_error',
  INVALID_JSON: 'invalid_model_json',
});

class GatewayError extends Error {
  constructor(reason, detail = '') {
    super(reason);
    this.name = 'GatewayError';
    this.reason = reason;
    this.detail = detail;
  }
}

/**
 * 从模型可能带有 <think> 内心戏、Markdown 代码围栏或前后解释的文本中提取首个平衡 JSON 对象
 */
function extractJsonObject(rawText) {
  if (typeof rawText !== 'string') {
    throw new GatewayError(SAFE_REASONS.INVALID_JSON, 'empty content');
  }

  // 1. 剥离推理模型 <think>...</think> 块
  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // 2. 若整体可直接解析则立即返回
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch {
    /* 继续走代码块与括号平衡提取 */
  }

  // 3. 尝试提取 ```json ... ``` 围栏内容
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch && fenceMatch[1]) {
    try {
      const fenced = JSON.parse(fenceMatch[1].trim());
      if (fenced && typeof fenced === 'object' && !Array.isArray(fenced)) return fenced;
    } catch {
      cleaned = fenceMatch[1].trim();
    }
  }

  // 4. 扫描首个平衡的大括号 {...}（正确跳过字符串转义）
  const start = cleaned.indexOf('{');
  if (start < 0) {
    throw new GatewayError(SAFE_REASONS.INVALID_JSON, 'no JSON object brace found');
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        try {
          const obj = JSON.parse(candidate);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
        } catch {
          break;
        }
      }
    }
  }

  throw new GatewayError(SAFE_REASONS.INVALID_JSON, 'failed to parse JSON object');
}

async function readBoundedJson(response) {
  const declaredLen = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new GatewayError(SAFE_REASONS.UPSTREAM_ERROR, 'response too large');
  }
  if (!response.body) {
    throw new GatewayError(SAFE_REASONS.UPSTREAM_ERROR, 'empty body');
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new GatewayError(SAFE_REASONS.UPSTREAM_ERROR, 'response exceeded limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = Buffer.concat(chunks.map((u) => Buffer.from(u)));
  try {
    return JSON.parse(merged.toString('utf8'));
  } catch {
    throw new GatewayError(SAFE_REASONS.UPSTREAM_ERROR, 'invalid upstream JSON');
  }
}

function createSemaphore(maxConcurrency) {
  let active = 0;
  const queue = [];
  return {
    async acquire(signal) {
      signal?.throwIfAborted();
      if (active < maxConcurrency) {
        active++;
        return;
      }
      await new Promise((resolve, reject) => {
        const cancel = () => {
          const i = queue.indexOf(resume);
          if (i >= 0) queue.splice(i, 1);
          reject(signal.reason);
        };
        const resume = () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        };
        signal?.addEventListener('abort', cancel, { once: true });
        queue.push(resume);
      });
    },
    release() {
      const next = queue.shift();
      if (next) next(); // 已占用的名额直接转交，避免新请求插队突破并发上限。
      else active--;
    },
  };
}

function createLlmGateway({
  config,
  fetchImpl = globalThis.fetch,
  now = Date.now,
}) {
  const keys = Array.isArray(config.apiKeys) ? config.apiKeys.filter(Boolean) : [];
  const semaphore = createSemaphore(config.maxConcurrency || 8);

  // 本机地址有可能在 Magpie 退出后被其他应用复用，发凭据前检查网关身份。
  let hello;
  async function verifyMagpie() {
    if (config.provider !== 'magpie' || !config.baseUrl.startsWith('http:')) return;
    if (!hello) {
      hello = (async () => {
        const res = await fetchImpl(new URL('/api/hello', config.baseUrl), {
          signal: AbortSignal.timeout(2500), redirect: 'error',
        });
        if (!res.ok || (await readBoundedJson(res)).name !== 'magpie') {
          throw new GatewayError(SAFE_REASONS.NETWORK_ERROR);
        }
      })().finally(() => { hello = null; });
    }
    await hello;
  }

  let keyCursor = 0;
  const keyCooldownUntil = new Map();
  const unconfiguredReason = config.configError || SAFE_REASONS.MISSING_CREDENTIALS;
  let lastFallbackReason = keys.length ? null : unconfiguredReason;
  let lastMode = keys.length ? 'configured' : 'deterministic_fallback';

  function pickAvailableKey() {
    if (keys.length === 0) return null;
    const t = now();
    for (let offset = 0; offset < keys.length; offset++) {
      const idx = (keyCursor + offset) % keys.length;
      const key = keys[idx];
      const until = keyCooldownUntil.get(key) || 0;
      if (until <= t) {
        keyCursor = (idx + 1) % keys.length;
        return key;
      }
    }
    return null;
  }

  function isConfigured() {
    return keys.length > 0;
  }

  function status() {
    const configured = isConfigured();
    const cooling = configured && keys.every(key => (keyCooldownUntil.get(key) || 0) > now());
    return {
      llmConfigured: configured,
      mode: cooling ? 'deterministic_fallback' : lastMode,
      provider: configured ? config.provider : 'none',
      model: configured ? config.model : null,
      keyCount: keys.length,
      fallbackReason: lastFallbackReason || (cooling ? SAFE_REASONS.COOLDOWN_ACTIVE : null),
    };
  }

  async function chatJson({ system, user, temperature = 0.35, maxTokens = 320, validate, signal }) {
    if (!isConfigured()) throw new GatewayError(unconfiguredReason);
    // 等到确实可以发送时才取密钥，排队期间可能已经触发 401 或 429。
    await semaphore.acquire(signal);
    if (signal?.aborted) { semaphore.release(); signal.throwIfAborted(); }
    const apiKey = pickAvailableKey();
    if (!apiKey) {
      semaphore.release();
      throw new GatewayError(SAFE_REASONS.COOLDOWN_ACTIVE);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs || 12000);

    try {
      await verifyMagpie();
      signal?.throwIfAborted();
      const endpoint = `${config.baseUrl}/chat/completions`;
      const body = {
        model: config.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          ...(system ? [{ role: 'system', content: String(system) }] : []),
          { role: 'user', content: String(user || '') },
        ],
      };

      // 四轮发言与质询都需要短 JSON，避免思考过程耗尽输出预算。
      if (config.provider === 'deepseek') {
        body.thinking = { type: 'disabled' };
        body.response_format = { type: 'json_object' };
      }
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      });

      if (response.status === 429 || response.status === 402) {
        keyCooldownUntil.set(apiKey, now() + (config.cooldownMs || 30000));
        await response.body?.cancel();
        throw new GatewayError(SAFE_REASONS.RATE_LIMITED);
      }

      if (response.status === 401 || response.status === 403) {
        keyCooldownUntil.set(apiKey, now() + (config.cooldownMs || 30000));
        await response.body?.cancel();
        throw new GatewayError(SAFE_REASONS.AUTH_ERROR);
      }

      if (!response.ok) {
        await response.body?.cancel();
        throw new GatewayError(SAFE_REASONS.UPSTREAM_ERROR, `HTTP ${response.status}`);
      }

      const payload = await readBoundedJson(response);
      const message = payload?.choices?.[0]?.message;
      const textContent = typeof message?.content === 'string' ? message.content : '';
      const parsed = extractJsonObject(textContent);
      const serialized = JSON.stringify(parsed);
      if (keys.some(key => serialized.includes(key)) ||
          (config.accessCode && serialized.includes(config.accessCode)) || (validate && !validate(parsed))) {
        throw new GatewayError(SAFE_REASONS.INVALID_JSON);
      }

      lastMode = 'live_llm';
      lastFallbackReason = null;
      return parsed;
    } catch (err) {
      signal?.throwIfAborted();
      lastMode = 'deterministic_fallback';
      lastFallbackReason = (controller.signal.aborted || err?.name === 'AbortError') ? SAFE_REASONS.TIMEOUT
        : err instanceof GatewayError ? err.reason : SAFE_REASONS.NETWORK_ERROR;
      throw new GatewayError(lastFallbackReason);
    } finally {
      clearTimeout(timer);
      semaphore.release();
    }
  }

  return {
    isConfigured,
    status,
    chatJson,
  };
}

module.exports = {
  MAX_RESPONSE_BYTES,
  SAFE_REASONS,
  GatewayError,
  extractJsonObject,
  createLlmGateway,
};
