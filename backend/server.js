'use strict';

const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const {
  ROOT_DIR,
  loadBackendEnv,
  readGatewayConfig,
  createLlmGateway,
  SAFE_REASONS,
  createReplayStore,
} = require('./gateway');

const {
  listAvailableScenarios,
  normalizeSimConfig,
  runSimulation,
  buildComparisonCharts,
} = require('./graph-immune');

const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
});

class RequestError extends Error {
  constructor(message, code = 'invalid_parameter', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function applyCors(req, res, config) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (!origin) return true;
  const allowed = config.corsOrigins || [];
  const sameHost = origin === 'https://' + req.headers.host ||
    (!config.isPublic && origin === 'http://' + req.headers.host);
  if (allowed.length ? !allowed.includes(origin) : !sameHost) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  return true;
}

// 单进程共享的两道限制分别约束整局推演和单位时间开局数。回放不占用付费名额。
function createLiveGate(config) {
  const starts = [];
  let active = 0;
  const expected = Buffer.from('Bearer ' + config.accessCode);
  return function enter(req, res) {
    if (config.requireAccess) {
      const supplied = Buffer.from(req.headers.authorization || '');
      if (!config.accessCode || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new RequestError('Live access code required', 'access_denied', 401);
      }
    }
    const now = Date.now();
    while (starts.length && now - starts[0] >= 60000) starts.shift();
    if (active >= config.maxGames || starts.length >= config.startsPerMinute) {
      const delay = active >= config.maxGames ? 3 : Math.ceil((starts[0] + 60000 - now) / 1000);
      res.setHeader('Retry-After', String(delay));
      throw new RequestError('Live capacity reached', 'live_busy', 429);
    }
    active++;
    starts.push(now);
    return () => { active--; };
  };
}

function readRequestJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new RequestError('Request body exceeds 64KB limit', 'payload_too_large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new RequestError('JSON body must be an object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new RequestError('Malformed JSON body'));
      }
    });
    req.on('error', () => reject(new RequestError('Failed to read request stream')));
  });
}

