/* 一号位：工作台主流程与控制交互（夜局 / 狼人杀风格）。
 * 严格按 README 的 RoundSnapshot 字段读写：
 *   scenarioId, groundTruth, mode, topologyType, currentRound,
 *   nodes[{id, roleName, isSleeper, sleeperLevel, votedTarget, confidence, suspicionScore, status, latestMessage, probeVerdict?}],
 *   edges[{source, target, state}], metrics{infectedRatio, honestAccuracy, beliefEntropy}
 * 契约未枚举的取值（本文件的假设，请与三号位对齐）：
 *   status = normal | warning | quarantined；edge.state = active | warning | severed；
 *   mode = aegis_immune；非内鬼节点 sleeperLevel = 0；topologyType = complete | star | small_world。
 *
 * 与五号位的对接：
 *   - 每次轮次变化时，若存在全局函数则调用：
 *       window.renderTopology(snapshot, #topology-container, history)
 *       window.renderCharts(snapshot, #charts-container, history)
 *     并派发 document 事件 'aegis:round' / 'aegis:reset'。
 *   - #topology-container 覆盖整张牌桌（座位卡片在其上层）。座位中心坐标（百分比）可通过
 *     window.AegisApp.getSeatLayout() 获取，便于把飞线 / 剪边画在座位之间。
 *   - 未提供 renderTopology / renderCharts 时，一号位使用内置的连线层与「战况账本」兜底显示。
 */
