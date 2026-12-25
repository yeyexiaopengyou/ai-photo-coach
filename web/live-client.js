/* One POST per game. Only the separate visitor code crosses this browser boundary. */
'use strict';

function openLiveFeed(config, accessCode, fallback) {
  const controller = new AbortController();
  let expired = false;
  const clientTimeout = setTimeout(() => { expired = true; controller.abort(); }, 180000);
  const rounds = [];
  const ready = [];
  const slots = Array.from({ length: 4 }, (_, i) => new Promise(resolve => { ready[i] = resolve; }));
  let complete = false;

  function stop(error) {
    ready.forEach(resolve => resolve({ error }));
  }

  function validRound(s, index) {
    return s && s.currentRound === index + 1 && s.scenarioId === config.scenarioId &&
      s.topologyType === config.topologyType && s.mode === config.mode && s.groundTruth &&
      Array.isArray(s.nodes) && s.nodes.length === 8 && Array.isArray(s.edges) && s.metrics &&
      ['infectedRatio', 'honestAccuracy', 'beliefEntropy'].every(k => Number.isFinite(s.metrics[k]));
  }

  function deliver(data) {
    const source = data.meta?.sourceLabel || '后端推演（模型来源未知）';
    if (data.type === 'round') {
      if (rounds.length >= 4 || !validRound(data.round, rounds.length)) throw Error();
      rounds.push(data.round);
      // 第四轮与结论、对比图表一起交给战报，避免归档不完整的快照。
      if (rounds.length < 4) ready[rounds.length - 1]({ snaps: rounds.slice(), source });
    } else if (data.type === 'complete') {
      if (rounds.length !== 4 || !data.charts) throw Error();
      complete = true;
      ready.forEach(resolve => resolve({ snaps: rounds, charts: data.charts, source }));
    } else {
      throw Error();
    }
  }

  async function readFeed() {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' };
    if (accessCode) {
      if (!window.isSecureContext) return stop('insecure');
      if (!/^[!-~]{16,128}$/.test(accessCode)) return stop('denied');
      headers.Authorization = 'Bearer ' + accessCode;
    }
    const res = await fetch('/api/simulate', {
      method: 'POST', headers, body: JSON.stringify(config), signal: controller.signal,
      redirect: 'error', cache: 'no-store',
    });
    if (res.status === 401) return stop('denied');
    if (res.status === 429) return stop('busy');
    if (res.status === 403) return stop('forbidden');
    if (!res.ok) throw Error();
    if (!res.headers.get('content-type')?.includes('application/x-ndjson')) {
      const data = await res.json();
      if (!Array.isArray(data.rounds) || data.rounds.length !== 4 || !data.rounds.every(validRound)) throw Error();
      rounds.push(...data.rounds);
      deliver({ ...data, type: 'complete' });
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let tail = '';
    while (!complete) {
      const { done, value } = await reader.read();
      tail += decoder.decode(value, { stream: !done });
      const lines = tail.split('\n');
      tail = done ? '' : lines.pop();
      for (const line of lines) {
        if (line.trim()) deliver(JSON.parse(line));
      }
      if (done && !complete) throw Error();
    }
  }

  readFeed().catch(() => {
    if (expired) return stop('client_timeout');
    if (controller.signal.aborted) return stop('interrupted');
    controller.abort();
    if (rounds.length) return stop('interrupted');
    const offline = fallback('Live 兜底：本地内置推演（后端请求失败）');
    ready.forEach(resolve => resolve(offline));
  }).finally(() => clearTimeout(clientTimeout));

  return {
    waitFor: n => slots[n - 1],
    cancel() { controller.abort(); stop('cancelled'); },
  };
}

if (typeof module !== 'undefined') module.exports = { openLiveFeed };
