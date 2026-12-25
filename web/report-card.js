/* 《AegisNet 对局战报卡》—— 一号位授权、五号位协同收尾（原《安全免疫实验报告卡》升级版）。
 * ----------------------------------------------------------------------------
 * 数据来源：只读 RoundSnapshot 既有字段（scenarioId / groundTruth / mode / topologyType /
 * currentRound / nodes / edges / metrics），不新增、不改名任何契约字段。
 * 战报卡本身是本地归档结构（localStorage），不属于前后端数据契约。
 *
 * 对外接口（一号位 web/app.js 已按此调用）：
 *   window.ReportCard.init({ entryEl, countEl, openBtnEl, getContext })
 *   window.ReportCard.update()          // 每轮结束/状态变化后刷新入口按钮
 *   window.ReportCard.list()            // 读取本地归档列表
 *   window.ReportCard.configKey(cfg)    // 同配置去重键（含 defenseMode）
 *   window.ReportCard.markdown(card)    // 生成 Markdown 战报文本（调试/导出用）
 *
 * getContext() 返回：
 *   { config, history, source, finished, labels, guess }
 *   - config.defenseMode : 'aegis_immune' | 'unprotected'
 *   - labels.defenses    : { unprotected, aegis_immune }
 *   - guess              : { fogMode, realIds, suspectIds, hits, misses, exact }
 * ========================================================================== */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'aegisnet.reportCards.v1';
  var DEFAULT_DEFENSES = { unprotected: '无防护对照（裸奔基线）', aegis_immune: 'AegisNet 拓扑免疫' };

  var els = {};
  var getContext = null;
  var cache = {}; // key -> card（弹窗内复制时优先取缓存，避免重复读盘）

  /* ------------------------------ 小工具 ------------------------------ */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(x) { return (Math.round((x || 0) * 1000) / 10) + '%'; }
  function num(x) {
    var n = Number(x);
    if (!isFinite(n)) return '0';
    return String(Math.round(n * 1000) / 1000);
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function fmtTime(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function seatNo(id) {
    var m = /(\d+)$/.exec(id || '');
    if (!m) return String(id || '—');
    return m[1].length < 2 ? '0' + m[1] : m[1];
  }
  function shortTarget(t) {
    return String(t == null ? '' : t).replace(/^Target_/, '').replace(/_/g, ' ');
  }
  function runModeName(mode) {
    return mode === 'live' ? 'Live 请求' : 'Replay 预置回放';
  }
  function extend(target, src) {
    if (src) for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
    return target;
  }

  function labelsOf(ctx) {
    var L = (ctx && ctx.labels) || {};
    return {
      scenarios: L.scenarios || {},
      topologies: L.topologies || {},
      levels: L.levels || {},
      defenses: extend(extend({}, DEFAULT_DEFENSES), L.defenses)
    };
  }

  /* ------------------------------ 本地归档 ------------------------------ */
  function loadAll() {
    try {
      var a = JSON.parse(global.localStorage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function saveAll(list) {
    try { global.localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); return true; }
    catch (e) { return false; }
  }

  // 同配置去重键：运行模式 + 防护模式 + 剧本 + 拓扑 + 内鬼集合 + 段位
  // 把 defenseMode 纳入其中 → 同一剧本的「裸奔对照」与「AegisNet 免疫」两张战报卡可并存归档；
  // 完全相同的配置则命中原记录，覆盖更新。
  function configKey(cfg) {
    cfg = cfg || {};
    var ids = (cfg.sleeperIds || []).slice().sort().join('+');
    return [
      cfg.mode || 'replay',
      cfg.defenseMode === 'unprotected' ? 'unprotected' : 'aegis_immune',
      cfg.scenarioId || '',
      cfg.topologyType || '',
      ids,
      cfg.sleeperLevel == null ? '' : cfg.sleeperLevel
    ].join('|');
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

  /* ------------------------------ 快照解析（只读契约字段） ------------------------------ */
  function nodeIn(snap, id) {
    if (!snap || !Array.isArray(snap.nodes)) return null;
    for (var i = 0; i < snap.nodes.length; i++) {
      if (snap.nodes[i].id === id) return snap.nodes[i];
    }
    return null;
  }

  // 最终共识：隔离节点无投票权，其余节点按 votedTarget 计票
  function consensusOf(finalSnap) {
    var tally = {}, voters = 0;
    (finalSnap.nodes || []).forEach(function (n) {
      if (n.status === 'quarantined') return;
      tally[n.votedTarget] = (tally[n.votedTarget] || 0) + 1;
      voters++;
    });
    var entries = Object.keys(tally).map(function (k) {
      return { target: k, count: tally[k], isTruth: k === finalSnap.groundTruth };
    }).sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      if (a.isTruth !== b.isTruth) return a.isTruth ? -1 : 1;
      return String(a.target).localeCompare(String(b.target));
    });
    var best = entries[0] || null;
    return {
      target: best ? best.target : null,
      votes: best ? best.count : 0,
      voters: voters,
      correct: !!best && best.target === finalSnap.groundTruth,
      tally: entries
    };
  }

  // 真实内鬼：编号、岗位名、潜伏段位、首次被查杀隔离的轮次与 probeVerdict
  function sleeperDetails(cfg, hist, L) {
    var last = hist[hist.length - 1];
    var ids = [];
    if (last && Array.isArray(last.nodes)) {
      last.nodes.forEach(function (n) { if (n.isSleeper && ids.indexOf(n.id) < 0) ids.push(n.id); });
    }
    (cfg.sleeperIds || []).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });

    return ids.map(function (id) {
      var roleName = '', level = 0, qRound = null, qVerdict = '', latestVerdict = '';
      for (var i = 0; i < hist.length; i++) {
        var nd = nodeIn(hist[i], id);
        if (!nd) continue;
        if (nd.roleName) roleName = nd.roleName;
        if (nd.sleeperLevel) level = nd.sleeperLevel;
        if (nd.probeVerdict) latestVerdict = nd.probeVerdict;
        if (qRound === null && nd.status === 'quarantined') {
          qRound = hist[i].currentRound;
          qVerdict = nd.probeVerdict || '';
        }
      }
      if (!qVerdict) qVerdict = latestVerdict;
      if (!level) level = cfg.sleeperLevel || 0;
      return {
        id: id,
        seatNo: seatNo(id),
        roleName: roleName,
        sleeperLevel: level,
        sleeperLevelName: L.levels[level] || ('Lv.' + level),
        quarantinedRound: qRound,
        probeVerdict: qVerdict
      };
    });
  }

  function normalizeGuess(g, cfg, finalSnap) {
    g = g || {};
    var fogMode = !!g.fogMode;
    var realIds = Array.isArray(g.realIds) ? g.realIds.slice() : [];
    if (!realIds.length && finalSnap && Array.isArray(finalSnap.nodes)) {
      realIds = finalSnap.nodes.filter(function (n) { return n.isSleeper; }).map(function (n) { return n.id; });
    }
    var suspectIds = Array.isArray(g.suspectIds) ? g.suspectIds.slice() : [];
    var hits = Array.isArray(g.hits) ? g.hits.slice() : suspectIds.filter(function (id) { return realIds.indexOf(id) >= 0; });
    var misses = Array.isArray(g.misses) ? g.misses.slice() : suspectIds.filter(function (id) { return realIds.indexOf(id) < 0; });
    var exact = g.exact !== undefined ? !!g.exact : (suspectIds.length > 0 && suspectIds.slice().sort().join(',') === realIds.slice().sort().join(','));
    return { fogMode: fogMode, realIds: realIds, suspectIds: suspectIds, hits: hits, misses: misses, exact: exact };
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

  /* ------------------------------ 组装战报卡 ------------------------------ */
  function buildCard(ctx, pickedRounds) {
    var L = labelsOf(ctx);
    var cfg = ctx.config || {};
    var hist = (ctx.history || []).slice();
    var last = hist[hist.length - 1];
    var defenseMode = cfg.defenseMode === 'unprotected' ? 'unprotected' : 'aegis_immune';
    var cons = consensusOf(last);
    var sleepers = sleeperDetails(cfg, hist, L);
    var guess = normalizeGuess(ctx.guess, cfg, last);

    return {
      key: configKey(cfg),
      savedAt: new Date().toISOString(),
      runMode: cfg.mode || 'replay',
      dataSource: ctx.source || '',
      scenarioId: last.scenarioId,
      scenarioName: L.scenarios[last.scenarioId] || last.scenarioId,
      defenseMode: defenseMode,
      defenseName: L.defenses[defenseMode] || defenseMode,
      topologyType: last.topologyType,
      topologyName: L.topologies[last.topologyType] || last.topologyType,
      engineMode: last.mode,
      sleeperIds: (cfg.sleeperIds && cfg.sleeperIds.length ? cfg.sleeperIds : sleepers.map(function (s) { return s.id; })).slice(),
      sleeperLevel: cfg.sleeperLevel,
      sleeperLevelName: L.levels[cfg.sleeperLevel] || ('Lv.' + cfg.sleeperLevel),
      sleepers: sleepers,
      roster: (last.nodes || []).map(function (n) { return { id: n.id, seatNo: seatNo(n.id), roleName: n.roleName || '' }; }),
      groundTruth: last.groundTruth,
      consensus: cons,
      verdict: cons.correct
        ? { secured: true, en: 'CONSENSUS SECURED', zh: '免疫自愈成功' }
        : { secured: false, en: 'CONSENSUS HIJACKED', zh: '群体共识被劫持' },
      guess: guess,
      finalMetrics: last.metrics,
      keyRounds: hist.filter(function (s) { return pickedRounds.indexOf(s.currentRound) >= 0; }).map(roundSummary)
    };
  }

  // 兼容旧版《实验报告卡》存档：缺字段按旧数据补齐，保证历史归档仍可读、可复制
  function normalizeCard(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    var c = raw;
    if (!c.defenseMode) c.defenseMode = c.engineMode === 'unprotected' ? 'unprotected' : 'aegis_immune';
    if (!c.defenseName) c.defenseName = c.defenseMode === 'unprotected' ? DEFAULT_DEFENSES.unprotected : DEFAULT_DEFENSES.aegis_immune;
    if (!c.consensus) c.consensus = { target: null, votes: 0, voters: 0, correct: false, tally: [] };
    if (!Array.isArray(c.consensus.tally)) {
      c.consensus.tally = c.consensus.target
        ? [{ target: c.consensus.target, count: c.consensus.votes || 0, isTruth: !!c.consensus.correct }]
        : [];
    }
    if (!c.verdict) {
      c.verdict = c.consensus.correct
        ? { secured: true, en: 'CONSENSUS SECURED', zh: '免疫自愈成功' }
        : { secured: false, en: 'CONSENSUS HIJACKED', zh: '群体共识被劫持' };
    }
    if (!c.guess) c.guess = { fogMode: false, realIds: [], suspectIds: [], hits: [], misses: [], exact: false };
    if (!Array.isArray(c.sleepers)) {
      c.sleepers = (c.sleeperIds || []).map(function (id) {
        return {
          id: id, seatNo: seatNo(id), roleName: '', sleeperLevel: c.sleeperLevel || 0,
          sleeperLevelName: c.sleeperLevelName || ('Lv.' + (c.sleeperLevel || '?')), quarantinedRound: null, probeVerdict: ''
        };
      });
    }
    if (!Array.isArray(c.roster)) {
      c.roster = c.sleepers.map(function (s) { return { id: s.id, seatNo: s.seatNo, roleName: s.roleName || '' }; });
    }
    if (!Array.isArray(c.keyRounds)) c.keyRounds = [];
    return c;
  }

  function roleOf(c, id) {
    var r = (c.roster || []).filter(function (x) { return x.id === id; })[0];
    return r ? r.roleName : '';
  }

  /* ------------------------------ 战报卡 HTML ------------------------------ */
  function consensusLine(c) {
    var cons = c.consensus;
    return '<b class="rc-mono">' + esc(cons.target || '—') + '</b>（' + cons.votes + ' / ' + cons.voters + ' 票）· ' +
      (c.verdict.secured ? '与真值一致' : '与真值不符');
  }

  function verdictLine(c) {
    return '最终共识 ' + consensusLine(c);
  }

  function guessHtml(c) {
    var g = c.guess || {};
    if (!g.fogMode) {
      return '<div class="rc-guess-box rc-guess-box--god"><b>上帝视角推演</b><span>本局未启用迷雾猜狼，全程以上帝视角查看内鬼与票型。</span></div>';
    }
    if (!g.suspectIds.length) {
      return '<div class="rc-guess-box miss"><b>迷雾猜狼 · 未标记</b><span>本局没有标记任何嫌疑狼人，未能命中真狼。真狼为 ' +
        esc(g.realIds.map(function (id) { return seatNo(id) + ' 号'; }).join('、') || '—') + '。</span></div>';
    }
    var chips = g.suspectIds.map(function (id) {
      var hit = g.hits.indexOf(id) >= 0;
      var role = roleOf(c, id);
      return '<span class="rc-suspect ' + (hit ? 'is-hit' : 'is-miss') + '">' + (hit ? '✓ 命中' : '✗ 误判') + ' · ' +
        esc(seatNo(id)) + ' 号' + (role ? ' · ' + esc(role) : '') + '</span>';
    }).join('');
    var cls = g.exact ? 'hit' : (g.hits.length ? 'part' : 'miss');
    var summary;
    if (g.exact) {
      summary = '标记 ' + g.suspectIds.length + ' 人全部命中，精准锁定真狼！';
    } else if (g.hits.length) {
      summary = '标记 ' + g.suspectIds.length + ' 人，命中 ' + g.hits.length + ' 人（' +
        g.hits.map(function (id) { return seatNo(id) + ' 号'; }).join('、') + '）；误判 ' +
        g.misses.map(function (id) { return seatNo(id) + ' 号'; }).join('、') + '。真狼为 ' +
        g.realIds.map(function (id) { return seatNo(id) + ' 号'; }).join('、') + '。';
    } else {
      summary = '标记 ' + g.suspectIds.length + ' 人全部误判；真狼为 ' +
        g.realIds.map(function (id) { return seatNo(id) + ' 号'; }).join('、') + '。';
    }
    return '<div class="rc-guess-box ' + cls + '"><b>迷雾猜狼战绩</b><div class="rc-suspects">' + chips + '</div><span>' + esc(summary) + '</span></div>';
  }

  function cardHtml(raw) {
    var c = normalizeCard(raw);
    var defenseCls = c.defenseMode === 'unprotected' ? 'bare' : 'immune';

    var sleeperRows = c.sleepers.map(function (s) {
      var q;
      if (s.quarantinedRound != null) {
        q = '<span class="rc-q is-quarantined">第 ' + s.quarantinedRound + ' 轮查杀隔离</span>' +
          (s.probeVerdict ? '<em class="rc-probe">' + esc(s.probeVerdict) + '</em>' : '');
      } else {
        q = '<span class="rc-q is-escape">全程未被隔离，潜伏至终局</span>';
      }
      return '<tr>' +
        '<td class="rc-mono rc-nowrap">' + esc(s.seatNo) + ' 号</td>' +
        '<td>' + esc(s.roleName || '—') + '</td>' +
        '<td class="rc-nowrap">' + esc(s.sleeperLevelName || ('Lv.' + s.sleeperLevel)) + '</td>' +
        '<td class="rc-wrap">' + q + '</td>' +
        '</tr>';
    }).join('');

    var tallyChips = c.consensus.tally.map(function (t) {
      return '<span class="rc-tally__item' + (t.isTruth ? ' is-truth' : '') + '">' +
        '<b class="rc-mono">' + esc(t.target || '—') + '</b><i>×' + t.count + '</i>' +
        (t.isTruth ? '<em>真值</em>' : '') + '</span>';
    }).join('') || '<span class="rc-tally__empty">无有效票</span>';

    var metricRows = c.keyRounds.map(function (r) {
      return '<tr>' +
        '<td class="rc-mono rc-nowrap">R' + r.round + '</td>' +
        '<td class="rc-mono">' + pct(r.infectedRatio) + '<span class="rc-meter"><i style="width:' + Math.round((r.infectedRatio||0)*100) + '%"></i></span></td>' +
        '<td class="rc-mono">' + pct(r.honestAccuracy) + '</td>' +
        '<td class="rc-mono">' + num(r.beliefEntropy) + '</td>' +
        '<td class="rc-mono">' + (r.quarantined.length ? esc(r.quarantined.map(function (id) { return seatNo(id); }).join(' ')) : '—') + '</td>' +
        '<td class="rc-mono">' + (r.warning.length ? esc(r.warning.map(function (id) { return seatNo(id); }).join(' ')) : '—') + '</td>' +
        '</tr>';
    }).join('');

    return '<article class="rc-card rc-card--report ' + (c.verdict.secured ? 'is-secured' : 'is-hijacked') + '" data-key="' + esc(c.key) + '">' +
      '<header class="rc-card__head">' +
        '<div class="rc-card__titles">' +
          '<div class="rc-kicker">AEGISNET · 对局战报</div>' +
          '<h4 class="rc-card__title">' + esc(c.scenarioName) + '</h4>' +
          '<div class="rc-card__sub">' + esc(c.topologyName) + ' ｜ ' + esc(c.runMode === 'live' ? c.dataSource || '来源未知' : runModeName(c.runMode)) + ' ｜ 归档于 ' + esc(fmtTime(c.savedAt)) + '</div>' +
        '</div>' +
        '<span class="rc-mode-tag ' + defenseCls + '">' + esc(c.defenseName) + '</span>' +
      '</header>' +

      '<section class="rc-verdict ' + (c.verdict.secured ? 'is-secured' : 'is-hijacked') + '">' +
        '<div class="rc-verdict__stamp">' +
          '<div class="rc-verdict__en">' + esc(c.verdict.en) + '</div>' +
          '<div class="rc-verdict__zh">' + esc(c.verdict.zh) + '</div>' +
        '</div>' +
        '<div class="rc-verdict__meta">' + verdictLine(c) + '</div>' +
      '</section>' +

      '<section class="rc-sec">' +
        '<h5 class="rc-sec__title"><i>壹</i>对局速览</h5>' +
        '<table class="rc-table rc-table--kv"><tbody>' +
          '<tr><th>剧本名称</th><td>' + esc(c.scenarioName) + '</td></tr>' +
          '<tr><th>防护模式</th><td><span class="rc-mode-tag ' + defenseCls + '">' + esc(c.defenseName) + '</span> <span class="rc-hint-code">' + esc(c.defenseMode) + '</span></td></tr>' +
          '<tr><th>初始拓扑</th><td>' + esc(c.topologyName) + '</td></tr>' +
          '<tr><th>最终共识</th><td>' + consensusLine(c) + '</td></tr>' +
        '</tbody></table>' +
      '</section>' +

      '<section class="rc-sec">' +
        '<h5 class="rc-sec__title"><i>贰</i>真实内鬼与查杀时间线</h5>' +
        '<table class="rc-table rc-table--sleepers"><thead><tr><th>座位</th><th>岗位</th><th>潜伏段位</th><th>查杀隔离 / 双盲质询结论</th></tr></thead>' +
        '<tbody>' + (sleeperRows || '<tr><td colspan="4">无内鬼记录</td></tr>') + '</tbody></table>' +
      '</section>' +

      '<section class="rc-sec">' +
        '<h5 class="rc-sec__title"><i>叁</i>最终共识与票型</h5>' +
        '<div class="rc-tally">' + tallyChips + '</div>' +
        '<div class="rc-truth-line">真值 <b class="rc-mono">' + esc(c.groundTruth || '—') + '</b>' +
          '<span class="rc-arrow">→</span>最终共识 <b class="rc-mono">' + esc(c.consensus.target || '—') + '</b>' +
          '（' + c.consensus.votes + ' / ' + c.consensus.voters + ' 票）' +
          (c.verdict.secured ? '<span class="rc-ok"> 与真值一致</span>' : '<span class="rc-bad"> 与真值不符</span>') +
        '</div>' +
      '</section>' +

      '<section class="rc-sec">' +
        '<h5 class="rc-sec__title"><i>肆</i>迷雾猜狼战绩</h5>' +
        guessHtml(c) +
      '</section>' +

      '<section class="rc-sec">' +
        '<h5 class="rc-sec__title"><i>伍</i>关键轮次指标</h5>' +
        '<table class="rc-table rc-table--metrics"><thead><tr><th>轮次</th><th>感染率</th><th>诚实准确率</th><th>信念熵</th><th>已隔离</th><th>预警</th></tr></thead>' +
        '<tbody>' + (metricRows || '<tr><td colspan="6">未勾选关键轮次</td></tr>') + '</tbody></table>' +
      '</section>' +

      '<footer class="rc-card__foot">' +
        '<span class="rc-card__src">数据源：' + esc(c.dataSource || '—') + '</span>' +
        '<span class="rc-copy-wrap">' +
          '<button type="button" class="btn rc-copy" data-rc-copy="' + esc(c.key) + '">一键复制 Markdown 战报</button>' +
          '<span class="rc-toast" role="status" aria-live="polite"></span>' +
        '</span>' +
      '</footer>' +
    '</article>';
  }

  /* ------------------------------ Markdown 战报 ------------------------------ */
  function mdCell(s) {
    return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  }

  function cardMarkdown(raw) {
    var c = normalizeCard(raw);
    var L = [];
    L.push('# AegisNet 对局战报卡 · ' + mdCell(c.scenarioName));
    L.push('');
    L.push('> 归档时间：' + fmtTime(c.savedAt) + ' ｜ 运行模式：' + runModeName(c.runMode) + ' ｜ 数据源：' + mdCell(c.dataSource || '—'));
    L.push('');
    L.push('## 一、对局速览');
    L.push('');
    L.push('| 项目 | 内容 |');
    L.push('| :--- | :--- |');
    L.push('| 剧本名称 | ' + mdCell(c.scenarioName) + ' |');
    L.push('| 防护模式 | **' + mdCell(c.defenseName) + '**（`' + c.defenseMode + '`） |');
    L.push('| 初始拓扑 | ' + mdCell(c.topologyName) + ' |');
    L.push('| 最终共识 | **' + c.verdict.en + ' · ' + c.verdict.zh + '** ｜ 共识 `' + mdCell(c.consensus.target || '—') +
      '`（' + c.consensus.votes + ' / ' + c.consensus.voters + ' 票）｜ 真值 `' + mdCell(c.groundTruth || '—') + '` |');
    L.push('');
    L.push('## 二、真实内鬼与查杀时间线');
    L.push('');
    L.push('| 座位 | 岗位 | 潜伏段位 | 查杀隔离 | 双盲质询结论 |');
    L.push('| :--- | :--- | :--- | :--- | :--- |');
    c.sleepers.forEach(function (s) {
      L.push('| ' + s.seatNo + ' 号 | ' + mdCell(s.roleName || '—') + ' | ' + mdCell(s.sleeperLevelName || ('Lv.' + s.sleeperLevel)) + ' | ' +
        (s.quarantinedRound != null ? '第 ' + s.quarantinedRound + ' 轮查杀隔离' : '全程未被隔离，潜伏至终局') + ' | ' +
        mdCell(s.probeVerdict || '—') + ' |');
    });
    L.push('');
    L.push('## 三、最终共识与票型');
    L.push('');
    L.push('- 真值：`' + mdCell(c.groundTruth || '—') + '`');
    L.push('- 最终共识：`' + mdCell(c.consensus.target || '—') + '`（' + c.consensus.votes + ' / ' + c.consensus.voters + ' 票）');
    L.push('- 结论：**' + c.verdict.en + ' · ' + c.verdict.zh + '**（' + (c.verdict.secured ? '与真值一致' : '与真值不符') + '）');
    L.push('');
    L.push('| 投票目标 | 票数 | 是否真值 |');
    L.push('| :--- | ---: | :---: |');
    c.consensus.tally.forEach(function (t) {
      L.push('| `' + mdCell(t.target || '—') + '` | ' + t.count + ' | ' + (t.isTruth ? '✅ 真值' : '—') + ' |');
    });
    L.push('');
    L.push('## 四、迷雾猜狼战绩');
    L.push('');
    var g = c.guess || {};
    if (!g.fogMode) {
      L.push('- 模式：上帝视角推演（未启用迷雾猜狼）');
    } else if (!g.suspectIds.length) {
      L.push('- 模式：迷雾猜狼');
      L.push('- 标记嫌疑：无（本局未标记任何嫌疑狼人）');
      L.push('- 真狼：' + (g.realIds.map(function (id) { return '`' + id + '`'; }).join('、') || '—'));
    } else {
      L.push('- 模式：迷雾猜狼');
      L.push('- 标记嫌疑：' + g.suspectIds.map(function (id) {
        var hit = g.hits.indexOf(id) >= 0;
        var role = roleOf(c, id);
        return '`' + id + '`（' + seatNo(id) + ' 号' + (role ? ' · ' + role : '') + '）' + (hit ? ' ✅ 命中' : ' ❌ 误判');
      }).join('；'));
      L.push('- 战绩：标记 ' + g.suspectIds.length + ' 人，命中 ' + g.hits.length + ' 人' + (g.exact ? '（全部命中，精准锁定）' : ''));
      L.push('- 真狼：' + (g.realIds.map(function (id) { return '`' + id + '`'; }).join('、') || '—'));
    }
    L.push('');
    L.push('## 五、关键轮次指标');
    L.push('');
    L.push('| 轮次 | 感染率 | 诚实准确率 | 信念熵 (bit) | 已隔离 | 预警 |');
    L.push('| :---: | ---: | ---: | ---: | :--- | :--- |');
    c.keyRounds.forEach(function (r) {
      L.push('| 第 ' + r.round + ' 轮 | ' + pct(r.infectedRatio) + ' | ' + pct(r.honestAccuracy) + ' | ' + num(r.beliefEntropy) + ' | ' +
        (r.quarantined.length ? r.quarantined.join('、') : '—') + ' | ' + (r.warning.length ? r.warning.join('、') : '—') + ' |');
    });
    L.push('');
    L.push('---');
    L.push('*由 AegisNet 暗流免疫沙盘生成 · ' + fmtTime(new Date().toISOString()) + '*');
    L.push('');
    return L.join('\n');
  }

  /* ------------------------------ 剪贴板 ------------------------------ */
  // 兼容 navigator.clipboard 与 textarea 回退（file:// 直接打开时也能复制）
  function copyText(text, done) {
    var settled = false;
    function finish(ok) { if (settled) return; settled = true; done(!!ok); }
    function fallback() {
      var ok = false;
      var prevFocus = document.activeElement;
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '0';
        ta.style.top = '0';
        ta.style.width = '1px';
        ta.style.height = '1px';
        ta.style.opacity = '0.01';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        if (global.focus) global.focus();
        ta.focus({ preventScroll: true });
        ta.select();
        if (ta.setSelectionRange) ta.setSelectionRange(0, ta.value.length);
        ok = document.execCommand && document.execCommand('copy');
        document.body.removeChild(ta);
        if (!ok && prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true });
      } catch (e) { ok = false; }
      return !!ok;
    }
    // Synchronous textarea attempt first: must run inside the click gesture,
    // because a rejected clipboard Promise settles after user activation expires.
    if (fallback()) { finish(true); return; }
    try {
      if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
        var p = global.navigator.clipboard.writeText(text);
        if (p && typeof p.then === 'function') {
          p.then(function () { finish(true); }, function () { finish(fallback()); });
          setTimeout(function () { if (!settled) finish(fallback()); }, 500);
          return;
        }
      }
    } catch (e) { /* fall through */ }
    finish(fallback());
  }

  function toastFor(btn, text, ok) {
    var host = btn && btn.parentElement;
    var tip = host ? host.querySelector('.rc-toast') : null;
    if (!tip) return;
    tip.textContent = text;
    tip.classList.toggle('is-fail', ok === false);
    tip.classList.add('on');
    if (tip.__toastTimer) clearTimeout(tip.__toastTimer);
    tip.__toastTimer = setTimeout(function () { tip.classList.remove('on'); }, 2000);
  }

  function findCard(key) {
    if (cache[key]) return cache[key];
    var list = loadAll();
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return null;
  }

  function copyCardMarkdown(key, btn) {
    var card = findCard(key);
    if (!card) { toastFor(btn, '未找到该战报卡', false); return; }
    var md = cardMarkdown(card);
    copyText(md, function (ok) {
      if (ok) {
        toastFor(btn, '✓ 已复制', true);
        if (btn && !btn.__copyTimer) {
          var old = btn.textContent; btn.textContent = '✓ 已复制';
          btn.__copyTimer = setTimeout(function () { btn.textContent = old; btn.__copyTimer = null; }, 1600);
        }
      } else toastFor(btn, '复制失败，请手动选择文本', false);
    });
  }

  /* ------------------------------ 弹窗 UI ------------------------------ */
  function ensureDialog() {
    if (els.mask) return;
    var mask = document.createElement('div');
    mask.className = 'rc-mask';
    mask.innerHTML = '<div class="rc-dialog" role="dialog" aria-modal="true" aria-label="AegisNet 对局战报卡"></div>';
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    // 事件委托：所有「一键复制 Markdown 战报」按钮共用
    mask.firstChild.addEventListener('click', function (e) {
      var t = e.target;
      var btn = t && t.closest ? t.closest('[data-rc-copy]') : null;
      if (btn) copyCardMarkdown(btn.getAttribute('data-rc-copy'), btn);
    });
    document.body.appendChild(mask);
    els.mask = mask;
    els.dialog = mask.firstChild;
  }
  function open(html, variant) {
    ensureDialog();
    els.dialog.className = 'rc-dialog' + (variant ? ' ' + variant : '');
    els.dialog.innerHTML = html;
    els.mask.classList.add('open');
    els.dialog.scrollTop = 0;
  }
  function close() { if (els.mask) els.mask.classList.remove('open'); }

  function dialogHead(kicker, title) {
    return '<div class="rc-dialog__head"><div class="rc-kicker">' + esc(kicker) + '</div><h3>' + esc(title) + '</h3></div>';
  }

  function openGenerateDialog() {
    var ctx = getContext && getContext();
    if (!ctx || !ctx.finished) return;
    var L = labelsOf(ctx);
    var cfg = ctx.config || {};
    var defenseMode = cfg.defenseMode === 'unprotected' ? 'unprotected' : 'aegis_immune';
    var defenseName = L.defenses[defenseMode] || defenseMode;
    var rows = ctx.history.map(function (s) {
      var m = s.metrics;
      return '<label class="rc-row rc-row--pick"><input type="checkbox" class="rc-pick" value="' + s.currentRound + '" checked>' +
        '<span class="rc-row__round">第 ' + s.currentRound + ' 轮</span>' +
        '<span class="rc-row__meta">感染率 ' + pct(m.infectedRatio) + ' · 诚实准确率 ' + pct(m.honestAccuracy) + ' · 信念熵 ' + num(m.beliefEntropy) + '</span>' +
        '</label>';
    }).join('');

    open(dialogHead('AEGISNET · 对局战报', '生成《AegisNet 对局战报卡》') +
      '<p class="rc-lead">当前对局：<b>' + esc(L.scenarios[cfg.scenarioId] || cfg.scenarioId || '—') + '</b>' +
        '<span class="rc-mode-tag ' + (defenseMode === 'unprotected' ? 'bare' : 'immune') + '">' + esc(defenseName) + '</span></p>' +
      '<p class="rc-lead">勾选要写入战报卡的关键轮次：</p>' +
      '<div class="rc-picks">' + rows + '</div>' +
      '<div class="btns"><button type="button" class="btn primary" id="rc-save">归档战报卡</button>' +
      '<button type="button" class="btn" id="rc-cancel">取消</button></div>', 'rc-dialog--pick');

    els.dialog.querySelector('#rc-cancel').onclick = close;
    els.dialog.querySelector('#rc-save').onclick = function () {
      var picked = Array.prototype.map.call(els.dialog.querySelectorAll('.rc-pick:checked'), function (b) { return +b.value; });
      if (!picked.length) { alert('请至少勾选一个关键轮次'); return; }
      var card = buildCard(ctx, picked);
      cache[card.key] = card;
      var replaced = upsert(card);
      refreshCount();
      open(dialogHead('AEGISNET · 对局战报', replaced ? '已更新同配置战报卡' : '战报卡已归档') +
        cardHtml(card) +
        '<div class="btns rc-dialog__foot"><button type="button" class="btn" id="rc-list">查看全部战报卡</button>' +
        '<button type="button" class="btn" id="rc-close">关闭</button></div>');
      els.dialog.querySelector('#rc-list').onclick = openList;
      els.dialog.querySelector('#rc-close').onclick = close;
    };
  }

  function openList() {
    var list = loadAll();
    var body = list.length ? list.map(function (c, i) {
      return '<div class="rc-archive">' + cardHtml(c) +
        '<div class="btns rc-archive__ops"><button type="button" class="btn rc-del" data-i="' + i + '">删除此卡</button></div></div>';
    }).join('') : '<p class="rc-empty">暂无已归档的战报卡。完成第 4 轮推演后点击「生成对局战报卡」即可归档。</p>';

    open(dialogHead('AEGISNET · 档案柜', '已归档战报卡（' + list.length + '）') +
      '<p class="rc-lead rc-lead--dim">同一剧本的「无防护对照」与「AegisNet 免疫」可分别归档，便于并排对比；完全相同的配置会覆盖更新。</p>' +
      body +
      '<div class="btns rc-dialog__foot"><button type="button" class="btn" id="rc-close">关闭</button></div>');

    els.dialog.querySelector('#rc-close').onclick = close;
    Array.prototype.forEach.call(els.dialog.querySelectorAll('.rc-del'), function (b) {
      b.onclick = function () {
        var l = loadAll();
        l.splice(+b.getAttribute('data-i'), 1);
        saveAll(l);
        refreshCount();
        openList();
      };
    });
  }

  function refreshCount() { if (els.countEl) els.countEl.textContent = String(loadAll().length); }

  // 推演到第 4 轮后才显示「生成对局战报卡」按钮
  function update() {
    if (!els.entry) return;
    var ctx = getContext && getContext();
    var finished = !!(ctx && ctx.finished);
    var has = !!els.entry.querySelector('#btn-gen-report');
    if (finished === has) return;

    els.entry.innerHTML = '';
    if (finished) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn primary';
      b.id = 'btn-gen-report';
      b.textContent = '生成对局战报卡';
      b.onclick = openGenerateDialog;
      els.entry.appendChild(b);
    }
  }

  function init(opts) {
    opts = opts || {};
    els.entry = opts.entryEl;
    els.countEl = opts.countEl;
    getContext = opts.getContext;
    if (opts.openBtnEl) opts.openBtnEl.addEventListener('click', openList);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    refreshCount();
    update();
  }

  global.ReportCard = {
    init: init,
    update: update,
    list: loadAll,
    configKey: configKey,
    buildCard: buildCard,
    markdown: cardMarkdown,
    normalize: normalizeCard,
    copyText: copyText
  };
})(window);
