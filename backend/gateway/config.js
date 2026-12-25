'use strict';

const fs = require('node:fs');
const os = require('node:os');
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

const LOCAL_DIR = path.join(os.homedir(), '.aegisnet');
const PROVIDER_FIELDS = [
  'LLM_PROVIDER', 'LLM_API_KEY', 'LLM_API_KEYS', 'LLM_BASE_URL', 'LLM_MODEL',
  'DEEPSEEK_API_KEY', 'QWEN_API_KEY', 'DASHSCOPE_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY',
];

function isPublicEnv(env) {
  const host = String(env.HOST || '127.0.0.1').trim().toLowerCase();
  return Boolean(env.AEGIS_PUBLIC === '1' || env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID ||
    env.RENDER || env.FLY_APP_NAME || env.K_SERVICE || env.NODE_ENV === 'production' ||
    !['127.0.0.1', 'localhost', '::1'].includes(host));
}

function optionalText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw new Error('AegisNet local configuration is unreadable');
  }
}

// 公网实例只接受运行时环境变量。模型地址、模型名与凭证按组加载，避免跨来源拼接。
function loadBackendEnv(targetEnv = process.env, localDir = LOCAL_DIR, envFiles = [
  path.join(BACKEND_DIR, '.env'), path.join(ROOT_DIR, '.env'),
]) {
  if (isPublicEnv(targetEnv)) return targetEnv;
  const envFile = envFiles.find(file => fs.existsSync(file));
  const legacy = envFile ? parseEnvText(optionalText(envFile)) : {};
  if (isPublicEnv(legacy)) {
    throw new Error('Set public server configuration through process environment variables');
  }
  const local = parseEnvText(optionalText(path.join(localDir, 'live.env')));
  const useLocal = Object.keys(local).length > 0 || fs.existsSync(path.join(localDir, 'api-key.txt'));
  const hasProcessConfig = PROVIDER_FIELDS.some(k => targetEnv[k]);
  if (!hasProcessConfig) {
    const settings = useLocal ? local : legacy;
    if (useLocal) {
      const key = optionalText(path.join(localDir, 'api-key.txt')).trim();
      // 格式有误时停用模型，不拆分成多个凭证，也不影响免费推演。
      settings.LLM_API_KEY = /[\s,;]/.test(key) ? '' : key;
      settings.LLM_PROVIDER = local.LLM_PROVIDER || 'openai_compatible';
    }
    for (const k of PROVIDER_FIELDS) {
      if (settings[k] !== undefined) targetEnv[k] = settings[k];
    }
  }
  for (const k of ['LLM_TIMEOUT_MS', 'LLM_MAX_CONCURRENCY', 'LLM_COOLDOWN_MS', 'LIVE_MAX_GAMES',
    'LIVE_STARTS_PER_MINUTE', 'LIVE_ACCESS_CODE', 'CORS_ORIGINS', 'HOST', 'PORT']) {
    const value = local[k] ?? legacy[k];
    if (targetEnv[k] === undefined && value !== undefined) targetEnv[k] = value;
  }
  if (isPublicEnv(targetEnv)) throw new Error('Use runtime variables for public deployment');
  return targetEnv;
}