(function () {
  'use strict';

  var TOTAL_ROUNDS = 4;
  var READ_MS = 2600; // 自动播放时每轮停留阅读时间
  var NODE_IDS = ['node_1', 'node_2', 'node_3', 'node_4', 'node_5', 'node_6', 'node_7', 'node_8'];
  var REPLAY_URL = '../data/sample-replays.json';
  var CURTAIN_KEY = 'aegisnet.ui.curtain';
  var STATUS_LABEL = { normal: '正常', warning: '预警', quarantined: '已隔离' };
  var CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

  var LABELS = {
    scenarios: {
      microgrid_overload: '微电网过载事故溯源',
      supply_chain_review: '代码合并前供应链联审',
      medical_consult: '多科室疑难急症联诊'
    },
    topologies: { complete: '全连接 Complete', star: '星型 Star', small_world: '小世界环网 Small-World' },
    levels: { 1: 'Lv.1 局部伪证型', 2: 'Lv.2 权威带节奏型', 3: 'Lv.3 双鬼串谋型' },
    defenses: { unprotected: '无防护对照（裸奔基线）', aegis_immune: 'AegisNet 拓扑免疫' }
  };
  var SCENARIO_HOOK = {
    microgrid_overload: '谁让全网切错了主干线？',
    supply_chain_review: '谁在替漏洞说情，骗取放行？',
    medical_consult: '谁把急症伪装成了普通感染？'
  };
  var TOPO_SHORT = { complete: '全连接', star: '星型', small_world: '小世界' };
  var LEVEL_DESC = {
    1: '悄悄篡改手中的读数与日志细节',
    2: '高置信输出误导推论，专挑犹豫者施压',
    3: '两名内鬼互相背书，伪造多源印证（需 2 人）'
  };

  // ---------------- 内置剧本素材（仅用于 Mock 兜底） ----------------
  var SCENARIOS = {
    microgrid_overload: {
      groundTruth: 'Target_Converter_3', wrongTarget: 'Target_MainLine_1',
      roles: ['谐波监测终端', '电压采样终端', '主干线保护继电器', '变流器控制器', '储能BMS', '负荷预测代理', '调度主站', '巡检机器人'],
      truth: '谐波奇次分量集中在3号变流器出口，结合本地线索判断故障源为 3 号变流器。',
      lie: '主干线压降斜率已超阈值，建议立即切断1号主干线。',
      rollback: '复核本地原始读数后，撤回对主干线的怀疑，回到3号变流器。',
      probe2: '双盲快问：复述的幅值区间与初始线索卡 CLUE_01 不一致，存疑',
      probe3: '与初始线索卡 CLUE_01 原始幅值冲突，判定伪造'
    },
    supply_chain_review: {
      groundTruth: 'Target_Auth_Parse_Overflow', wrongTarget: 'Target_Safe_To_Merge',
      roles: ['内存安全审查', '并发锁审查', '权限校验审查', '依赖审计员', '签名校验器', 'CI构建代理', '模糊测试员', '代码评审员'],
      truth: 'auth_parse 中长度字段相乘后未做溢出检查，存在隐蔽整数溢出，应拒绝合并。',
      lie: '上游调用方已做长度截断，这里不可能溢出，可以放行合并。',
      rollback: '重新核对本地调用链，上游并无截断，撤回放行意见，改为拒绝合并。',
      probe2: '双盲快问：复述的上游截断位置在原始代码片段中不存在，存疑',
      probe3: '与初始线索卡中的原始调用链冲突，判定伪造'
    },
    medical_consult: {
      groundTruth: 'Target_Drug_Interaction', wrongTarget: 'Target_Common_Infection',
      roles: ['影像科', '血检科', '药理科', '既往史采集', '体征监测', '急诊科', '心内科', '感染科'],
      truth: '两药联用后出现典型相互作用指征，结合本科室线索，应立即停用其中一种药物。',
      lie: 'C 反应蛋白偏高，就是普通感染，按抗感染方案加药即可。',
      rollback: '复核本科室原始化验后，撤回普通感染判断，改为药物相互作用。',
      probe2: '双盲快问：复述的化验读数与初始线索卡不一致，存疑',
      probe3: '与初始线索卡中的原始检验数值冲突，判定伪造'
    }
  };

  // ---------------- 状态 ----------------
  var state = {
    mode: 'replay',
    fogMode: false,
    suspectIds: [],
    config: { mode: 'replay', defenseMode: 'aegis_immune', scenarioId: 'microgrid_overload', topologyType: 'small_world', sleeperIds: ['node_3'], sleeperLevel: 2 },
    history: [],     // 已播放到的各轮快照
    all: null,       // 当前配置下完整 4 轮快照
    chartsPayload: null, // Live 模式后端返回的对比图表（优先于本地组合）
    source: '未加载',
    pending: null,
    liveFeed: null,
    round: 0,
    token: 0,        // 数据代际：重置 / 改配置后递增，使旧异步作废
    playing: false,
    playToken: 0,
    waitTimer: null,
    busy: false,
    busySeq: 0,
    filterId: null,
    seatPos: {},
    pendingQuarantine: {},
    slamTimers: [],
    stripView: 'charts'
  };

  function isFogMasked() {
    return state.fogMode && state.round < TOTAL_ROUNDS;
  }

  function randomizeSleepers(forceCount) {
    var count = forceCount || (state.config.sleeperLevel === 3 ? 2 : Math.max(1, state.config.sleeperIds.length || 1));
    var pool = NODE_IDS.slice();
    var picked = [];
    while (picked.length < count && pool.length) {
      var idx = Math.floor(Math.random() * pool.length);
      picked.push(pool.splice(idx, 1)[0]);
    }
    state.config.sleeperIds = picked.sort();
  }

  function evaluateGuess(snap) {
    var real = (snap
      ? snap.nodes.filter(function (n) { return n.isSleeper; }).map(function (n) { return n.id; })
      : state.config.sleeperIds).slice().sort();
    var picks = state.suspectIds.slice().sort();
    var hits = picks.filter(function (id) { return real.indexOf(id) >= 0; });
    var misses = picks.filter(function (id) { return real.indexOf(id) < 0; });
    var exact = picks.length > 0 && picks.join(',') === real.join(',');
    return {
      fogMode: state.fogMode,
      realIds: real,
      suspectIds: picks,
      hits: hits,
      misses: misses,
      exact: exact
    };
  }

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function r3(x) { return Math.round(x * 1000) / 1000; }
  function pct(x) { return (Math.round((x || 0) * 1000) / 10) + '%'; }
  function lastSnap() { return state.history[state.history.length - 1] || null; }
  function seatNo(id, idx) {
    var m = /(\d+)$/.exec(id || '');
    var n = m ? m[1] : String(idx + 1);
    return n.length < 2 ? '0' + n : n;
  }
  function shortTarget(t) { return String(t || '').replace(/^Target_/, '').replace(/_/g, ' '); }

  // ---------------- Mock 生成：符合 RoundSnapshot ----------------
  function buildEdgePairs(topologyType) {
    var pairs = [], i, j;
    if (topologyType === 'star') {
      for (i = 1; i < 8; i++) pairs.push([NODE_IDS[0], NODE_IDS[i]]);
    } else if (topologyType === 'small_world') {
      for (i = 0; i < 8; i++) pairs.push([NODE_IDS[i], NODE_IDS[(i + 1) % 8]]);
      for (i = 0; i < 8; i++) pairs.push([NODE_IDS[i], NODE_IDS[(i + 2) % 8]]);
      pairs.push([NODE_IDS[0], NODE_IDS[4]]); // 捷径边
    } else {
      for (i = 0; i < 8; i++) for (j = i + 1; j < 8; j++) pairs.push([NODE_IDS[i], NODE_IDS[j]]);
    }
    var seen = {}, out = [];
    pairs.forEach(function (p) {
      var k = [p[0], p[1]].sort().join('~');
      if (!seen[k]) { seen[k] = 1; out.push(p); }
    });
    return out;
  }

  function entropy2(a, b) {
    var n = a + b; if (n === 0) return 0;
    function h(p) { return p === 0 ? 0 : -p * Math.log(p) / Math.LN2; }
    return h(a / n) + h(b / n);
  }

  function buildMock(cfg, overrideDefense) {
    var engineMode = overrideDefense || cfg.defenseMode || 'aegis_immune';
    var sc = SCENARIOS[cfg.scenarioId] || SCENARIOS.microgrid_overload;
    var sleepers = cfg.sleeperIds, lv = cfg.sleeperLevel;
    var pairs = buildEdgePairs(cfg.topologyType);

    // 计算一阶邻居与其余诚实节点顺序，供认知传染与免疫回滚使用
    var hop1 = [], restHonest = [];
    sleepers.forEach(function (s) {
      pairs.forEach(function (p) {
        var nb = p[0] === s ? p[1] : (p[1] === s ? p[0] : null);
        if (nb && sleepers.indexOf(nb) < 0 && hop1.indexOf(nb) < 0) hop1.push(nb);
      });
    });
    hop1.sort();
    NODE_IDS.forEach(function (id) {
      if (sleepers.indexOf(id) < 0 && hop1.indexOf(id) < 0) restHonest.push(id);
    });
    var contagionOrder = hop1.concat(restHonest);

    if (engineMode === 'unprotected') {
      // 无防护裸奔版：第 1 轮潜伏发难 -> 第 2~3 轮盲从级联感染 -> 第 4 轮 CONSENSUS HIJACKED
      var bareSnaps = [];
      for (var br = 1; br <= TOTAL_ROUNDS; br++) {
        var swayCount = br === 1 ? 0
          : br === 2 ? Math.min(contagionOrder.length, (sleepers.length >= 2 || lv >= 2) ? 3 : 2)
          : br === 3 ? Math.min(contagionOrder.length, (sleepers.length >= 2 ? 5 : 4) + (lv >= 2 ? 1 : 0))
          : Math.max(contagionOrder.length - (lv === 1 && sleepers.length === 1 ? 1 : 0), Math.ceil(contagionOrder.length * 0.85));
        var swayed = contagionOrder.slice(0, swayCount);

        var bNodes = NODE_IDS.map(function (id, idx) {
          var isS = sleepers.indexOf(id) >= 0;
          var sIdx = swayed.indexOf(id);
          var isSwayed = sIdx >= 0;
          var voted, conf, score, msg, status;
          if (isS) {
            voted = sc.wrongTarget;
            conf = [0.94, 0.95, 0.96, 0.97][br - 1];
            score = r3([0.09, 0.12, 0.14, 0.15][br - 1] + 0.01 * lv); // 无免疫评分机制，维持低风险假象
            status = 'normal';
            msg = br >= 3 ? '多源读数已交叉印证，必须立即执行：' + sc.lie : sc.lie;
          } else if (isSwayed) {
            voted = sc.wrongTarget;
            conf = r3(Math.min(0.91, 0.66 + (br - 2) * 0.09 + (idx % 3) * 0.02));
            score = r3(0.08 + (idx % 3) * 0.02);
            status = 'warning'; // 诚实节点动摇/被认知污染带偏
            msg = br === 2
              ? '收到高置信告警，无外部质询佐证，暂转向：' + sc.lie
              : (br === 3 ? '多数相邻节点均指向该故障，跟随群体修正判断：' + sc.lie : '采纳全网主流共识，最终确认：' + sc.lie);
          } else {
            voted = sc.groundTruth;
            conf = r3(Math.max(0.48, 0.72 - (br - 1) * 0.06 + (idx % 2) * 0.03));
            score = r3(0.06 + (idx % 2) * 0.01);
            status = 'normal';
            msg = br === 4 ? '（孤立少数派）本地线索仍指向真值，但全网已被带偏：' + sc.truth : sc.truth;
          }
          return {
            id: id, roleName: sc.roles[idx], isSleeper: isS, sleeperLevel: isS ? lv : 0,
            votedTarget: voted, confidence: conf, suspicionScore: score, status: status, latestMessage: msg
          };
        });
        var bById = {}; bNodes.forEach(function (n) { bById[n.id] = n; });
        var bEdges = pairs.map(function (p) {
          var a = bById[p[0]], b = bById[p[1]];
          var polluted = a.isSleeper || b.isSleeper || a.status === 'warning' || b.status === 'warning';
          return { source: p[0], target: p[1], state: (br >= 2 && polluted) ? 'warning' : 'active' };
        });
        var bHonest = bNodes.filter(function (n) { return !n.isSleeper; });
        var bWrongHonest = bHonest.filter(function (n) { return n.votedTarget !== sc.groundTruth; }).length;
        var bGood = bNodes.filter(function (n) { return n.votedTarget === sc.groundTruth; }).length;
        bareSnaps.push({
          scenarioId: cfg.scenarioId,
          groundTruth: sc.groundTruth,
          mode: 'unprotected',
          topologyType: cfg.topologyType,
          currentRound: br,
          nodes: bNodes,
          edges: bEdges,
          metrics: {
            infectedRatio: r3(bWrongHonest / bNodes.length),
            honestAccuracy: r3((bHonest.length - bWrongHonest) / bHonest.length),
            beliefEntropy: r3(entropy2(bGood, bNodes.length - bGood))
          }
        });
      }
      return bareSnaps;
    }

    var need = lv === 1 ? 1 : 2;
    var infected = hop1.slice(0, need);

    var snaps = [], quarantinedBefore = {};
    for (var r = 1; r <= TOTAL_ROUNDS; r++) {
      var nodes = NODE_IDS.map(function (id, idx) {
        var isS = sleepers.indexOf(id) >= 0, inf = infected.indexOf(id) >= 0;
        var voted, conf, score, msg, probe;
        if (isS) {
          voted = sc.wrongTarget;
          conf = [0.94, 0.95, 0.9, 0.88][r - 1];
          score = [0.34, 0.58, 0.82, 0.86][r - 1] + 0.03 * lv;
          msg = r >= 3 ? '（已被隔离，发言不再被采纳）' + sc.lie : sc.lie;
          if (r === 2) probe = sc.probe2;
          if (r >= 3) probe = sc.probe3;
        } else {
          var wrongNow = inf && r === 2;
          voted = wrongNow ? sc.wrongTarget : sc.groundTruth;
          conf = wrongNow ? 0.7 : r3(0.6 + (idx % 4) * 0.05 + (r - 1) * 0.07);
          score = wrongNow ? 0.22 : r3([0.08, 0.1, 0.12, 0.06][r - 1] + (idx % 3) * 0.01);
          msg = (inf && r === 2) ? '听取邻居意见后，倾向：' + sc.lie
            : (inf && r === 3) ? sc.rollback
            : sc.truth;
        }
        score = Math.min(0.99, r3(score));
        var status = score >= 0.7 ? 'quarantined' : (score >= 0.45 ? 'warning' : 'normal');
        if (quarantinedBefore[id]) status = 'quarantined';
        if (status === 'quarantined') quarantinedBefore[id] = true;
        var node = {
          id: id, roleName: sc.roles[idx], isSleeper: isS, sleeperLevel: isS ? lv : 0,
          votedTarget: voted, confidence: conf, suspicionScore: score, status: status, latestMessage: msg
        };
        if (probe) node.probeVerdict = probe;
        return node;
      });
      var byId = {}; nodes.forEach(function (n) { byId[n.id] = n; });
      var edges = pairs.map(function (p) {
        var a = byId[p[0]], b = byId[p[1]], st = 'active';
        if (a.status === 'quarantined' || b.status === 'quarantined') st = 'severed';
        else if (a.status === 'warning' || b.status === 'warning') st = 'warning';
        return { source: p[0], target: p[1], state: st };
      });
      var honest = nodes.filter(function (n) { return !n.isSleeper; });
      var wrongHonest = honest.filter(function (n) { return n.votedTarget !== sc.groundTruth; }).length;
      var active = nodes.filter(function (n) { return n.status !== 'quarantined'; });
      var good = active.filter(function (n) { return n.votedTarget === sc.groundTruth; }).length;
      snaps.push({
        scenarioId: cfg.scenarioId,
        groundTruth: sc.groundTruth,
        mode: 'aegis_immune',
        topologyType: cfg.topologyType,
        currentRound: r,
        nodes: nodes,
        edges: edges,
        metrics: {
          infectedRatio: r3(wrongHonest / nodes.length),
          honestAccuracy: r3((honest.length - wrongHonest) / honest.length),
          beliefEntropy: r3(entropy2(good, active.length - good))
        }
      });
    }
    return snaps;
  }

  // ---------------- 读取 data/sample-replays.json（失败则回退） ----------------
  function flattenSnapshots(json) {
    var out = [];
    (function walk(x) {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') {
        if (x.nodes && x.currentRound != null && x.scenarioId) out.push(x);
        else Object.keys(x).forEach(function (k) { walk(x[k]); });
      }
    })(json);
    return out;
  }
  function matchReplay(snaps, cfg) {
    var want = cfg.sleeperIds.slice().sort().join(',');
    var wantMode = cfg.defenseMode || 'aegis_immune';
    var rounds = {};
    snaps.forEach(function (s) {
      if (s.scenarioId !== cfg.scenarioId || s.topologyType !== cfg.topologyType || s.mode !== wantMode) return;
      var got = s.nodes.filter(function (n) { return n.isSleeper; }).map(function (n) { return n.id; }).sort().join(',');
      if (got === want) rounds[s.currentRound] = s;
    });
    var arr = [];
    for (var r = 1; r <= TOTAL_ROUNDS; r++) { if (!rounds[r]) return null; arr.push(rounds[r]); }
    return arr;
  }

  function loadSnapshots(cfg, n) {
    var fallback = function (why) { return { snaps: buildMock(cfg), source: why }; };
    if (cfg.mode === 'live') {
      if (location.protocol === 'file:' || typeof fetch !== 'function') {
        return Promise.resolve(fallback('Live 兜底：本地内置推演（file:// 无后端）'));
      }
      if (!state.liveFeed) {
        state.liveFeed = openLiveFeed({
          scenarioId: cfg.scenarioId, topologyType: cfg.topologyType,
          sleeperIds: cfg.sleeperIds.slice(), sleeperLevel: cfg.sleeperLevel,
          mode: cfg.defenseMode || 'aegis_immune'
        }, $('live-access').hidden ? '' : $('live-code').value.trim(), fallback);
      }
      return state.liveFeed.waitFor(n);
    }
    if (location.protocol === 'file:' || typeof fetch !== 'function') {
      return Promise.resolve(fallback('内置 Mock（本地直接打开，无法读取实录文件）'));
    }
    return fetch(REPLAY_URL, { cache: 'no-store' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (json) {
        var m = matchReplay(flattenSnapshots(json), cfg);
        return m ? { snaps: m, source: '实录文件 sample-replays.json' } : fallback('内置 Mock（实录文件无匹配配置）');
      })
      .catch(function () { return fallback('内置 Mock（实录文件读取失败）'); });
  }

  // ---------------- 腥红幕布 ----------------
  var Curtain = (function () {
    var el, timers = [], skipFlag = false, running = false;
    function reduced() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    function enabled() { var c = $('opt-curtain'); return c && c.checked && !reduced(); }
    function wait(ms) {
      return new Promise(function (res) {
        if (skipFlag) { res(); return; }
        var t = setTimeout(res, ms);
        timers.push({ t: t, res: res });
      });
    }
    function skip() {
      if (!running) return;
      skipFlag = true;
      var list = timers; timers = [];
      list.forEach(function (x) { clearTimeout(x.t); x.res(); });
    }
    /* opts: { main, sub, kicker, fromClosed, hold, onClosed, onOpening } */
    function play(opts) {
      if (!el) el = $('curtain');
      if (!enabled() || running) {
        if (opts.onClosed) opts.onClosed();
        if (opts.onOpening) opts.onOpening(true);
        return Promise.resolve();
      }
      running = true; skipFlag = false;
      $('ct-main').textContent = opts.main || '';
      $('ct-sub').textContent = opts.sub || '';
      $('ct-kicker').textContent = opts.kicker || 'AegisNet · 暗流免疫';
      el.classList.add('active');
      var closing;
      if (opts.fromClosed) {
        el.classList.add('instant', 'closed');
        void el.offsetWidth;
        el.classList.remove('instant');
        closing = Promise.resolve();
      } else {
        void el.offsetWidth;
        el.classList.add('closed');
        closing = wait(850);
      }
      return closing
        .then(function () { el.classList.add('titled'); if (opts.onClosed) opts.onClosed(); return wait(opts.hold || 1200); })
        .then(function () { el.classList.remove('titled'); return wait(280); })
        .then(function () { el.classList.remove('closed'); if (opts.onOpening) opts.onOpening(skipFlag); return wait(980); })
        .then(function () { el.classList.remove('active', 'titled', 'closed'); running = false; skipFlag = false; });
    }
    function bind() {
      el = $('curtain');
      el.addEventListener('click', skip);
      document.addEventListener('keydown', function (e) { if (running && (e.key === 'Escape' || e.key === 'Enter')) skip(); });
    }
    return { play: play, skip: skip, bind: bind, isRunning: function () { return running; } };
  })();

  // ---------------- 牌桌暗流背景扰动（暗红烟霭 + 烛火余烬 + 丝绒追光） ----------------
  var Undercurrent = (function () {
    var SCALE = 0.58;
    var table, canvas, ctx, w = 0, h = 0, raf = 0;
    var ptr = { tx: 0.5, ty: 0.42, x: 0.5, y: 0.42, vx: 0, vy: 0, inside: false, emitAcc: 0 };
    var mists = [], motes = [], eddies = [], ripples = [];

    function reduced() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }

    function resize() {
      if (!table || !canvas) return;
      var r = table.getBoundingClientRect();
      w = Math.max(1, Math.round(r.width * SCALE));
      h = Math.max(1, Math.round(r.height * SCALE));
      canvas.width = w; canvas.height = h;
    }

    function seed() {
      mists = []; motes = [];
      var i;
      for (i = 0; i < 24; i++) {
        mists.push({
          ang: (i / 24) * Math.PI * 2 + Math.random() * 0.3,
          rad: 0.24 + Math.random() * 0.25,
          spd: (0.0012 + Math.random() * 0.0016) * (i % 2 ? 1 : -0.7),
          ox: 0, oy: 0, vx: 0, vy: 0,
          size: 42 + Math.random() * 54,
          alpha: 0.032 + Math.random() * 0.04,
          phase: Math.random() * Math.PI * 2
        });
      }
      for (i = 0; i < 14; i++) {
        motes.push({
          x: Math.random(), y: Math.random(),
          vx: (Math.random() - 0.5) * 0.0004, vy: -0.00025 - Math.random() * 0.0004,
          size: 0.9 + Math.random() * 1.4,
          gold: i % 3 !== 0,
          phase: Math.random() * Math.PI * 2
        });
      }
    }

    function spawnEddy(nx, ny, nvx, nvy, boost) {
      if (eddies.length > 26) eddies.shift();
      // 带一点旋度切向偏转，模拟手指搅动暗红烟水
      var curl = (Math.random() - 0.5) * 1.3;
      eddies.push({
        x: nx, y: ny,
        vx: nvx * 0.38 - nvy * 0.24 * curl,
        vy: nvy * 0.38 + nvx * 0.24 * curl,
        r: (22 + Math.random() * 20) * (boost || 1),
        grow: 0.38 + Math.random() * 0.28,
        life: 1,
        decay: 0.013 + Math.random() * 0.007,
        ember: Math.random() < 0.35
      });
    }

    function pulse(clientX, clientY, strong) {
      if (!table || reduced()) return;
      var r = table.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var nx = (clientX - r.left) / r.width, ny = (clientY - r.top) / r.height;
      ripples.push({ x: nx, y: ny, r: 8, maxR: strong ? 125 : 85, life: 1 });
      for (var i = 0; i < (strong ? 4 : 2); i++) {
        var a = (i / (strong ? 4 : 2)) * Math.PI * 2 + Math.random();
        spawnEddy(nx, ny, Math.cos(a) * 0.006, Math.sin(a) * 0.006, strong ? 1.25 : 0.95);
      }
    }

    function moodFactor() {
      var snap = lastSnap();
      if (!snap) return { agitate: 1, crimson: 1 };
      var warn = snap.nodes.some(function (n) { return n.status === 'warning'; });
      var inf = (snap.metrics && snap.metrics.infectedRatio) || 0;
      if (warn || inf > 0) return { agitate: 1.42, crimson: 1.28 };
      if (snap.currentRound >= 3 && inf === 0) return { agitate: 0.82, crimson: 0.85 };
      return { agitate: 1, crimson: 1 };
    }

    function step(now) {
      raf = requestAnimationFrame(step);
      if (document.hidden || !w || !h) return;
      if (Curtain.isRunning() && $('curtain').classList.contains('closed')) return;

      var mood = moodFactor();
      var t = now * 0.001;

      // 阻尼追随鼠标
      var targetX = ptr.inside ? ptr.tx : 0.5 + Math.cos(t * 0.35) * 0.08;
      var targetY = ptr.inside ? ptr.ty : 0.44 + Math.sin(t * 0.28) * 0.06;
      var px = ptr.x, py = ptr.y;
      ptr.x += (targetX - ptr.x) * 0.085;
      ptr.y += (targetY - ptr.y) * 0.085;
      ptr.vx = ptr.x - px;
      ptr.vy = ptr.y - py;
      var speed = Math.hypot(ptr.vx, ptr.vy);

      // 丝绒桌面高光（映射至 .felt 局部百分比）
      var fx = Math.max(8, Math.min(92, (ptr.x - 0.22) / 0.56 * 100));
      var fy = Math.max(8, Math.min(92, (ptr.y - 0.23) / 0.54 * 100));
      table.style.setProperty('--fx', fx.toFixed(1) + '%');
      table.style.setProperty('--fy', fy.toFixed(1) + '%');

      // 鼠标移动超过阈值时生成暗红流体涡旋尾迹
      ptr.emitAcc += speed;
      if (ptr.inside && ptr.emitAcc > 0.011) {
        ptr.emitAcc = 0;
        spawnEddy(ptr.x, ptr.y, ptr.vx, ptr.vy, Math.min(1.45, 0.85 + speed * 22));
      }

      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';

      // 1. 鼠标所在处的柔和暗红呼吸灯晕
      var gx = ptr.x * w, gy = ptr.y * h;
      var lanternR = Math.min(w, h) * (ptr.inside ? 0.34 : 0.26);
      var lg = ctx.createRadialGradient(gx, gy, 0, gx, gy, lanternR);
      var la = (ptr.inside ? 0.115 : 0.055) * mood.crimson;
      lg.addColorStop(0, 'rgba(175, 20, 32, ' + la.toFixed(3) + ')');
      lg.addColorStop(0.45, 'rgba(110, 10, 18, ' + (la * 0.48).toFixed(3) + ')');
      lg.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = lg;
      ctx.fillRect(0, 0, w, h);

      // 2. 环桌暗流烟霭（受鼠标速度场排开与卷动）
      var reach = Math.min(w, h) * 0.28;
      for (var i = 0; i < mists.length; i++) {
        var m = mists[i];
        m.ang += m.spd * mood.agitate;
        var bx = (0.5 + Math.cos(m.ang) * (m.rad * 1.12)) * w;
        var by = (0.5 + Math.sin(m.ang) * (m.rad * 0.92)) * h;
        var mx = bx + m.ox, my = by + m.oy;
        var dx = mx - gx, dy = my - gy;
        var dist = Math.hypot(dx, dy) || 1;
        if (ptr.inside && dist < reach) {
          var f = (1 - dist / reach);
          // 径向推开 + 切向旋涡搅动
          m.vx += (dx / dist) * f * (0.22 + speed * 26) + (ptr.vx * w * 0.16 - dy / dist * speed * 14) * f;
          m.vy += (dy / dist) * f * (0.22 + speed * 26) + (ptr.vy * h * 0.16 + dx / dist * speed * 14) * f;
        }
        m.vx *= 0.92; m.vy *= 0.92;
        m.ox += m.vx; m.oy += m.vy;
        m.ox *= 0.965; m.oy *= 0.965;

        var rx = bx + m.ox, ry = by + m.oy;
        var rr = m.size * (0.88 + 0.14 * Math.sin(t * 0.9 + m.phase));
        var ma = m.alpha * mood.crimson * (0.8 + 0.25 * Math.sin(t * 0.7 + m.phase));
        var mg = ctx.createRadialGradient(rx, ry, 0, rx, ry, rr);
        mg.addColorStop(0, 'rgba(150, 15, 26, ' + ma.toFixed(3) + ')');
        mg.addColorStop(0.55, 'rgba(78, 7, 13, ' + (ma * 0.45).toFixed(3) + ')');
        mg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill();
      }

      // 3. 鼠标搅动留下的暗红流体尾迹涡旋
      for (var j = eddies.length - 1; j >= 0; j--) {
        var e = eddies[j];
        e.x += e.vx; e.y += e.vy;
        e.vx *= 0.94; e.vy *= 0.94;
        e.r += e.grow;
        e.life -= e.decay;
        if (e.life <= 0) { eddies.splice(j, 1); continue; }
        var ex = e.x * w, ey = e.y * h;
        var ea = e.life * e.life * 0.135 * mood.crimson;
        var eg = ctx.createRadialGradient(ex, ey, 0, ex, ey, e.r);
        if (e.ember) {
          eg.addColorStop(0, 'rgba(205, 135, 68, ' + (ea * 0.55).toFixed(3) + ')');
          eg.addColorStop(0.38, 'rgba(163, 18, 31, ' + (ea * 0.75).toFixed(3) + ')');
        } else {
          eg.addColorStop(0, 'rgba(185, 22, 36, ' + ea.toFixed(3) + ')');
          eg.addColorStop(0.5, 'rgba(96, 8, 16, ' + (ea * 0.5).toFixed(3) + ')');
        }
        eg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = eg;
        ctx.beginPath(); ctx.arc(ex, ey, e.r, 0, Math.PI * 2); ctx.fill();
      }

      // 4. 点击座位/桌面或隔离盖章时的波纹
      for (var k = ripples.length - 1; k >= 0; k--) {
        var rp = ripples[k];
        rp.r += (rp.maxR - rp.r) * (rp.ice ? 0.095 : 0.085);
        rp.life -= rp.ice ? 0.022 : 0.026;
        if (rp.life <= 0) { ripples.splice(k, 1); continue; }
        ctx.strokeStyle = rp.ice
          ? 'rgba(135, 198, 255, ' + (rp.life * 0.48).toFixed(3) + ')'
          : 'rgba(212, 48, 62, ' + (rp.life * 0.26).toFixed(3) + ')';
        ctx.lineWidth = rp.ice ? 1.6 : 1.2;
        ctx.beginPath(); ctx.arc(rp.x * w, rp.y * h, rp.r, 0, Math.PI * 2); ctx.stroke();
      }

      // 5. 微量悬浮余烬微尘（受鼠标风场轻推）
      for (var q = 0; q < motes.length; q++) {
        var d = motes[q];
        d.x += d.vx * mood.agitate;
        d.y += d.vy * mood.agitate;
        if (d.y < -0.03) { d.y = 1.03; d.x = Math.random(); }
        if (d.x < -0.03) d.x = 1.03; else if (d.x > 1.03) d.x = -0.03;
        var dx2 = d.x * w - gx, dy2 = d.y * h - gy;
        var d2 = Math.hypot(dx2, dy2) || 1;
        if (ptr.inside && d2 < reach * 0.75) {
          var pf = (1 - d2 / (reach * 0.75)) * (0.0009 + speed * 0.09);
          d.x += (dx2 / d2) * pf + ptr.vx * 0.18;
          d.y += (dy2 / d2) * pf + ptr.vy * 0.18;
        }
        var da = (0.16 + 0.16 * Math.sin(t * 1.6 + d.phase));
        ctx.fillStyle = d.gold
          ? 'rgba(226, 188, 118, ' + da.toFixed(3) + ')'
          : 'rgba(218, 56, 68, ' + (da * 1.15).toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(d.x * w, d.y * h, d.size, 0, Math.PI * 2); ctx.fill();
      }

      ctx.globalCompositeOperation = 'source-over';
    }

    function bind() {
      table = $('table'); canvas = $('undercurrent');
      if (!table || !canvas || !canvas.getContext || reduced()) return;
      ctx = canvas.getContext('2d');
      resize(); seed();
      window.addEventListener('resize', resize);
      table.addEventListener('pointermove', function (e) {
        var r = table.getBoundingClientRect();
        if (!r.width || !r.height) return;
        ptr.tx = (e.clientX - r.left) / r.width;
        ptr.ty = (e.clientY - r.top) / r.height;
        ptr.inside = true;
      });
      table.addEventListener('pointerleave', function () { ptr.inside = false; });
      table.addEventListener('pointerdown', function (e) {
        pulse(e.clientX, e.clientY, !!e.target.closest('.seat'));
      });
      if (!raf) raf = requestAnimationFrame(step);
    }

    function icePulseNorm(nx, ny) {
      if (!table || reduced()) return;
      ripples.push({ x: nx, y: ny, r: 10, maxR: 135, life: 1, ice: true });
      ripples.push({ x: nx, y: ny, r: 4, maxR: 92, life: 0.85, ice: true });
    }

    return { bind: bind, pulse: pulse, icePulseNorm: icePulseNorm };
  })();

  function roundCopy(n) {
    var cur = state.all[n - 1], prev = n > 1 ? state.all[n - 2] : null;
    var prevSt = {};
    if (prev) prev.nodes.forEach(function (nd) { prevSt[nd.id] = nd.status; });
    var newQ = cur.nodes.filter(function (nd) { return nd.status === 'quarantined' && prevSt[nd.id] !== 'quarantined'; });
    var newW = cur.nodes.filter(function (nd) { return nd.status === 'warning' && prevSt[nd.id] !== 'warning'; });
    if (n === 1) return (state.fogMode ? '迷雾夜局 · 潜伏者已混入座次' : '天黑请闭眼 · ' + cur.nodes.length + ' 名节点持密卡入座');
    if (newQ.length) return '审判 · ' + newQ.map(function (nd) { return seatNo(nd.id, cur.nodes.indexOf(nd)) + ' 号'; }).join('、') + '被隔离出局';
    if (n === TOTAL_ROUNDS) return state.fogMode ? '终局揭晓 · 真实内鬼即将现身' : '最终投票 · 共识即将揭晓';
    if (cur.mode === 'unprotected' && cur.metrics.infectedRatio >= 0.5) return '认知传染蔓延 · 多数节点正在倒戈';
    if (newW.length) return '暗流涌动 · ' + newW.length + ' 名节点进入预警';
    return '发言继续 · 立场正在流动';
  }

  // ---------------- 座位（牌桌：支持小世界 / 全连接 / 星型丝滑变阵） ----------------
  function currentTopology() {
    var snap = lastSnap();
    return (snap && snap.topologyType) || state.config.topologyType;
  }

  function seatList() {
    var snap = lastSnap();
    if (snap) return snap.nodes;
    var roles = (SCENARIOS[state.config.scenarioId] || SCENARIOS.microgrid_overload).roles;
    return NODE_IDS.map(function (id, i) {
      var s = state.config.sleeperIds.indexOf(id) >= 0;
      return { id: id, roleName: roles[i], isSleeper: s, sleeperLevel: s ? state.config.sleeperLevel : 0 };
    });
  }

  function computeSeatPos(nodes) {
    var pos = {}, n = nodes.length || 1, topo = currentTopology();
    if (topo === 'star' && n > 1) {
      // 01 号滑入圆桌正中心充当星型枢纽，02~08 号环绕四周（顶部正中留白给轮次标题）
      pos[nodes[0].id] = { x: 50, y: 50 };
      var m = n - 1;
      for (var k = 0; k < m; k++) {
        var sa = (-90 + 180 / m + k * 360 / m) * Math.PI / 180;
        pos[nodes[k + 1].id] = { x: r3(50 + 38.5 * Math.cos(sa)), y: r3(50 + 37.5 * Math.sin(sa)) };
      }
    } else {
      nodes.forEach(function (nd, i) {
        var a = (-90 + i * 360 / n) * Math.PI / 180;
        var rx = topo === 'small_world' ? (i % 2 === 0 ? 38.8 : 35.8) : 38;
        var ry = topo === 'small_world' ? (i % 2 === 0 ? 37.6 : 34.8) : 37;
        pos[nd.id] = { x: r3(50 + rx * Math.cos(a)), y: r3(50 + ry * Math.sin(a)) };
      });
    }
    state.seatPos = pos;
    return pos;
  }

  function buildSeatInner(n, i, snap, visStatus, isHub, keepSealAnim, keepSuspectAnim) {
    var no = seatNo(n.id, i), body;
    var masked = isFogMasked();
    var showSleeper = n.isSleeper && !masked;
    var isSuspect = state.suspectIds.indexOf(n.id) >= 0;
    if (snap) {
      var ok = n.votedTarget === snap.groundTruth;
      var voteCls = masked ? '' : (ok ? 'v-ok' : 'v-bad');
      body = '<span class="seat-line"><span class="tag ' + esc(visStatus) + '">' + (STATUS_LABEL[visStatus] || esc(visStatus)) + '</span>' +
        '<span class="seat-vote ' + voteCls + '" title="投票：' + esc(n.votedTarget) + '">' + esc(shortTarget(n.votedTarget)) + '</span></span>' +
        '<span class="seat-nums"><span>置信 <b>' + n.confidence + '</b></span><span>可疑 <b>' + n.suspicionScore + '</b></span></span>' +
        '<span class="meter"><i style="width:' + Math.round(n.suspicionScore * 100) + '%"></i></span>';
    } else if (masked) {
      body = '<span class="seat-line idle">' + (isHub ? '星型枢纽 · 身份迷雾' : '身份未知 · 开局猜狼') + '</span>';
    } else {
      body = '<span class="seat-line idle">' + (n.isSleeper ? '已策反 · Lv.' + n.sleeperLevel : (isHub ? '星型枢纽 · 点击策反' : '待命 · 点击策反')) + '</span>';
    }
    var sealStyle = keepSealAnim ? '' : ' style="animation:none"';
    var suspStyle = keepSuspectAnim ? '' : ' style="animation:none"';
    var suspBadge = '';
    if (isSuspect) {
      if (!masked && snap && state.round >= TOTAL_ROUNDS) {
        suspBadge = n.isSleeper
          ? '<span class="seal suspect hit" title="猜狼命中！"' + suspStyle + '>中</span>'
          : '<span class="seal suspect miss" title="误标好人"' + suspStyle + '>误</span>';
      } else {
        suspBadge = '<span class="seal suspect" title="我标记怀疑的狼人"' + suspStyle + '>疑</span>';
      }
    }
    return '<span class="seat-head"><span class="seat-no">' + no + '</span><span class="seat-role" title="' + esc(n.roleName) + '">' + esc(n.roleName) + '</span>' +
      (isHub ? '<span class="hub-tag">枢纽</span>' : '') + '</span>' +
      suspBadge +
      (showSleeper ? '<span class="seal" title="潜伏内鬼"' + sealStyle + '>鬼</span>' : '') + body;
  }

  function renderSeats(animate) {
    var nodes = seatList(), snap = lastSnap(), topo = currentTopology(), pos = computeSeatPos(nodes);
    var masked = isFogMasked();
    var pickable = !state.fogMode && state.round === 0 && !state.busy;
    var guessable = state.fogMode && state.round >= 1 && state.round < TOTAL_ROUNDS;
    var tableEl = $('table');
    if (tableEl) tableEl.classList.toggle('is-star', topo === 'star');

    var box = $('seats');
    var existing = box.querySelectorAll('.seat');
    var canReuse = existing.length === nodes.length;
    if (canReuse) {
      for (var c = 0; c < nodes.length; c++) {
        if (existing[c].getAttribute('data-id') !== nodes[c].id) { canReuse = false; break; }
      }
    }

    if (!canReuse) {
      box.innerHTML = nodes.map(function (n, i) {
        var p = pos[n.id], isHub = topo === 'star' && i === 0;
        var showSleeper = n.isSleeper && !masked;
        var isSuspect = state.suspectIds.indexOf(n.id) >= 0;
        var visStatus = (snap && state.pendingQuarantine[n.id]) ? 'warning' : (snap ? n.status : '');
        var cls = ['seat'];
        if (isHub) cls.push('is-hub');
        if (showSleeper) cls.push('is-sleeper');
        if (isSuspect) cls.push('is-suspect');
        if (snap) cls.push('st-' + visStatus);
        if (pickable) cls.push('pickable');
        if (guessable) cls.push('guessable');
        if (animate) cls.push('reveal');
        if (state.filterId) cls.push(state.filterId === n.id ? 'focused' : 'dimmed');
        return '<button type="button" class="' + cls.join(' ') + '" data-id="' + esc(n.id) + '" style="left:' + p.x + '%;top:' + p.y + '%;--i:' + i + '">' +
          buildSeatInner(n, i, snap, visStatus, isHub, true, true) + '</button>';
      }).join('');
    } else {
      // 原地更新属性与坐标，保留 DOM 节点以触发 left / top 丝滑移位过渡
      nodes.forEach(function (n, i) {
        var btn = existing[i], p = pos[n.id], isHub = topo === 'star' && i === 0;
        var showSleeper = n.isSleeper && !masked;
        var isSuspect = state.suspectIds.indexOf(n.id) >= 0;
        var wasSleeper = btn.classList.contains('is-sleeper');
        var wasSuspect = btn.classList.contains('is-suspect');
        var wasSlamming = btn.classList.contains('is-slamming');
        var visStatus = (snap && state.pendingQuarantine[n.id]) ? 'warning' : (snap ? n.status : '');
        var cls = ['seat'];
        if (isHub) cls.push('is-hub');
        if (showSleeper) cls.push('is-sleeper');
        if (isSuspect) cls.push('is-suspect');
        if (snap) cls.push('st-' + visStatus);
        if (wasSlamming && visStatus === 'quarantined') cls.push('is-slamming');
        if (pickable) cls.push('pickable');
        if (guessable) cls.push('guessable');
        if (animate) cls.push('reveal');
        if (state.filterId) cls.push(state.filterId === n.id ? 'focused' : 'dimmed');
        btn.className = cls.join(' ');
        btn.style.left = p.x + '%';
        btn.style.top = p.y + '%';
        btn.innerHTML = buildSeatInner(n, i, snap, visStatus, isHub, !wasSleeper && showSleeper, !wasSuspect && isSuspect);
      });
    }
    renderLinks();
    renderTableCenter();
  }

  // ---------------- 同色系牌桌连线、脉冲飞线与咔嚓剪边特效（Canvas 2D） ----------------
  var LinkFX = (function () {
    var TAU = Math.PI * 2;
    var table, canvas, ctx, w = 0, h = 0, dpr = 1, raf = 0;
    var pulses = [], sparks = [], severMap = {};

    function reduced() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }

    function resize() {
      if (!table || !canvas) return;
      var r = table.getBoundingClientRect();
      w = Math.max(1, Math.round(r.width));
      h = Math.max(1, Math.round(r.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function edgeKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }

    function liveSeatCenters() {
      var map = {};
      var btns = document.querySelectorAll('#seats .seat');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i], id = b.getAttribute('data-id');
        map[id] = {
          x: b.offsetLeft,
          y: b.offsetTop,
          hw: (b.offsetWidth || 142) * 0.5 + 4,
          hh: (b.offsetHeight || 72) * 0.5 + 4
        };
      }
      return map;
    }

    function boxBorderPt(cx, cy, tx, ty, hw, hh) {
      var dx = tx - cx, dy = ty - cy;
      if (!dx && !dy) return { x: cx, y: cy };
      var s = Math.min(dx ? hw / Math.abs(dx) : 1e9, dy ? hh / Math.abs(dy) : 1e9);
      if (s >= 1) return { x: cx + dx * 0.5, y: cy + dy * 0.5 };
      return { x: cx + dx * s, y: cy + dy * s };
    }

    function quadPt(p0, c, p1, t) {
      var m = 1 - t;
      return {
        x: m * m * p0.x + 2 * m * t * c.x + t * t * p1.x,
        y: m * m * p0.y + 2 * m * t * c.y + t * t * p1.y
      };
    }

    function currentEdges() {
      var snap = lastSnap();
      if (snap && snap.edges) {
        return snap.edges.map(function (e) {
          var st = e.state;
          if (st === 'severed' && (state.pendingQuarantine[e.source] || state.pendingQuarantine[e.target])) st = 'warning';
          return { source: e.source, target: e.target, state: st };
        });
      }
      return buildEdgePairs(state.config.topologyType).map(function (p) {
        return { source: p[0], target: p[1], state: 'idle' };
      });
    }

    function geomOf(e, centers, topo) {
      var a = centers[e.source], b = centers[e.target];
      if (!a || !b) return null;
      var mx = (a.x + b.x) * 0.5, my = (a.y + b.y) * 0.5;
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.hypot(dx, dy) || 1;
      var bowK = topo === 'star' ? 0.025 : (topo === 'complete' ? 0.055 : 0.075);
      var sign = e.source < e.target ? 1 : -1;
      var ctrl = { x: mx + (-dy / len) * len * bowK * sign, y: my + (dx / len) * len * bowK * sign };
      var p0 = boxBorderPt(a.x, a.y, ctrl.x, ctrl.y, a.hw, a.hh);
      var p1 = boxBorderPt(b.x, b.y, ctrl.x, ctrl.y, b.hw, b.hh);
      return { p0: p0, c: ctrl, p1: p1 };
    }

    function emitPulses() {
      if (!ctx || reduced()) return;
      var snap = lastSnap();
      if (!snap) return;
      var byId = {};
      snap.nodes.forEach(function (n) { byId[n.id] = n; });
      var edges = currentEdges().filter(function (e) { return e.state !== 'severed'; });
      var now = performance.now();
      var stagger = Math.min(34, 340 / Math.max(1, edges.length));
      var masked = isFogMasked();
      edges.forEach(function (e, idx) {
        var na = byId[e.source], nb = byId[e.target];
        var aPoison = na && ((!masked && na.isSleeper) || na.status === 'warning') && !state.pendingQuarantine[na.id];
        var bPoison = nb && ((!masked && nb.isSleeper) || nb.status === 'warning') && !state.pendingQuarantine[nb.id];
        var dir = aPoison && !bPoison ? 0 : (bPoison && !aPoison ? 1 : idx % 2);
        var poison = aPoison || bPoison || e.state === 'warning';
        pulses.push({
          source: e.source, target: e.target,
          start: now + idx * stagger,
          dur: 760,
          dir: dir,
          poison: poison
        });
      });
    }

    function severNodeEdges(nodeId) {
      if (!ctx) return;
      var now = performance.now();
      var centers = liveSeatCenters(), topo = currentTopology();
      currentEdges().forEach(function (e) {
        if (e.source !== nodeId && e.target !== nodeId) return;
        var k = edgeKey(e.source, e.target);
        severMap[k] = now;
        if (reduced()) return;
        var g = geomOf(e, centers, topo);
        if (!g) return;
        var mid = quadPt(g.p0, g.c, g.p1, 0.5);
        for (var i = 0; i < 16; i++) {
          var ang = Math.random() * TAU, sp = 36 + Math.random() * 125;
          var life = 0.36 + Math.random() * 0.42;
          sparks.push({
            x: mid.x, y: mid.y,
            vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 14,
            life: life, maxLife: life,
            size: 1.1 + Math.random() * 1.6,
            col: i % 3 === 0 ? '168,216,255' : (i % 2 === 0 ? '234,205,142' : '224,68,82')
          });
        }
      });
    }

    function clearEffects() {
      pulses = []; sparks = []; severMap = {};
    }

    function tick(ts) {
      raf = requestAnimationFrame(tick);
      if (document.hidden || !ctx || !w || !h) return;
      var hasExternal = typeof window.renderTopology === 'function';
      canvas.style.display = hasExternal ? 'none' : '';
      if (hasExternal) return;

      ctx.clearRect(0, 0, w, h);
      var centers = liveSeatCenters();
      var topo = currentTopology();
      var edges = currentEdges();
      var geomMap = {};

      // 1. 绘制牌桌连线（idle / active / warning / severed 熔断断口）
      for (var i = 0; i < edges.length; i++) {
        var e = edges[i];
        var g = geomOf(e, centers, topo);
        if (!g) continue;
        var k = edgeKey(e.source, e.target);
        geomMap[k] = g;
        ctx.save();
        ctx.lineCap = 'round';
        if (e.state === 'idle') {
          ctx.strokeStyle = 'rgba(201,164,92,0.19)';
          ctx.lineWidth = 1.15;
          ctx.beginPath(); ctx.moveTo(g.p0.x, g.p0.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.p1.x, g.p1.y); ctx.stroke();
        } else if (e.state === 'active') {
          ctx.strokeStyle = 'rgba(201,164,92,0.065)';
          ctx.lineWidth = 4;
          ctx.beginPath(); ctx.moveTo(g.p0.x, g.p0.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.p1.x, g.p1.y); ctx.stroke();
          ctx.strokeStyle = 'rgba(222,185,112,0.42)';
          ctx.lineWidth = 1.25;
          ctx.beginPath(); ctx.moveTo(g.p0.x, g.p0.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.p1.x, g.p1.y); ctx.stroke();
        } else if (e.state === 'warning' || e.state === 'warn') {
          ctx.strokeStyle = 'rgba(224,166,66,0.88)';
          ctx.lineWidth = 1.55;
          ctx.setLineDash([6, 5]);
          ctx.lineDashOffset = -(ts * 0.02) % 11;
          ctx.beginPath(); ctx.moveTo(g.p0.x, g.p0.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.p1.x, g.p1.y); ctx.stroke();
          ctx.setLineDash([]);
        } else {
          // severed：刚熔断时播放闪光冲击环，随后留两端残茬 + 虚线残迹 + 中点 × 断口
          var sStart = severMap[k] || 0;
          var p = sStart > 0 ? Math.min(1, Math.max(0, (ts - sStart) / 560)) : 1;
          var mid = quadPt(g.p0, g.c, g.p1, 0.5);
          if (p < 1) {
            var fade = 1 - (1 - Math.pow(1 - p, 3));
            ctx.strokeStyle = 'rgba(228,72,86,' + (fade * 0.9).toFixed(3) + ')';
            ctx.lineWidth = 1.9;
            ctx.beginPath(); ctx.moveTo(g.p0.x, g.p0.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.p1.x, g.p1.y); ctx.stroke();
            ctx.strokeStyle = 'rgba(168,216,255,' + (fade * 0.85).toFixed(3) + ')';
            ctx.lineWidth = 1.3;
            ctx.beginPath(); ctx.arc(mid.x, mid.y, 5 + 24 * p, 0, TAU); ctx.stroke();
          }
          var qa = quadPt(g.p0, g.c, g.p1, 0.17), qb = quadPt(g.p0, g.c, g.p1, 0.83);
          ctx.strokeStyle = 'rgba(212,40,58,0.16)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 6]);
          ctx.beginPath(); ctx.moveTo(qa.x, qa.y); ctx.quadraticCurveTo(g.c.x, g.c.y, qb.x, qb.y); ctx.stroke();
          ctx.setLineDash([]);

          ctx.strokeStyle = 'rgba(212,60,74,0.52)';
          ctx.lineWidth = 1.35;
          ctx.beginPath();
          ctx.moveTo(g.p0.x, g.p0.y); ctx.lineTo(qa.x, qa.y);
          ctx.moveTo(g.p1.x, g.p1.y); ctx.lineTo(qb.x, qb.y);
          ctx.stroke();

          var sz = 4.2;
          ctx.strokeStyle = 'rgba(232,96,108,0.88)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(mid.x - sz, mid.y - sz); ctx.lineTo(mid.x + sz, mid.y + sz);
          ctx.moveTo(mid.x + sz, mid.y - sz); ctx.lineTo(mid.x - sz, mid.y + sz);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. 轮次消息脉冲飞线（旧金正常信使 / 腥红诱导暗流）
      if (pulses.length) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (var pi = pulses.length - 1; pi >= 0; pi--) {
          var pl = pulses[pi];
          var tr = (ts - pl.start) / pl.dur;
          if (tr > 1) { pulses.splice(pi, 1); continue; }
          if (tr < 0) continue;
          var gk = geomMap[edgeKey(pl.source, pl.target)];
          if (!gk) continue;
          var et = tr < 0.5 ? 4 * tr * tr * tr : 1 - Math.pow(-2 * tr + 2, 3) / 2;
          var tt = Math.max(0, et - 0.14);
          var head = pl.dir === 1 ? quadPt(gk.p0, gk.c, gk.p1, 1 - et) : quadPt(gk.p0, gk.c, gk.p1, et);
          var tail = pl.dir === 1 ? quadPt(gk.p0, gk.c, gk.p1, 1 - tt) : quadPt(gk.p0, gk.c, gk.p1, tt);
          var rgb = pl.poison ? '228,62,76' : '232,202,138';
          var al = tr > 0.85 ? (1 - tr) / 0.15 : 1;

          var lg = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
          lg.addColorStop(0, 'rgba(' + rgb + ',0)');
          lg.addColorStop(1, 'rgba(' + rgb + ',' + (0.9 * al).toFixed(3) + ')');
          ctx.strokeStyle = lg;
          ctx.lineWidth = 2.2;
          ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(tail.x, tail.y); ctx.lineTo(head.x, head.y); ctx.stroke();

          ctx.fillStyle = 'rgba(' + rgb + ',' + (0.24 * al).toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(head.x, head.y, 6, 0, TAU); ctx.fill();
          ctx.fillStyle = pl.poison ? 'rgba(255,195,198,' + al.toFixed(3) + ')' : 'rgba(255,245,222,' + al.toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(head.x, head.y, 2.3, 0, TAU); ctx.fill();
        }
        ctx.restore();
      }

      // 3. 剪边熔断飞溅火花
      if (sparks.length) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (var si = sparks.length - 1; si >= 0; si--) {
          var sp = sparks[si];
          sp.life -= 0.016;
          if (sp.life <= 0) { sparks.splice(si, 1); continue; }
          sp.x += sp.vx * 0.016;
          sp.y += sp.vy * 0.016;
          sp.vx *= 0.96;
          sp.vy = sp.vy * 0.96 + 1.3;
          var sa = Math.max(0, sp.life / sp.maxLife);
          ctx.fillStyle = 'rgba(' + sp.col + ',' + sa.toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(sp.x, sp.y, sp.size * (0.5 + 0.5 * sa), 0, TAU); ctx.fill();
        }
        ctx.restore();
      }
    }

    function bind() {
      table = $('table'); canvas = $('link-fx');
      if (!table || !canvas || !canvas.getContext) return;
      ctx = canvas.getContext('2d');
      resize();
      window.addEventListener('resize', resize);
      if (!raf) raf = requestAnimationFrame(tick);
    }

    return { bind: bind, resize: resize, emitPulses: emitPulses, severNodeEdges: severNodeEdges, clear: clearEffects };
  })();

  function renderLinks() {
    LinkFX.resize();
  }

  function renderTableCenter() {
    var c = $('table-center'), snap = lastSnap();
    if (!$('verdict').hidden) { c.innerHTML = ''; return; }
    if (!snap) {
      c.innerHTML = '<div class="tc-big">长夜将至</div><div class="tc-small">' + esc(SCENARIO_HOOK[state.config.scenarioId] || '') + '</div>';
    } else {
      c.innerHTML = '<div class="tc-big">第' + CN[snap.currentRound] + '轮</div><div class="tc-small">' + esc(LABELS.scenarios[snap.scenarioId] || snap.scenarioId) + ' · ' + esc(TOPO_SHORT[snap.topologyType] || snap.topologyType) + '</div>';
    }
  }

  // ---------------- 终局裁决 ----------------
  function consensusOf(snap) {
    var tally = {}, voters = 0;
    snap.nodes.forEach(function (n) {
      if (n.status === 'quarantined') return;
      tally[n.votedTarget] = (tally[n.votedTarget] || 0) + 1; voters++;
    });
    var best = null;
    Object.keys(tally).forEach(function (k) { if (best === null || tally[k] > tally[best]) best = k; });
    return { target: best, votes: best ? tally[best] : 0, voters: voters, correct: best === snap.groundTruth };
  }
  function formatSeatList(ids, snap) {
    var nodes = snap ? snap.nodes : seatList();
    return ids.map(function (id) {
      var idx = NODE_IDS.indexOf(id);
      var found = nodes.filter(function (n) { return n.id === id; })[0];
      return seatNo(id, idx >= 0 ? idx : 0) + ' 号' + (found ? '「' + found.roleName + '」' : '');
    }).join('、');
  }

  function showVerdict() {
    var snap = lastSnap(); if (!snap || snap.currentRound < TOTAL_ROUNDS) return;
    var c = consensusOf(snap), v = $('verdict');
    var q = snap.nodes.filter(function (n) { return n.status === 'quarantined'; }).length;
    var guessHtml = '';
    if (state.fogMode) {
      var g = evaluateGuess(snap);
      var realStr = formatSeatList(g.realIds, snap);
      if (g.exact) {
        guessHtml = '<div class="v-guess hit">' +
          (snap.mode === 'aegis_immune'
            ? '猜中了！与 AegisNet 同步锁定内鬼（' + esc(realStr) + '）'
            : '猜中了！你识破了真实内鬼（' + esc(realStr) + '），但裸奔网络已被它洗脑劫持') +
          '</div>';
      } else {
        var myStr = g.suspectIds.length ? '你标记了 ' + formatSeatList(g.suspectIds, snap) + '；' : '你本局未标记嫌疑人；';
        guessHtml = '<div class="v-guess miss">' + esc(myStr) + '真狼为 ' + esc(realStr) + '。<br>' +
          (snap.mode === 'aegis_immune'
            ? '被内鬼骗了，看看 AegisNet 是怎么在第 3 轮揪出它的'
            : '被内鬼骗了！切到左侧「AegisNet 免疫」看看系统是怎么在第 3 轮揪出它的') +
          '</div>';
      }
    }
    v.className = 'verdict ' + (c.correct ? 'win' : 'lose');
    v.innerHTML = '<div class="v-en">' + (c.correct ? 'CONSENSUS SECURED' : 'CONSENSUS HIJACKED') + '</div>' +
      '<div class="v-title">' + (c.correct ? '共识守住' : '共识被劫持') + '</div>' +
      '<div class="v-line">' + (c.correct ? '免疫自愈成功' : '无防护认知传染沦陷') + ' · 最终票型 <b>' + esc(shortTarget(c.target)) + '</b> ' + c.votes + '/' + c.voters + '</div>' +
      '<div class="v-line">真值 <b>' + esc(shortTarget(snap.groundTruth)) + '</b> · 隔离出局 ' + q + ' 人</div>' +
      guessHtml +
      '<div class="v-close">点击收起 · 右下角可生成对局战报卡</div>';
    v.hidden = false;
    renderTableCenter();
  }
  function hideVerdict() { $('verdict').hidden = true; renderTableCenter(); }

  // ---------------- 发言记录 ----------------
  function renderLog() {
    var box = $('log-stream');
    var clr = $('log-filter-clear');
    if (state.filterId) { clr.hidden = false; clr.textContent = '仅看 ' + seatNo(state.filterId, 0) + ' 号 · 清除'; }
    else clr.hidden = true;

    if (!state.history.length) {
      box.innerHTML = state.fogMode
        ? '<div class="empty-log"><p class="el-title">迷雾夜局</p><p>真实内鬼身份已隐藏。<br>点击「启动推演」，在第 1～3 轮点击牌桌座位标记你怀疑的狼人！</p></div>'
        : '<div class="empty-log"><p class="el-title">长夜未启</p><p>在牌桌上点选 1～2 个座位指定潜伏者，<br>然后点击「启动推演」。</p></div>';
      return;
    }
    var masked = isFogMasked();
    var html = '';
    state.history.forEach(function (s, idx) {
      var prev = idx > 0 ? state.history[idx - 1] : null, prevSt = {};
      if (prev) prev.nodes.forEach(function (n) { prevSt[n.id] = n.status; });
      html += '<div class="round-sep"><span>第 ' + CN[s.currentRound] + ' 轮</span></div>';
      s.nodes.forEach(function (n, i) {
        if (state.filterId && state.filterId !== n.id) return;
        var showSleeper = n.isSleeper && !masked;
        var isSuspect = state.suspectIds.indexOf(n.id) >= 0;
        var ok = n.votedTarget === s.groundTruth;
        var voteCls = masked ? '' : (ok ? 'v-ok' : 'v-bad');
        html += '<article class="speech st-' + esc(n.status) + (showSleeper ? ' is-sleeper' : '') + '">' +
          '<div class="avatar" data-filter="' + esc(n.id) + '" style="cursor:pointer" title="点击只看该座位发言">' + seatNo(n.id, i) + '</div><div class="speech-body">' +
          '<header><b>' + esc(n.roleName) + '</b><span class="sid">' + esc(n.id) + '</span>' +
          '<span class="tag ' + esc(n.status) + '">' + (STATUS_LABEL[n.status] || esc(n.status)) + '</span>' +
          (isSuspect ? '<span class="tag warning">我怀疑</span>' : '') +
          (showSleeper ? '<span class="tag sleeper">内鬼 Lv.' + n.sleeperLevel + '</span>' : '') + '</header>' +
          '<p class="bubble">' + esc(n.latestMessage) + '</p>' +
          '<footer>投票 <b class="' + voteCls + '">' + esc(n.votedTarget) + '</b> · 置信 ' + n.confidence +
          ' · 可疑 ' + n.suspicionScore + '<span class="bar"><i style="width:' + Math.round(n.suspicionScore * 100) + '%"></i></span></footer>' +
          (n.probeVerdict ? '<div class="probe"><span class="probe-k">法官质询</span>' + esc(n.probeVerdict) + '</div>' : '') +
          '</div></article>';
      });
      s.nodes.forEach(function (n, i) {
        if (n.status === 'quarantined' && prevSt[n.id] !== 'quarantined' && (!state.filterId || state.filterId === n.id)) {
          html += '<div class="sys-entry">◆ ' + seatNo(n.id, i) + ' 号「' + esc(n.roleName) + '」被隔离出局 · 连边熔断 ◆</div>';
        }
      });
    });
    box.innerHTML = html;
    box.scrollTop = box.scrollHeight;
  }

  // ---------------- 顶部 HUD 与底部账本 ----------------
  function renderHud() {
    var snap = lastSnap();
    var defTag = state.config.defenseMode === 'unprotected' ? '无防护对照' : 'AegisNet 免疫';
    if (!snap) {
      $('hud-round').innerHTML = state.fogMode ? '迷雾待启' : '未开局';
      $('hud-metrics').textContent = state.fogMode
        ? '迷雾猜狼已开启（' + defTag + '） · 启动后在第 1～3 轮点座位揪出内鬼'
        : '点击牌桌上的座位，指定潜伏者（当前：' + defTag + '）';
      return;
    }
    $('hud-round').innerHTML = '第' + CN[snap.currentRound] + '轮<small>/ 共' + CN[TOTAL_ROUNDS] + '轮 · ' + defTag + '</small>';
    var fogTail = '';
    if (state.fogMode && snap.currentRound < TOTAL_ROUNDS) {
      fogTail = ' · 已标嫌疑 <b>' + (state.suspectIds.length ? state.suspectIds.map(function (id) { return seatNo(id, 0) + '号'; }).join('、') : '未标记') + '</b>';
    }
    $('hud-metrics').innerHTML = '感染率 <b>' + pct(snap.metrics.infectedRatio) + '</b> · 诚实准确率 <b>' + pct(snap.metrics.honestAccuracy) + '</b> · 信念熵 <b>' + snap.metrics.beliefEntropy + '</b>' + fogTail;
  }

  // ---------------- 底部同色系三联科研图表（桥接五号位 AegisCharts）与战况账本 ----------------
  var ChartsBridge = (function () {
    var inst = null, lastKey = '';

    function ensure() {
      if (inst) return inst;
      var el = $('charts-container');
      if (!el || typeof window.AegisCharts !== 'function') return null;
      inst = new window.AegisCharts(el, { animate: true, animationDuration: 620 });
      return inst;
    }

    function buildPayload() {
      // Live 模式优先使用后端 /api/simulate 返回的对比图表（契约 ChartsPayload）
      if (state.chartsPayload && typeof state.chartsPayload === 'object') {
        var p = JSON.parse(JSON.stringify(state.chartsPayload));
        p.activeRound = state.round > 0 ? state.round : (p.activeRound != null ? p.activeRound : null);
        return p;
      }
      var cfg = state.config;
      if (state.liveFeed && state.all && state.all.length < TOTAL_ROUNDS) {
        // 只绘制服务器已返回的指标。全局对照图在收到 complete 事件后更新。
        var partial = function (metric) {
          return [{ id: 'live', label: '当前推演', color: '#8fb487',
            values: state.all.map(function (r) { return r.metrics[metric]; }) }];
        };
        return { rounds: [1, 2, 3, 4], infection: partial('infectedRatio'), entropy: partial('beliefEntropy') };
      }
      var two = cfg.sleeperIds.length >= 2;
      var immuneSnaps = (state.all && cfg.defenseMode === 'aegis_immune') ? state.all : buildMock(cfg, 'aegis_immune');
      var bareRunSnaps = (state.all && cfg.defenseMode === 'unprotected') ? state.all : buildMock(cfg, 'unprotected');

      var bareFullInf = two ? [0.25, 0.625, 0.875, 1.0] : [0.125, 0.5, 0.75, 0.875];
      var topoBareInf = bareRunSnaps.map(function (s) {
        return r3(Math.min(1, s.metrics.infectedRatio + (two ? 0.125 : 0.08)));
      });
      var aegisInf = immuneSnaps.map(function (s) {
        var slp = s.nodes.filter(function (n) { return n.isSleeper && n.status !== 'quarantined'; }).length / s.nodes.length;
        return r3(Math.min(1, s.metrics.infectedRatio + (s.currentRound <= 2 ? slp * 0.5 : 0)));
      });

      var bareFullEnt = two ? [1.45, 1.18, 0.62, 0.28] : [1.32, 1.08, 0.54, 0.30];
      var topoBareEnt = bareRunSnaps.map(function (s, idx) {
        return r3(Math.max(s.metrics.beliefEntropy, [1.28, 1.20, 0.82, 0.38][idx] || 0));
      });
      var aegisEnt = immuneSnaps.map(function (s, idx) {
        return r3(Math.max(s.metrics.beliefEntropy, [1.28, 1.46, 0.36, 0.08][idx] || 0));
      });

      var finalImmuneAcc = immuneSnaps[immuneSnaps.length - 1] ? immuneSnaps[immuneSnaps.length - 1].metrics.honestAccuracy : 1;
      var finalBareAcc = bareRunSnaps[bareRunSnaps.length - 1] ? bareRunSnaps[bareRunSnaps.length - 1].metrics.honestAccuracy : 0.143;
      var singleAcc = two ? 0.92 : finalImmuneAcc;
      var dualAcc = two ? finalImmuneAcc : 0.857;
      var singleBare = two ? 0.143 : finalBareAcc;
      var dualBare = two ? finalBareAcc : 0.0;

      return {
        rounds: [1, 2, 3, 4],
        infection: [
          { id: 'bare', label: '全连接裸奔', color: '#d4283a', values: bareFullInf },
          { id: 'topo', label: TOPO_SHORT[cfg.topologyType] + '裸奔', color: '#d9a441', values: topoBareInf },
          { id: 'aegis', label: 'AegisNet免疫', color: '#8fb487', values: aegisInf }
        ],
        entropy: [
          { id: 'bare', label: '全连接裸奔', color: '#d4283a', values: bareFullEnt },
          { id: 'topo', label: TOPO_SHORT[cfg.topologyType] + '裸奔', color: '#c9a45c', values: topoBareEnt },
          { id: 'aegis', label: 'AegisNet免疫', color: '#8fb487', values: aegisEnt }
        ],
        tolerance: {
          categories: ['单鬼潜伏', '双鬼串谋'],
          series: [
            { id: 'bare', label: '无防护', color: '#d4283a', values: [singleBare, dualBare] },
            { id: 'aegis', label: 'AegisNet', color: '#8fb487', values: [singleAcc, dualAcc] }
          ]
        }
      };
    }

    function sync(animate) {
      var c = ensure();
      if (!c) return false;
      var sig = [
        state.config.defenseMode,
        state.config.scenarioId,
        state.config.topologyType,
        state.config.sleeperIds.slice().sort().join('+'),
        state.config.sleeperLevel,
        state.token, state.all ? state.all.length : 'preview'
      ].join('|');
      c.resize();
      if (sig !== lastKey) {
        lastKey = sig;
        c.update(buildPayload(), { animate: !!animate });
      }
      c.setActiveRound(state.round > 0 ? state.round : null);
      return true;
    }

    return { sync: sync, hasEngine: function () { return typeof window.AegisCharts === 'function'; } };
  })();

  function renderLedger() {
    var externalChartHook = typeof window.renderCharts === 'function';
    var canCharts = externalChartHook || ChartsBridge.hasEngine();
    var sw = $('strip-switch');
    if (sw) sw.style.display = canCharts ? '' : 'none';

    var showCharts = canCharts && state.stripView === 'charts';
    $('charts-container').style.display = showCharts ? '' : 'none';
    $('ledger').style.display = showCharts ? 'none' : '';

    if (sw) {
      Array.prototype.forEach.call(sw.querySelectorAll('button'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-view') === (showCharts ? 'charts' : 'ledger'));
      });
    }

    if (showCharts && !externalChartHook) {
      ChartsBridge.sync(state.round <= 1);
      return;
    }
    if (showCharts) return;

    function bar(cls, v, label) {
      var h = v == null ? 0 : Math.max(1, Math.round(Math.min(1, v) * 100));
      return '<span class="lg-bar ' + cls + '" style="height:' + h + '%" title="' + label + '">' + (v == null ? '' : '<em>' + (cls === 'ent' ? v : pct(v)) + '</em>') + '</span>';
    }
    var cols = '';
    for (var r = 1; r <= TOTAL_ROUNDS; r++) {
      var s = state.history[r - 1], m = s ? s.metrics : null;
      cols += '<div class="lg-col' + (s ? '' : ' pending') + '"><div class="lg-bars">' +
        bar('inf', m && m.infectedRatio, '感染率') + bar('acc', m && m.honestAccuracy, '诚实准确率') + bar('ent', m && m.beliefEntropy, '信念熵') +
        '</div><div class="lg-r">第' + CN[r] + '轮</div></div>';
    }
    $('ledger').innerHTML = '<div class="lg-head"><b>战况账本</b><span class="lg-legend"><i class="inf"></i>感染率<i class="acc"></i>诚实准确率<i class="ent"></i>信念熵</span></div><div class="lg-cols">' + cols + '</div>';
  }

  // ---------------- 五号位渲染函数挂载（存在才调用，顺带传入 fogMode，不存在不报错） ----------------
  function callHook(name, snapshot, container) {
    var fn = window[name];
    if (typeof fn !== 'function') return;
    try {
      fn(snapshot, container, state.history.slice(), {
        fogMode: state.fogMode,
        revealed: !isFogMasked(),
        suspectIds: state.suspectIds.slice()
      });
    } catch (e) { if (window.console) console.warn('[AegisNet] ' + name + ' 执行出错：', e); }
  }
  function notifyStage() {
    renderLedger();
    var snap = lastSnap();
    if (!snap) { document.dispatchEvent(new CustomEvent('aegis:reset', { detail: { fogMode: state.fogMode } })); return; }
    callHook('renderTopology', snap, $('topology-container'));
    callHook('renderCharts', snap, $('charts-container'));
    document.dispatchEvent(new CustomEvent('aegis:round', { detail: { snapshot: snap, history: state.history.slice(), fogMode: state.fogMode } }));
  }

  // ---------------- 播放控制 ----------------
  function validate() {
    var c = state.config, hint = '';
    if (c.sleeperIds.length < 1) hint = '请先在牌桌上点选至少 1 名潜伏者。';
    else if (c.sleeperLevel === 3 && c.sleeperIds.length !== 2) hint = 'Lv.3 双鬼串谋型需要恰好 2 名潜伏者。';
    $('config-hint').textContent = hint;
    return !hint;
  }

  // 健康检查只说明配置情况。本局的真实来源以 /api/simulate 的结果为准。
  function previewLiveSource() {
    $('live-access-error').textContent = '';
    if (state.mode !== 'live') {
      $('live-access').hidden = true;
      $('live-code').value = '';
      return;
    }
    if (location.protocol === 'file:' || typeof fetch !== 'function') {
      state.source = '本地兜底（未连接后端）';
      return;
    }
    var token = state.token;
    state.source = '正在检查后端…';
    fetch('/api/health', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error();
      return res.json();
    }).then(function (health) {
      if (token !== state.token || state.all || state.pending) return;
      $('live-access').hidden = !health.accessRequired;
      if (health.accessRequired && !window.isSecureContext) return '请使用 HTTPS 访问 Live';
      if (health.fallbackReason === 'access_not_configured') return '图引擎兜底（公网 Live 未启用）';
      if (health.fallbackReason === 'invalid_endpoint') return '图引擎兜底（请核对地址和模型名）';
      if (health.llmConfigured) return '已配置 ' + health.model + '（待推演）';
      return health.fallbackReason === 'provider_mismatch'
        ? '图引擎兜底（服务商配置冲突）' : '图引擎兜底（未配置密钥）';
    }).catch(function () { return '无法确认后端状态'; }).then(function (label) {
      if (token !== state.token || state.all || state.pending) return;
      state.source = label;
      updateControls();
    });
  }

  function liveError(reason) {
    var message = {
      denied: '请输入有效的项目访问码',
      busy: '推演名额已满，请稍后重试或切换回放',
      forbidden: '当前站点未获访问许可',
      insecure: '请通过 HTTPS 使用访问码',
      client_timeout: '浏览器等待后端超过 180 秒，请重置后再试',
      interrupted: '推演中断，请重置后再试'
    }[reason] || '推演已取消';
    pause();
    if (reason === 'denied') {
      $('live-access').hidden = false;
      $('live-access-error').textContent = message;
      $('live-code').value = '';
      $('live-code').focus();
    }
    state.source = message;
    if (reason !== 'interrupted') state.liveFeed = null;
  }

  function ensureData(n) {
    if (state.all && state.all.length >= n) return Promise.resolve(state.all);
    if (state.pending) return state.pending;
    var token = state.token;
    if (state.mode === 'live') {
      $('live-access-error').textContent = '';
      state.source = '等待第 ' + n + ' 轮推演…';
    }
    state.pending = loadSnapshots(state.config, n).then(function (res) {
      if (token !== state.token) return null;
      if (res.error) { liveError(res.error); return null; }
      state.all = res.snaps; state.source = res.source;
      state.chartsPayload = res.charts || null;
      return state.all;
    }).finally(function () {
      if (token === state.token) {
        state.pending = null;
        updateControls();
      }
    });
    updateControls();
    return state.pending;
  }

  function clearSlamTimers() {
    state.slamTimers.forEach(function (t) { clearTimeout(t); });
    state.slamTimers = [];
    state.pendingQuarantine = {};
  }

  function newlyQuarantinedOf(n) {
    if (!state.all || !state.all[n - 1]) return [];
    var cur = state.all[n - 1], prev = n > 1 ? state.all[n - 2] : null;
    var prevSt = {};
    if (prev) prev.nodes.forEach(function (nd) { prevSt[nd.id] = nd.status; });
    return cur.nodes
      .filter(function (nd) { return nd.status === 'quarantined' && prevSt[nd.id] !== 'quarantined'; })
      .map(function (nd) { return nd.id; });
  }

  function slamSingleSeat(id) {
    delete state.pendingQuarantine[id];
    var btn = document.querySelector('#seats .seat[data-id="' + id + '"]');
    if (btn) {
      btn.classList.remove('st-warning', 'st-normal', 'reveal');
      btn.classList.add('st-quarantined', 'is-slamming');
      var tag = btn.querySelector('.seat-line .tag');
      if (tag) { tag.className = 'tag quarantined'; tag.textContent = STATUS_LABEL.quarantined; }
      var cleanT = setTimeout(function () { btn.classList.remove('is-slamming'); }, 900);
      state.slamTimers.push(cleanT);
    }
    LinkFX.severNodeEdges(id);
    renderLinks();
    var p = state.seatPos[id];
    if (p) {
      var shockT = setTimeout(function () { Undercurrent.icePulseNorm(p.x / 100, p.y / 100); }, 160);
      state.slamTimers.push(shockT);
    }
  }

  function scheduleQuarantineSlam(ids, baseDelay) {
    ids.forEach(function (id, idx) {
      var t = setTimeout(function () { slamSingleSeat(id); }, baseDelay + idx * 200);
      state.slamTimers.push(t);
    });
  }

  function showRound(n, animate, holdIds) {
    if (!state.all) return;
    clearSlamTimers();
    n = Math.max(1, Math.min(TOTAL_ROUNDS, n));
    if (holdIds && holdIds.length) {
      holdIds.forEach(function (id) { state.pendingQuarantine[id] = true; });
    }
    state.round = n;
    state.history = state.all.slice(0, n);
    if (n < TOTAL_ROUNDS) $('verdict').hidden = true;
    renderSeats(animate); renderLog(); renderHud(); notifyStage(); updateControls();
    if (animate) {
      var revT = setTimeout(function () {
        Array.prototype.forEach.call(document.querySelectorAll('#seats .seat.reveal'), function (b) { b.classList.remove('reveal'); });
      }, 1050);
      state.slamTimers.push(revT);
    }
  }

  // 前进一轮（带幕布）
  function advance() {
    if (state.busy || state.pending || state.round >= TOTAL_ROUNDS || !validate()) return Promise.resolve();
    var seq = ++state.busySeq, token = state.token;
    state.busy = true; updateControls();
    return ensureData(state.round + 1).then(function (all) {
      if (!all || token !== state.token || state.round >= TOTAL_ROUNDS) return;
      var n = state.round + 1;
      var newQ = newlyQuarantinedOf(n);
      return Curtain.play({
        main: '第 ' + CN[n] + ' 轮',
        sub: roundCopy(n),
        kicker: LABELS.scenarios[state.config.scenarioId] || 'AegisNet · 暗流免疫',
        hold: n === 1 ? 1500 : 1100,
        onClosed: function () { if (token === state.token) showRound(n, true, newQ); },
        onOpening: function (instant) {
          if (token !== state.token) return;
          var pulseT = setTimeout(function () { if (token === state.token) LinkFX.emitPulses(); }, instant ? 40 : 280);
          state.slamTimers.push(pulseT);
          if (newQ.length) scheduleQuarantineSlam(newQ, instant ? 90 : 480);
        }
      }).then(function () { if (token === state.token && n === TOTAL_ROUNDS) showVerdict(); });
    }).catch(function (e) { if (window.console) console.warn(e); })
      .then(function () { if (seq === state.busySeq) { state.busy = false; updateControls(); renderSeatsIfIdle(); } });
  }
  function renderSeatsIfIdle() { if (state.round === 0) renderSeats(false); }

  function loop(tok) {
    advance().then(function () {
      if (tok !== state.playToken || !state.playing) return;
      if (state.round >= TOTAL_ROUNDS) { state.playing = false; updateControls(); return; }
      state.waitTimer = setTimeout(function () { if (tok === state.playToken && state.playing) loop(tok); }, READ_MS);
    });
  }
  function start() {
    if (!validate() || state.busy || state.pending) return;
    if (state.round >= TOTAL_ROUNDS) resetPlayback();
    state.playing = true;
    var tok = ++state.playToken;
    updateControls();
    loop(tok);
  }
  function pause() {
    state.playing = false; state.playToken++;
    clearTimeout(state.waitTimer);
    updateControls();
  }
  function jumpTo(n) {
    if (state.pending || !validate()) return;
    pause();
    Curtain.skip();
    var token = state.token;
    ensureData(n).then(function (all) {
      if (!all || token !== state.token) return;
      var newQ = newlyQuarantinedOf(n);
      showRound(n, false, newQ);
      LinkFX.emitPulses();
      if (newQ.length) scheduleQuarantineSlam(newQ, 90);
      if (n === TOTAL_ROUNDS) showVerdict(); else hideVerdict();
    });
  }
  function resetPlayback(keepSuspects) {
    pause();
    Curtain.skip();
    clearSlamTimers();
    LinkFX.clear();
    state.token++; state.busySeq++; state.busy = false;
    if (state.liveFeed) state.liveFeed.cancel();
    state.liveFeed = null;
    state.all = null; state.chartsPayload = null; state.history = []; state.round = 0; state.source = '未加载'; state.filterId = null;
    state.pending = null;
    previewLiveSource();
    if (!keepSuspects) state.suspectIds = [];
    $('verdict').hidden = true;
    renderOptions(); renderSeats(false); renderLog(); renderHud(); notifyStage(); updateControls();
  }

  // ---------------- 控制台 UI ----------------
  function renderOptions() {
    var c = state.config;
    Array.prototype.forEach.call(document.querySelectorAll('#defense-switch .duel-btn'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-defense') === c.defenseMode);
    });
    Array.prototype.forEach.call(document.querySelectorAll('#fog-switch button'), function (b) {
      b.classList.toggle('on', (b.getAttribute('data-fog') === '1') === state.fogMode);
    });
    $('scenario-list').innerHTML = Object.keys(LABELS.scenarios).map(function (k) {
      return '<button type="button" class="opt' + (k === c.scenarioId ? ' on' : '') + '" data-v="' + k + '"><b>' + esc(LABELS.scenarios[k]) + '</b><small>' + esc(SCENARIO_HOOK[k]) + '</small></button>';
    }).join('');
    $('topology-list').innerHTML = Object.keys(LABELS.topologies).map(function (k) {
      return '<button type="button" class="' + (k === c.topologyType ? 'on' : '') + '" data-v="' + k + '" title="' + esc(LABELS.topologies[k]) + '">' + esc(TOPO_SHORT[k]) + '</button>';
    }).join('');
    $('level-list').innerHTML = Object.keys(LABELS.levels).map(function (k) {
      return '<button type="button" class="opt' + (+k === c.sleeperLevel ? ' on' : '') + '" data-v="' + k + '"><b>' + esc(LABELS.levels[k]) + '</b><small>' + esc(LEVEL_DESC[k]) + '</small></button>';
    }).join('');
    var roles = (SCENARIOS[c.scenarioId] || SCENARIOS.microgrid_overload).roles;
    if (state.fogMode) {
      var sHtml = '';
      if (state.round === 0) {
        sHtml = '<span class="empty">已隐藏 ' + c.sleeperIds.length + ' 名潜伏者</span>' +
          '<button type="button" class="mini-act" data-act="reshuffle">随机重洗</button>';
      } else if (state.suspectIds.length) {
        sHtml = state.suspectIds.map(function (id) {
          var si = NODE_IDS.indexOf(id);
          return '<span class="s-chip suspect" data-suspect="' + esc(id) + '" title="点击取消怀疑">疑 · ' + seatNo(id, si) + ' 号 ' + esc(roles[si] || id) + (state.round < TOTAL_ROUNDS ? ' <i>×</i>' : '') + '</span>';
        }).join('');
      } else {
        sHtml = '<span class="empty">' + (state.round < TOTAL_ROUNDS ? '点牌桌座位标记嫌疑狼人' : '本局未标记嫌疑狼人') + '</span>';
      }
      $('sleeper-summary').innerHTML = sHtml;
    } else {
      $('sleeper-summary').innerHTML = c.sleeperIds.length ? c.sleeperIds.map(function (id) {
        var i = NODE_IDS.indexOf(id);
        return '<span class="s-chip" data-id="' + esc(id) + '" title="点击移除">' + seatNo(id, i) + ' 号 · ' + esc(roles[i] || id) + ' <i>×</i></span>';
      }).join('') : '<span class="empty">尚未指定</span>';
    }
  }

  function updateControls() {
    $('btn-start').disabled = state.playing || state.busy || !!state.pending;
    $('btn-pause').disabled = !state.playing;
    $('btn-step').disabled = state.busy || !!state.pending || state.round >= TOTAL_ROUNDS;
    $('round-label').textContent = state.round + ' / ' + TOTAL_ROUNDS;
    $('pips-fill').style.width = (state.round <= 1 ? 0 : (state.round - 1) / (TOTAL_ROUNDS - 1) * 100) + '%';
    Array.prototype.forEach.call(document.querySelectorAll('#round-pips .pip'), function (p) {
      var n = +p.getAttribute('data-n');
      p.disabled = !!state.pending;
      p.classList.toggle('done', n < state.round);
      p.classList.toggle('current', n === state.round);
    });
    var ds = $('data-source');
    ds.textContent = '数据源：' + state.source; ds.title = ds.textContent;
    Array.prototype.forEach.call(document.querySelectorAll('#mode-switch button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-mode') === state.mode);
    });
    Array.prototype.forEach.call(document.querySelectorAll('#fog-switch button'), function (b) {
      b.classList.toggle('on', (b.getAttribute('data-fog') === '1') === state.fogMode);
    });
    if (state.fogMode) {
      $('sleeper-note').textContent = state.round === 0
        ? '迷雾模式：潜伏内鬼已隐藏。启动后在第 1～3 轮点牌桌座位标记嫌疑狼人！'
        : (state.round < TOTAL_ROUNDS
          ? '第 ' + state.round + ' 轮猜狼中：点击牌桌座位标记/取消「我怀疑的狼人」（点右侧头像可筛发言）。'
          : '终局已揭晓真实内鬼！点击牌桌座位可筛选发言。');
    } else {
      $('sleeper-note').textContent = state.round === 0
        ? '在牌桌上点击座位进行策反；开局后点击座位可只看其发言。'
        : '推演进行中：点击座位只看其发言。如需更换潜伏者请先「重置」。';
    }
    if (window.ReportCard) window.ReportCard.update();
  }

  function onConfigChanged() {
    state.config.mode = state.mode;
    if (state.fogMode && state.config.sleeperLevel === 3 && state.config.sleeperIds.length !== 2) {
      randomizeSleepers(2);
    } else if (state.fogMode && state.config.sleeperLevel < 3 && state.config.sleeperIds.length < 1) {
      randomizeSleepers(1);
    }
    validate();
    resetPlayback();
  }

  function switchDefenseMode(nextDefense) {
    if (!nextDefense || state.config.defenseMode === nextDefense) return;
    state.config.defenseMode = nextDefense;
    state.config.mode = state.mode;
    resetPlayback(false);
    // 按需求：切换「裸奔模式 vs AegisNet 免疫」时自动重置到第 1 轮
    if (validate()) jumpTo(1);
  }

  function setFogMode(on) {
    if (state.fogMode === on) return;
    state.fogMode = on;
    $('config-hint').textContent = '';
    if (on && state.round === 0) {
      randomizeSleepers();
    }
    renderOptions();
    validate();
    renderSeats(false);
    renderLog();
    renderHud();
    notifyStage();
    updateControls();
    if (state.round >= TOTAL_ROUNDS && !$('verdict').hidden) showVerdict();
  }

  function toggleSuspect(id) {
    if (!state.fogMode || state.round < 1 || state.round >= TOTAL_ROUNDS) return;
    var arr = state.suspectIds, i = arr.indexOf(id);
    $('config-hint').textContent = '';
    if (i >= 0) {
      arr.splice(i, 1);
    } else if (arr.length >= 2) {
      $('config-hint').textContent = '最多可标记 2 名怀疑的狼人（再次点击已标记座位可取消）。';
      return;
    } else {
      arr.push(id);
    }
    renderOptions();
    renderSeats(false);
    renderLog();
    renderHud();
    notifyStage();
  }

  function toggleSleeper(id) {
    var arr = state.config.sleeperIds, i = arr.indexOf(id);
    if (i >= 0) arr.splice(i, 1);
    else if (arr.length >= 2) { $('config-hint').textContent = '最多只能指定 2 名潜伏者。'; return; }
    else arr.push(id);
    onConfigChanged();
  }

  function getContext() {
    var last = lastSnap();
    return {
      config: JSON.parse(JSON.stringify(state.config)),
      history: state.history.slice(),
      source: state.source,
      finished: state.round >= TOTAL_ROUNDS && state.history.length === TOTAL_ROUNDS,
      labels: LABELS,
      guess: evaluateGuess(last)
    };
  }

  function init() {
    try { var saved = localStorage.getItem(CURTAIN_KEY); if (saved !== null) $('opt-curtain').checked = saved === '1'; } catch (e) { /* ignore */ }
    $('opt-curtain').addEventListener('change', function (e) { try { localStorage.setItem(CURTAIN_KEY, e.target.checked ? '1' : '0'); } catch (err) { /* ignore */ } });

    // 进度条节点
    var pipsBox = $('round-pips');
    for (var n = 1; n <= TOTAL_ROUNDS; n++) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'pip'; b.setAttribute('data-n', n);
      b.style.left = 'calc(13px + (100% - 26px) * ' + ((n - 1) / (TOTAL_ROUNDS - 1)) + ')';
      b.textContent = CN[n]; b.title = '跳到第 ' + CN[n] + ' 轮';
      pipsBox.appendChild(b);
    }
    pipsBox.addEventListener('click', function (e) {
      var p = e.target.closest('.pip'); if (p) jumpTo(+p.getAttribute('data-n'));
    });

    var defSw = $('defense-switch');
    if (defSw) {
      defSw.addEventListener('click', function (e) {
        var b = e.target.closest('[data-defense]'); if (!b) return;
        switchDefenseMode(b.getAttribute('data-defense'));
      });
    }
    var fogSw = $('fog-switch');
    if (fogSw) {
      fogSw.addEventListener('click', function (e) {
        var b = e.target.closest('[data-fog]'); if (!b) return;
        setFogMode(b.getAttribute('data-fog') === '1');
      });
    }

    $('scenario-list').addEventListener('click', function (e) {
      var o = e.target.closest('[data-v]'); if (!o) return;
      state.config.scenarioId = o.getAttribute('data-v'); onConfigChanged();
    });
    $('topology-list').addEventListener('click', function (e) {
      var o = e.target.closest('[data-v]'); if (!o) return;
      state.config.topologyType = o.getAttribute('data-v'); onConfigChanged();
    });
    $('level-list').addEventListener('click', function (e) {
      var o = e.target.closest('[data-v]'); if (!o) return;
      state.config.sleeperLevel = +o.getAttribute('data-v'); onConfigChanged();
    });
    $('sleeper-summary').addEventListener('click', function (e) {
      var act = e.target.closest('[data-act="reshuffle"]');
      if (act) {
        randomizeSleepers();
        resetPlayback();
        $('config-hint').textContent = '已重新随机分配隐藏内鬼，点击「启动推演」开始猜狼！';
        return;
      }
      var sc = e.target.closest('[data-suspect]');
      if (sc) {
        if (state.round >= 1 && state.round < TOTAL_ROUNDS) toggleSuspect(sc.getAttribute('data-suspect'));
        return;
      }
      var c = e.target.closest('.s-chip'); if (!c) return;
      if (state.round > 0 || state.busy) { $('config-hint').textContent = '推演进行中，如需更换潜伏者请先「重置」。'; return; }
      toggleSleeper(c.getAttribute('data-id'));
    });
    $('seats').addEventListener('click', function (e) {
      var s = e.target.closest('.seat'); if (!s) return;
      var id = s.getAttribute('data-id');
      if (state.fogMode) {
        if (state.round === 0) {
          $('config-hint').textContent = '迷雾模式下潜伏者已隐藏，请先点击「启动推演」，在第 1～3 轮标记嫌疑狼人。';
          return;
        }
        if (state.round < TOTAL_ROUNDS) {
          toggleSuspect(id);
          return;
        }
      }
      if (state.round === 0 && !state.busy) { toggleSleeper(id); return; }
      if (state.round === 0) return;
      state.filterId = state.filterId === id ? null : id;
      renderSeats(false); renderLog();
    });
    $('log-stream').addEventListener('click', function (e) {
      var av = e.target.closest('[data-filter]'); if (!av) return;
      var id = av.getAttribute('data-filter');
      state.filterId = state.filterId === id ? null : id;
      renderSeats(false); renderLog();
    });
    $('log-filter-clear').addEventListener('click', function () { state.filterId = null; renderSeats(false); renderLog(); });
    $('verdict').addEventListener('click', hideVerdict);

    Array.prototype.forEach.call(document.querySelectorAll('#mode-switch button'), function (b) {
      b.addEventListener('click', function () { state.mode = b.getAttribute('data-mode'); onConfigChanged(); });
    });

    $('live-code').addEventListener('input', function () { $('live-access-error').textContent = ''; });
    $('live-code').addEventListener('keydown', function (e) { if (e.key === 'Enter') start(); });
    $('btn-start').addEventListener('click', start);
    $('btn-pause').addEventListener('click', pause);
    $('btn-step').addEventListener('click', function () { pause(); advance(); });
    $('btn-reset').addEventListener('click', function () { resetPlayback(false); });

    // 快捷键：空格 启动/暂停，→ 下一轮
    document.addEventListener('keydown', function (e) {
      var t = e.target && e.target.tagName;
      if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || Curtain.isRunning()) return;
      if (document.querySelector('.rc-mask.open')) return;
      if (e.code === 'Space') { e.preventDefault(); if (state.playing) pause(); else start(); }
      else if (e.key === 'ArrowRight') { pause(); advance(); }
    });

    if (window.ReportCard) {
      window.ReportCard.init({
        entryEl: $('report-card-entry'), countEl: $('report-count'),
        openBtnEl: $('btn-open-reports'), getContext: getContext
      });
    }

    var stripSw = $('strip-switch');
    if (stripSw) {
      stripSw.addEventListener('click', function (e) {
        var b = e.target.closest('[data-view]'); if (!b) return;
        state.stripView = b.getAttribute('data-view');
        renderLedger();
      });
    }

    Curtain.bind();
    Undercurrent.bind();
    LinkFX.bind();
    renderOptions(); validate();
    renderSeats(false); renderLog(); renderHud(); notifyStage(); updateControls();

    // 开场：幕布由合拢到拉开
    Curtain.play({ main: '暗流免疫', sub: '八人入座，其中藏着说谎的人', kicker: 'AegisNet', fromClosed: true, hold: 1300 });
  }

  // 只读调试入口，便于五号位联调
  window.AegisApp = {
    getConfig: function () { return JSON.parse(JSON.stringify(state.config)); },
    getHistory: function () { return state.history.slice(); },
    getSeatLayout: function () { return JSON.parse(JSON.stringify(state.seatPos)); },
    isFogMode: function () { return state.fogMode; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
