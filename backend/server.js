'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

const {
  ROOT_DIR,
  loadBackendEnv,
  readGatewayConfig,
  createLlmGateway,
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

function applyCors(req, res, origins) {
  const origin = req.headers.origin;
  if (origins.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return true;
  }
  res.setHeader('Vary', 'Origin');
  if (!origin) return true;
  if (origins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return true;
  }
  return false;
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

function createApiServer(options = {}) {
  const config = options.config || readGatewayConfig();
  const gateway = options.gateway || createLlmGateway({ config, fetchImpl: options.fetchImpl });
  const replayStore = options.replayStore || createReplayStore(options.replayFilePath);
  const webDir = path.join(config.rootDir || ROOT_DIR, 'web');
  const dataDir = path.join(config.rootDir || ROOT_DIR, 'data');

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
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
    const allowedOrigin = applyCors(req, res, config.corsOrigins);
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
        const startedAt = Date.now();
        const body = await readRequestJson(req);
        const cfg = normalizeSimConfig(body);
        const wantLlm = body.preferReplay === true ? false : gateway.isConfigured();

        const primarySim = await runSimulation(cfg, { gateway, useLlm: wantLlm });
        const oppositeMode = cfg.mode === 'aegis_immune' ? 'unprotected' : 'aegis_immune';
        const cachedOpposite = replayStore.findRounds({ ...cfg, mode: oppositeMode });
        const oppositeRounds =
          cachedOpposite ||
          (await runSimulation({ ...cfg, mode: oppositeMode }, { gateway, useLlm: false })).rounds;

        const aegisRounds = cfg.mode === 'aegis_immune' ? primarySim.rounds : oppositeRounds;
        const baselineRounds = cfg.mode === 'unprotected' ? primarySim.rounds : oppositeRounds;
        const charts = await buildComparisonCharts(cfg, {
          aegisRounds,
          bareRounds: baselineRounds,
        });

        const gwStatus = gateway.status();
        const runMode = primarySim.usedLiveLlm ? 'live_llm' : 'deterministic_fallback';
        const sourceLabel = primarySim.usedLiveLlm
          ? `Live 实时大模型推演 (${config.model})`
          : 'Live 后端图动力学免疫引擎（无密钥零延迟兜底）';

        sendJson(res, 200, {
          rounds: primarySim.rounds,
          baselineRounds,
          consensus: primarySim.consensus,
          charts,
          meta: {
            mode: runMode,
            sourceLabel,
            fallbackReason: primarySim.usedLiveLlm ? null : gwStatus.fallbackReason,
            durationMs: Date.now() - startedAt,
            config: cfg,
          },
        });
        return;
      }

      sendJson(res, 404, { error: { code: 'not_found', message: 'API route not found' } });
    } catch (err) {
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
      ? `live LLM configured: ${config.provider}/${config.model}`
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