function splitApiKeys(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const PROVIDERS = {
  deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-flash', keys: ['DEEPSEEK_API_KEY'] },
  qwen: { url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keys: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'] },
  openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keys: ['OPENAI_API_KEY'] },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', keys: ['GEMINI_API_KEY'] },
};

/**
 * 自动识别主流兼容 OpenAI 接口的大模型服务商配置（支持多密钥轮换）
 */
function readGatewayConfig(env = process.env) {
  const isCloud = isPublicEnv(env);

  const defaultHost = isCloud ? '0.0.0.0' : '127.0.0.1';
  const host = String(env.HOST || defaultHost).trim() || defaultHost;
  const rawPort = Number.parseInt(env.PORT, 10);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3000;

  let provider = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  let apiKeys = splitApiKeys(env.LLM_API_KEYS || env.LLM_API_KEY);
  let baseUrl = String(env.LLM_BASE_URL || '').trim().replace(/\/+$/, '');
  if (baseUrl === 'https://api.deepseek.com') baseUrl = PROVIDERS.deepseek.url;
  let configError = null;
  const genericKey = apiKeys.length > 0;
  const accessCode = String(env.LIVE_ACCESS_CODE || '').trim();
  // 厂商专用密钥只能发往该厂商。使用代理或自定义地址时须显式提供通用密钥。
  if (!apiKeys.length) {
    for (const [name, spec] of Object.entries(PROVIDERS)) {
      if (provider && provider !== name) continue;
      const keys = spec.keys.map(k => splitApiKeys(env[k])).find(list => list.length);
      if (!keys) continue;
      if (baseUrl && baseUrl !== spec.url) {
        configError = 'provider_mismatch';
        continue;
      }
      provider = name;
      apiKeys = keys;
      configError = null;
      break;
    }
  }

  const matched = Object.keys(PROVIDERS).find(name => PROVIDERS[name].url === baseUrl);
  if (!provider) provider = matched || (apiKeys.length ? 'openai_compatible' : 'none');
  // 已明确指定厂商时，拦截地址冲突，避免默认发给另一家。
  if (apiKeys.length && ((matched && matched !== provider && provider !== 'openai_compatible')
    || (!baseUrl && !Object.hasOwn(PROVIDERS, provider) && provider !== 'openai_compatible'))) {
    apiKeys = [];
    configError = 'provider_mismatch';
  }
  // 通用密钥没有供应商标识时，必须显式提供服务地址与模型，绝不猜测发送目标。
  const known = Object.hasOwn(PROVIDERS, provider);
  if (genericKey && !configError && !known && (!baseUrl || !String(env.LLM_MODEL || '').trim())) {
    configError = 'invalid_endpoint';
  }
  // 仅本机的 Magpie 允许 HTTP 回环地址。公网模型网关一律使用 HTTPS。
  const localMagpie = provider === 'magpie' && !isCloud && /^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(baseUrl);
  if (baseUrl) {
    try {
      const url = new URL(baseUrl);
      if ((!localMagpie && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash ||
          /[?#\\\s]/.test(baseUrl) || /\/chat\/completions$/i.test(url.pathname) ||
          (known && baseUrl !== PROVIDERS[provider].url)) configError = 'invalid_endpoint';
    } catch {
      configError = 'invalid_endpoint';
    }
  }
  const defaults = known ? PROVIDERS[provider] : PROVIDERS.openai;
  baseUrl = baseUrl || defaults.url;
  const model = String(env.LLM_MODEL || '').trim() || defaults.model;

  const accessReady = /^[!-~]{16,128}$/.test(accessCode) && !apiKeys.includes(accessCode);
  const requireAccess = isCloud || Boolean(accessCode);
  if (apiKeys.some(key => [provider, model, baseUrl].some(v => v.includes(key))) ||
      (accessCode && [provider, model, baseUrl].some(v => v.includes(accessCode))) ||
      !/^[a-z0-9_.-]{1,64}$/i.test(provider) || !/^[\w.:/@+-]{1,160}$/.test(model)) {
    configError = 'invalid_endpoint';
  }
  if (requireAccess && !accessReady && apiKeys.length) configError = 'access_not_configured';
  if (configError) apiKeys = [];
  const timeoutMs = Math.max(1500, Math.min(45000, Number.parseInt(env.LLM_TIMEOUT_MS, 10) || 12000));
  const maxConcurrency = Math.max(1, Math.min(64, Number.parseInt(env.LLM_MAX_CONCURRENCY, 10) || 16));
  const maxGames = Math.max(1, Math.min(16, Number.parseInt(env.LIVE_MAX_GAMES, 10) || 2));
  const startsPerMinute = Math.max(1, Math.min(600, Number.parseInt(env.LIVE_STARTS_PER_MINUTE, 10) || 6));
  const cooldownMs = Math.max(1000, Math.min(300000, Number.parseInt(env.LLM_COOLDOWN_MS, 10) || 30000));
  const corsOrigins = String(env.CORS_ORIGINS || '')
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
    configError,
    baseUrl,
    model,
    timeoutMs,
    maxConcurrency,
    cooldownMs,
    isPublic: isCloud,
    requireAccess,
    accessCode: accessReady ? accessCode : '',
    maxGames,
    startsPerMinute,
    corsOrigins: corsOrigins.filter(origin => origin !== '*'),
  };
}

module.exports = {
  ROOT_DIR,
  BACKEND_DIR,
  parseEnvText,
  loadBackendEnv,
  readGatewayConfig,
};
