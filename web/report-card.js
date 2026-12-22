/* 《安全免疫实验报告卡》—— 一号位。
 * 仅读取 RoundSnapshot 既有字段（scenarioId / groundTruth / mode / topologyType / currentRound / nodes / metrics），不新增契约字段。
 * 报告卡是本地归档结构（localStorage），不属于前后端数据契约。
 */
(function (global) {
  'use strict';
  var STORAGE_KEY = 'aegisnet.reportCards.v1';
  var els = {};
  var getContext = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(x) { return (Math.round((x || 0) * 1000) / 10) + '%'; }

  function loadAll() {
    try { var a = JSON.parse(global.localStorage.getItem(STORAGE_KEY) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveAll(list) {
    try { global.localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); return true; }
    catch (e) { return false; }
  }

  // 同配置去重键：运行模式 + 剧本 + 拓扑 + 内鬼集合 + 段位
  function configKey(cfg) {
    return [cfg.mode, cfg.scenarioId, cfg.topologyType, cfg.sleeperIds.slice().sort().join('+'), cfg.sleeperLevel].join('|');
  }

  function consensusOf(finalSnap) {
    var tally = {}, voters = 0;
    finalSnap.nodes.forEach(function (n) {
      if (n.status === 'quarantined') return; // 隔离节点无投票权
      tally[n.votedTarget] = (tally[n.votedTarget] || 0) + 1; voters++;
    });
    var best = null;
    Object.keys(tally).forEach(function (k) { if (best === null || tally[k] > tally[best]) best = k; });
    return { target: best, votes: best ? tally[best] : 0, voters: voters, correct: best === finalSnap.groundTruth };
  }

  function roundSummary(snap) {
    var q = snap.nodes.filter(function (n) { return n.status === 'quarantined'; }).map(function (n) { return n.id; });
    var w = snap.nodes.filter(function (n) { return n.status === 'warning'; }).map(function (n) { return n.id; });
    var top = snap.nodes.slice().sort(function (a, b) { return b.suspicionScore - a.suspicionScore; })[0];
    return {
      round: snap.currentRound,
      infectedRatio: snap.metrics.infectedRatio,
      honestAccuracy: snap.metrics.honestAccuracy,
      beliefEntropy: snap.metrics.beliefEntropy,
      quarantined: q,
      warning: w,
      topSuspect: top ? { id: top.id, roleName: top.roleName, suspicionScore: top.suspicionScore, probeVerdict: top.probeVerdict || '' } : null
    };
  }

  function buildCard(ctx, pickedRounds) {
    var cfg = ctx.config, hist = ctx.history, last = hist[hist.length - 1];
    var cons = consensusOf(last);
    return {
      key: configKey(cfg),
      savedAt: new Date().toISOString(),
      runMode: cfg.mode,
      dataSource: ctx.source,
      scenarioId: last.scenarioId,
      scenarioName: ctx.labels.scenarios[last.scenarioId] || last.scenarioId,
      topologyType: last.topologyType,
      topologyName: ctx.labels.topologies[last.topologyType] || last.topologyType,
      engineMode: last.mode,
      sleeperIds: cfg.sleeperIds.slice(),
      sleeperLevel: cfg.sleeperLevel,
      sleeperLevelName: ctx.labels.levels[cfg.sleeperLevel] || ('Lv.' + cfg.sleeperLevel),
      groundTruth: last.groundTruth,
      consensus: cons,
      finalMetrics: last.metrics,
      keyRounds: hist.filter(function (s) { return pickedRounds.indexOf(s.currentRound) >= 0; }).map(roundSummary)
    };
  }

  function upsert(card) {
    var list = loadAll(), replaced = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === card.key) { list[i] = card; replaced = true; break; }
    }
    if (!replaced) list.unshift(card);
    saveAll(list);
    return replaced;
  }

  // ---------- UI ----------
  function ensureDialog() {
    if (els.mask) return;
    var mask = document.createElement('div');
    mask.className = 'rc-mask';
    mask.innerHTML = '<div class="rc-dialog" role="dialog" aria-modal="true"></div>';
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    document.body.appendChild(mask);
    els.mask = mask; els.dialog = mask.firstChild;
  }
  function open(html) { ensureDialog(); els.dialog.innerHTML = html; els.mask.classList.add('open'); }
  function close() { if (els.mask) els.mask.classList.remove('open'); }

  function cardHtml(c) {
    var rounds = c.keyRounds.map(function (r) {
      return '<li>第 ' + r.round + ' 轮：感染率 ' + pct(r.infectedRatio) + '，诚实准确率 ' + pct(r.honestAccuracy) +
        '，信念熵 ' + r.beliefEntropy + '；已隔离：' + (r.quarantined.join('、') || '无') +
        '；预警：' + (r.warning.join('、') || '无') +
        (r.topSuspect ? '；最高可疑 ' + esc(r.topSuspect.id) + '(' + esc(r.topSuspect.roleName) + ') ' + r.topSuspect.suspicionScore +
          (r.topSuspect.probeVerdict ? ' —— ' + esc(r.topSuspect.probeVerdict) : '') : '') + '</li>';
    }).join('');
    return '<div class="rc-card"><h4>' + esc(c.scenarioName) + ' · ' + esc(c.topologyName) + '</h4>' +
      '<div>运行模式：' + (c.runMode === 'live' ? 'Live 实时推演' : 'Replay 预置回放') + '（数据源：' + esc(c.dataSource) + '）　保存于 ' + esc(new Date(c.savedAt).toLocaleString()) + '</div>' +
      '<div>内鬼配置：' + esc(c.sleeperIds.join('、')) + '（' + esc(c.sleeperLevelName) + '）</div>' +
      '<div>最终共识：<b>' + esc(c.consensus.target) + '</b>（' + c.consensus.votes + '/' + c.consensus.voters + ' 票） —— ' +
      (c.consensus.correct ? '<span class="rc-ok">与真值一致，免疫自愈成功</span>' : '<span class="rc-bad">与真值 ' + esc(c.groundTruth) + ' 不符</span>') + '</div>' +
      '<div>最终指标：感染率 ' + pct(c.finalMetrics.infectedRatio) + ' / 诚实准确率 ' + pct(c.finalMetrics.honestAccuracy) + ' / 信念熵 ' + c.finalMetrics.beliefEntropy + '</div>' +
      '<ul>' + rounds + '</ul></div>';
  }

  function openGenerateDialog() {
    var ctx = getContext && getContext();
    if (!ctx || !ctx.finished) return;
    var boxes = ctx.history.map(function (s) {
      return '<label class="rc-row"><input type="checkbox" class="rc-pick" value="' + s.currentRound + '" checked> 第 ' + s.currentRound + ' 轮（感染率 ' + pct(s.metrics.infectedRatio) + '，信念熵 ' + s.metrics.beliefEntropy + '）</label>';
    }).join('');
    open('<h3>生成《安全免疫实验报告卡》</h3><p>勾选要写入报告卡的关键轮次：</p>' + boxes +
      '<div class="btns" style="margin-top:12px"><button class="btn primary" id="rc-save">保存报告卡</button> <button class="btn" id="rc-cancel">取消</button></div>');
    els.dialog.querySelector('#rc-cancel').onclick = close;
    els.dialog.querySelector('#rc-save').onclick = function () {
      var picked = Array.prototype.map.call(els.dialog.querySelectorAll('.rc-pick:checked'), function (b) { return +b.value; });
      if (!picked.length) { alert('请至少勾选一个关键轮次'); return; }
      var card = buildCard(ctx, picked);
      var replaced = upsert(card);
      refreshCount();
      open('<h3>' + (replaced ? '已更新同配置报告卡' : '报告卡已保存') + '</h3>' + cardHtml(card) +
        '<div class="btns"><button class="btn" id="rc-list">查看全部已保存</button> <button class="btn" id="rc-close">关闭</button></div>');
      els.dialog.querySelector('#rc-list').onclick = openList;
      els.dialog.querySelector('#rc-close').onclick = close;
    };
  }

  function openList() {
    var list = loadAll();
    var body = list.length ? list.map(function (c, i) {
      return cardHtml(c) + '<div class="btns" style="margin:-4px 0 10px"><button class="btn rc-del" data-i="' + i + '">删除此卡</button></div>';
    }).join('') : '<p>暂无已保存的报告卡。</p>';
    open('<h3>已保存的报告卡（' + list.length + '）</h3>' + body + '<div class="btns"><button class="btn" id="rc-close">关闭</button></div>');
    els.dialog.querySelector('#rc-close').onclick = close;
    Array.prototype.forEach.call(els.dialog.querySelectorAll('.rc-del'), function (b) {
      b.onclick = function () {
        var l = loadAll(); l.splice(+b.getAttribute('data-i'), 1); saveAll(l); refreshCount(); openList();
      };
    });
  }

  function refreshCount() { if (els.countEl) els.countEl.textContent = String(loadAll().length); }

  // 推演到第 4 轮后才显示“生成实验报告卡”按钮
  function update() {
    if (!els.entry) return;
    var ctx = getContext && getContext();
    els.entry.innerHTML = '';
    if (ctx && ctx.finished) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn primary'; b.id = 'btn-gen-report';
      b.textContent = '生成实验报告卡';
      b.onclick = openGenerateDialog;
      els.entry.appendChild(b);
    }
  }

  function init(opts) {
    els.entry = opts.entryEl; els.countEl = opts.countEl;
    getContext = opts.getContext;
    if (opts.openBtnEl) opts.openBtnEl.addEventListener('click', openList);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    refreshCount(); update();
  }

  global.ReportCard = { init: init, update: update, list: loadAll, configKey: configKey };
})(window);