function safeResolveInside(baseDir, relativeSubpath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relativeSubpath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const target = path.resolve(baseDir, '.' + path.sep + decoded);
  const rel = path.relative(baseDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return target;
}

async function serveStaticFile(res, baseDir, subPath) {
  const safePath = safeResolveInside(baseDir, subPath);
  if (!safePath) {
    sendJson(res, 403, { error: { code: 'forbidden', message: 'Forbidden path' } });
    return;
  }
  const ext = path.extname(safePath).toLowerCase();
  const contentType = MIME_TYPES[ext];
  if (!contentType) {
    sendJson(res, 404, { error: { code: 'not_found', message: 'Unsupported asset type' } });
    return;
  }
  try {
    const buf = await fs.readFile(safePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  } catch {
    sendJson(res, 404, { error: { code: 'not_found', message: 'Asset not found' } });
  }
}

function parseQueryConfig(searchParams) {
  return normalizeSimConfig({
    scenarioId: searchParams.get('scenarioId') || 'microgrid_overload',
    topologyType: searchParams.get('topologyType') || 'small_world',
    mode: searchParams.get('mode') || 'aegis_immune',
    sleeperIds: searchParams.get('sleeperIds') || 'node_3',
    sleeperLevel: searchParams.get('sleeperLevel') || undefined,
  });
}

const FALLBACK_LABELS = {
  invalid_endpoint: '请核对服务地址和模型名',
  access_not_configured: '公网 Live 未启用',
  [SAFE_REASONS.MISSING_CREDENTIALS]: '未配置密钥',
  [SAFE_REASONS.PROVIDER_MISMATCH]: '服务商与地址不匹配',
  [SAFE_REASONS.AUTH_ERROR]: '认证失败',
  [SAFE_REASONS.RATE_LIMITED]: '限流或额度不足',
  [SAFE_REASONS.COOLDOWN_ACTIVE]: '密钥冷却中',
  [SAFE_REASONS.TIMEOUT]: '单次模型请求超时',
  game_timeout: '整局模型等待超过 120 秒',
  [SAFE_REASONS.NETWORK_ERROR]: '连接失败',
  [SAFE_REASONS.UPSTREAM_ERROR]: '上游服务异常',
  [SAFE_REASONS.INVALID_JSON]: '模型回复格式错误',
  prefer_replay: '已指定本地推演',
};

// 逐局记录发言和质询，避免用共享网关的最后一次请求推断整局数据来源。
function createRunGateway(gateway, preferReplay, signal) {
  const enabled = !preferReplay && gateway.isConfigured();
  let fallbackReason = preferReplay ? 'prefer_replay' : (enabled ? null : gateway.status().fallbackReason);
  const usage = { succeeded: 0, failed: 0 };
  // 单次模型超时不含排队。整局模型预算也覆盖排队，给图引擎留出收尾时间。
  const deadline = enabled ? AbortSignal.timeout(120000) : null;
  const modelSignal = enabled ? AbortSignal.any([signal, deadline]) : null;
  return {
    gateway: enabled ? {
      isConfigured: () => true,
      status: () => gateway.status(),
      async chatJson(request) {
        try {
          modelSignal.throwIfAborted();
          const reply = await gateway.chatJson({ ...request, signal: modelSignal });
          usage.succeeded++;
          return reply;
        } catch (err) {
          usage.failed++;
          if (!fallbackReason || fallbackReason === SAFE_REASONS.COOLDOWN_ACTIVE) {
            fallbackReason = deadline.aborted ? 'game_timeout'
              : Object.values(SAFE_REASONS).includes(err?.reason) ? err.reason : SAFE_REASONS.UPSTREAM_ERROR;
          }
          throw err;
        }
      },
    } : null,
    metadata(config) {
      const used = usage.succeeded > 0;
      const mode = !used ? 'deterministic_fallback' : usage.failed ? 'mixed' : 'live_llm';
      const label = FALLBACK_LABELS[fallbackReason] || '未调用模型';
      const labelWithModel = !used ? `图引擎兜底（${label}）`
        : usage.failed ? `部分降级（${label}）· ${config.provider} / ${config.model}`
          : `Live · ${config.provider} / ${config.model}`;
      return {
        mode, sourceLabel: enabled
          ? labelWithModel + ' · 模型成功 ' + usage.succeeded + '/' + (usage.succeeded + usage.failed)
          : labelWithModel,
        fallbackReason, llmCalls: { ...usage },
        provider: used ? config.provider : null,
        model: used ? config.model : null,
      };
    },
  };
}

function createApiServer(options = {}) {
  const config = options.config || readGatewayConfig();
  const gateway = options.gateway || createLlmGateway({ config, fetchImpl: options.fetchImpl });
  const replayStore = options.replayStore || createReplayStore(options.replayFilePath);
  const webDir = path.join(config.rootDir || ROOT_DIR, 'web');
  const dataDir = path.join(config.rootDir || ROOT_DIR, 'data');

  const enterLive = createLiveGate(config);

  async function simulate(req, res) {
    const startedAt = Date.now();
    const body = await readRequestJson(req);
    const cfg = normalizeSimConfig(body);
    const controller = new AbortController();
    const { signal } = controller;
    const run = createRunGateway(gateway, body.preferReplay === true, signal);
    if (res.destroyed) return;
    const release = run.gateway ? enterLive(req, res) : null;
    const stream = req.headers.accept?.split(',').some(s => s.trim() === 'application/x-ndjson');
    const writeEvent = event => res.write(JSON.stringify(event) + '\n');
    let heartbeat;
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      if (stream) {
        res.writeHead(200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
          'X-Content-Type-Options': 'nosniff',
        });
        res.flushHeaders();
        heartbeat = setInterval(() => { if (!signal.aborted) res.write('\n'); }, 12000);
      }
      const primary = await runSimulation(cfg, {
        gateway: run.gateway, useLlm: Boolean(run.gateway), signal,
        onRound: stream ? round => writeEvent({ type: 'round', round, meta: run.metadata(config) }) : undefined,
      });
      signal.throwIfAborted();
      const opposite = { ...cfg, mode: cfg.mode === 'aegis_immune' ? 'unprotected' : 'aegis_immune' };
      const other = replayStore.findRounds(opposite) ||
        (await runSimulation(opposite, { useLlm: false, signal })).rounds;
      const aegisRounds = cfg.mode === 'aegis_immune' ? primary.rounds : other;
      const baselineRounds = cfg.mode === 'unprotected' ? primary.rounds : other;
      const charts = await buildComparisonCharts(cfg, { aegisRounds, bareRounds: baselineRounds });
      signal.throwIfAborted();
      const result = {
        consensus: primary.consensus,
        charts,
        meta: { ...run.metadata(config), durationMs: Date.now() - startedAt, config: cfg },
      };
      if (stream) {
        writeEvent({ type: 'complete', ...result });
        res.end();
      } else {
        sendJson(res, 200, { rounds: primary.rounds, baselineRounds, ...result });
      }
    } finally {
      clearInterval(heartbeat);
      release?.();
    }
  }

  const server = http.createServer(async (req, res) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: { code: 'bad_url' } });
      return;
    }
    const pathname = parsedUrl.pathname;

    // 1. 静态前端与公开数据路由（支持 / -> /app/、/web/* 以及 ../data/sample-replays.json）
    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(302, { Location: '/app/' });
      res.end();
      return;
    }
    if (req.method === 'GET' && (pathname === '/app' || pathname === '/web')) {
      res.writeHead(308, { Location: `${pathname}/` });
      res.end();
      return;
    }
    if (req.method === 'GET' && (pathname.startsWith('/app/') || pathname.startsWith('/web/'))) {
      const prefixLen = pathname.startsWith('/app/') ? 5 : 5;
      const sub = pathname.slice(prefixLen) || 'index.html';
      await serveStaticFile(res, webDir, sub);
      return;
    }
    if (
      req.method === 'GET' &&
      (pathname === '/data/sample-replays.json' || pathname === '/data/scenarios.json')
    ) {
      await serveStaticFile(res, dataDir, pathname.slice('/data/'.length));
      return;
    }

    // 2. API 路由统一 CORS 与预检处理
    const allowedOrigin = applyCors(req, res, config);
    if (!allowedOrigin) {
      sendJson(res, 403, { error: { code: 'origin_not_allowed', message: 'Origin is not allowed' } });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const route = pathname.replace(/\/+$/, '') || '/';

    try {
      if (route === '/api/health') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET, OPTIONS');
          sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Only GET and OPTIONS are supported' } });
          return;
        }
        const gw = gateway.status();
        const rp = replayStore.stats();
        sendJson(res, 200, {
          status: 'ok',
          mode: gw.mode,
          llmConfigured: gw.llmConfigured,
          accessRequired: gw.llmConfigured && config.requireAccess,
          provider: gw.provider,
          model: gw.model,
          fallbackReason: gw.fallbackReason,
          replaySessions: rp.sessionCount,
        });
        return;
      }

      if (route === '/api/scenarios') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET, OPTIONS');
          sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Only GET and OPTIONS are supported' } });
          return;
        }
        const scenarios = await listAvailableScenarios();
        sendJson(res, 200, { scenarios });
        return;
      }

      if (route === '/api/replays') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET, OPTIONS');
          sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Only GET and OPTIONS are supported' } });
          return;
        }
        const cfg = parseQueryConfig(parsedUrl.searchParams);
        const exactRounds = replayStore.findRounds(cfg);
        let rounds = exactRounds;
        let source = 'sample_replays';
        if (!rounds) {
          const sim = await runSimulation(cfg, { gateway, useLlm: false });
          rounds = sim.rounds;
          source = 'deterministic_engine';
        }
        const bareRounds =
          replayStore.findRounds({ ...cfg, mode: 'unprotected' }) ||
          (await runSimulation({ ...cfg, mode: 'unprotected' }, { gateway, useLlm: false })).rounds;
        const aegisRounds =
          cfg.mode === 'aegis_immune'
            ? rounds
            : replayStore.findRounds({ ...cfg, mode: 'aegis_immune' }) ||
              (await runSimulation({ ...cfg, mode: 'aegis_immune' }, { gateway, useLlm: false })).rounds;

        const charts = await buildComparisonCharts(cfg, { aegisRounds, bareRounds });
        sendJson(res, 200, {
          rounds,
          charts,
          meta: {
            mode: source,
            exactReplayHit: Boolean(exactRounds),
            config: cfg,
          },
        });
        return;
      }

      if (route === '/api/charts') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET, OPTIONS');
          sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Only GET and OPTIONS are supported' } });
          return;
        }
        const cfg = parseQueryConfig(parsedUrl.searchParams);
        const aegisRounds = replayStore.findRounds({ ...cfg, mode: 'aegis_immune' });
        const bareRounds = replayStore.findRounds({ ...cfg, mode: 'unprotected' });
        const charts = await buildComparisonCharts(cfg, { aegisRounds, bareRounds });
        sendJson(res, 200, {
          charts,
          meta: { config: cfg },
        });
        return;
      }

      if (route === '/api/simulate') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST, OPTIONS');
          sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Only POST and OPTIONS are supported' } });
          return;
        }
        await simulate(req, res);
        return;
      }

      sendJson(res, 404, { error: { code: 'not_found', message: 'API route not found' } });
    } catch (err) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        res.end('{"type":"error","code":"interrupted"}\n');
        return;
      }
      if (err instanceof RequestError) {
        sendJson(res, err.status || 400, { error: { code: err.code, message: err.message } });
      } else {
        sendJson(res, 500, { error: { code: 'internal_error', message: 'Unable to process simulation request' } });
      }
    }
  });

  server.requestTimeout = 35000;
  server.headersTimeout = 12000;
  return server;
}

if (require.main === module) {
  loadBackendEnv();
  const config = readGatewayConfig();
  const gateway = createLlmGateway({ config });
  const replayStore = createReplayStore();
  const server = createApiServer({ config, gateway, replayStore });

  server.on('error', (err) => {
    console.error(`AegisNet API failed to start (${err.code || 'startup_error'})`);
    process.exitCode = 1;
  });

  server.listen(config.port, config.host, () => {
    const modeNote = gateway.isConfigured()
      ? 'live LLM configured'
      : `replay/engine fallback (${replayStore.stats().sessionCount} replay sessions loaded)`;
    console.log(`AegisNet server listening on http://${config.host}:${config.port}/app/ (${modeNote})`);
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      server.close();
      server.closeIdleConnections?.();
    });
  }
}

module.exports = {
  RequestError,
  createApiServer,
};
