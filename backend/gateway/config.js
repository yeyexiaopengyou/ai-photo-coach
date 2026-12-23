'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const BACKEND_DIR = path.resolve(__dirname, '..');

/**
 * 零依赖解析 .env 文件（仅注入当前未存在于 env 对象中的键，进程环境变量优先）
 */
function parseEnvText(content) {
  const out = {};
  const lines = String(content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function loadBackendEnv(targetEnv = process.env) {
  const candidates = [
    path.join(BACKEND_DIR, '.env'),
    path.join(ROOT_DIR, '.env'),
  ];
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = parseEnvText(fs.readFileSync(filePath, 'utf8'));
      for (const [k, v] of Object.entries(parsed)) {
        if (targetEnv[k] === undefined) {
          targetEnv[k] = v;
        }
      }
      break;
    } catch {
      /* 忽略读取失败，继续回退 */
    }
  }
  return targetEnv;
}

function splitApiKeys(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 自动识别主流兼容 OpenAI 接口的大模型服务商配置（支持多密钥轮换）
 */
function readGatewayConfig(env = process.env) {
  const isCloud = Boolean(
    env.AEGIS_PUBLIC === '1' ||
    env.RAILWAY_ENVIRONMENT ||
    env.RAILWAY_PROJECT_ID ||
    env.RENDER ||
    env.FLY_APP_NAME
  );

  const defaultHost = isCloud ? '0.0.0.0' : '127.0.0.1';
  const host = String(env.HOST || defaultHost).trim() || defaultHost;
  const rawPort = Number.parseInt(env.PORT, 10);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3000;

  let provider = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  let apiKeys = splitApiKeys(env.LLM_API_KEYS || env.LLM_API_KEY);
  let baseUrl = String(env.LLM_BASE_URL || '').trim();
  let model = String(env.LLM_MODEL || '').trim();

  if (apiKeys.length === 0 && env.DEEPSEEK_API_KEY) {
    apiKeys = splitApiKeys(env.DEEPSEEK_API_KEY);
    provider = provider || 'deepseek';
  } else if (apiKeys.length === 0 && (env.DASHSCOPE_API_KEY || env.QWEN_API_KEY)) {
    apiKeys = splitApiKeys(env.DASHSCOPE_API_KEY || env.QWEN_API_KEY);
    provider = provider || 'qwen';
  } else if (apiKeys.length === 0 && env.OPENAI_API_KEY) {
    apiKeys = splitApiKeys(env.OPENAI_API_KEY);
    provider = provider || 'openai';
  } else if (apiKeys.length === 0 && env.GEMINI_API_KEY) {
    apiKeys = splitApiKeys(env.GEMINI_API_KEY);
    provider = provider || 'gemini';
  }

  if (!provider) {
    if (baseUrl.includes('deepseek')) provider = 'deepseek';
    else if (baseUrl.includes('dashscope') || baseUrl.includes('aliyuncs')) provider = 'qwen';
    else if (baseUrl.includes('generativelanguage.googleapis.com')) provider = 'gemini';
    else provider = apiKeys.length > 0 ? 'openai_compatible' : 'none';
  }

  if (!baseUrl) {
    if (provider === 'deepseek') baseUrl = 'https://api.deepseek.com/v1';
    else if (provider === 'qwen') baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    else if (provider === 'gemini') baseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
    else baseUrl = 'https://api.openai.com/v1';
  }
  baseUrl = baseUrl.replace(/\/+$/, '');

  if (!model) {
    if (provider === 'deepseek') model = 'deepseek-chat';
    else if (provider === 'qwen') model = 'qwen-plus';
    else if (provider === 'gemini') model = 'gemini-2.5-flash';
    else model = 'gpt-4o-mini';
  }

  const timeoutMs = Math.max(1500, Math.min(45000, Number.parseInt(env.LLM_TIMEOUT_MS, 10) || 12000));
  const maxConcurrency = Math.max(1, Math.min(16, Number.parseInt(env.LLM_MAX_CONCURRENCY, 10) || 8));
  const cooldownMs = Math.max(1000, Math.min(300000, Number.parseInt(env.LLM_COOLDOWN_MS, 10) || 30000));
  const corsOrigins = String(env.CORS_ORIGINS || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    rootDir: ROOT_DIR,
    backendDir: BACKEND_DIR,
    host,
    port,
    provider,
    apiKeys,
    baseUrl,
    model,
    timeoutMs,
    maxConcurrency,
    cooldownMs,
    corsOrigins: corsOrigins.length ? corsOrigins : ['*'],
  };
}

module.exports = {
  ROOT_DIR,
  BACKEND_DIR,
  parseEnvText,
  loadBackendEnv,
  readGatewayConfig,
};
