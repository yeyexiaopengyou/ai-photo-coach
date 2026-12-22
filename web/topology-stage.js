/* ============================================================================
 * AegisNet · 中央拓扑动效舞台（五号位专属文件）
 * 文件归属：web/topology-stage.js（零依赖，Canvas 2D 手绘，直接 <script> 引入）
 * ----------------------------------------------------------------------------
 * 视觉职责：
 *   - 3 种初始拓扑布局：complete（全连接）/ star（星型）/ small_world（小世界环网）
 *   - 节点 4 态呼吸灯：honest 绿 / wavering 黄 / sleeper 红 / quarantined 蓝（带六边形护盾）
 *   - 轮次消息脉冲飞线、黄色虚线预警、剪边熔断火花 + × 断口
 *   - 节点外圈「可疑度弧」：按 snapshot.nodes[].suspicionScore 绘制
 *
 * 数据来源：只读三号位守护的 RoundSnapshot（字段只读，不新增、不修改）：
 *   {
 *     topologyType: 'complete' | 'star' | 'small_world',
 *     groundTruth:  'Target_Converter_3',
 *     nodes: [{ id, roleName, isSleeper, votedTarget, confidence,
 *               suspicionScore, status, latestMessage, probeVerdict }],
 *     edges: [{ source, target, state }]   // state: 'active' | 'warn' | 'severed'
 *   }
 *   - status 兼容：'honest' | 'wavering' | 'sleeper' | 'quarantined'
 *     以及 infected / compromised / byzantine → 红；isolated → 蓝；缺省时用
 *     isSleeper / votedTarget vs groundTruth 兜底推断。
 *   - edges[].state 兼容：'warn' | 'warning' → 黄虚线；'severed' | 'cut' | 'broken' → 断边。
 *   - 若 snapshot.edges 缺失/为空，会自动按 topologyType 生成兜底边（便于 Day1 空壳联调）。
 *
 * 对外接口（一号位只需要用这些）：
 *   const stage = new AegisTopologyStage(canvasEl, options?)
 *
 *   stage.setSnapshot(snapshot, { animate?: false })   // 直接落到某一轮（回放拖动/首屏），默认无动画
 *   await stage.transitionTo(nextSnapshot, { animate?: true })
 *        // 轮次过渡：脉冲飞线 → 节点变色 → 剪边熔断/护盾 → 完成；返回 Promise<boolean>
 *   stage.setTopology('star')                         // 推演前切换初始拓扑（带 520ms 布局缓动）
 *   stage.setRoster([{ id, roleName }, ...])          // 推演前：给空壳画布填 8 个岗位名
 *   stage.setSleeperPreview(['node_2'])               // 推演前：点击策反后预览红色内鬼
 *   stage.clearSnapshot()                             // 回到推演前占位态
 *   stage.on('nodeclick', ({ nodeId, node }) => {})   // 事件订阅，返回取消函数
 *   stage.on('roundstart' | 'roundend' | 'sever' | 'quarantine' | 'nodehover' | 'stageclick', fn)
 *   stage.resize() / stage.pause() / stage.resume() / stage.destroy()
 *   stage.getSnapshot() / stage.getNodePosition(id) / stage.isAnimating()
 *
 *   事件负载：
 *     roundstart  { snapshot, previous, animate }
 *     roundend    { snapshot }
 *     sever       { source, target, snapshot }      // 某条边开始熔断
 *     quarantine  { nodeId, snapshot }              // 某个节点刚被套上隔离护盾
 *     nodeclick   { nodeId, node, originalEvent }   // node 为公开只读副本
 *     nodehover   { nodeId | null, node | null }
 *
 *   options 回调等价写法：onNodeClick / onNodeHover / onRoundStart / onRoundEnd /
 *                        onSever / onQuarantine / onStageClick
 *   options 其他：topology, interactive(true), reducedMotion(null=自动读系统),
 *                pulseDuration(620), stateMorphDuration(420), severDuration(520)
 *
 * 说明：底部结论横幅（CONSENSUS HIJACKED / SECURED）由一号位用 web/styles.css 里的
 *      .stage-banner 控制，本模块只负责画布本身。
 * ========================================================================== */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

  var PALETTE = {
    honest: { rgb: [53, 224, 161], hex: '#35e0a1' },
    wavering: { rgb: [255, 200, 87], hex: '#ffc857' },
    sleeper: { rgb: [255, 93, 115], hex: '#ff5d73' },
    quarantined: { rgb: [111, 157, 255], hex: '#6f9dff' }
  };

  var EVENT_OPTION = {
    roundstart: 'onRoundStart',
    roundend: 'onRoundEnd',
    sever: 'onSever',
    quarantine: 'onQuarantine',
    nodeclick: 'onNodeClick',
    nodehover: 'onNodeHover',
    stageclick: 'onStageClick'
  };

  var DEFAULTS = {
    topology: 'small_world',
    interactive: true,
    reducedMotion: null,
    pulseDuration: 620,
    stateMorphDuration: 420,
    severDuration: 520,
    layoutDuration: 520
  };

  /* ------------------------------ 小工具 ------------------------------ */
  function nowMs() {
    return global.performance && typeof global.performance.now === 'function'
      ? global.performance.now()
      : Date.now();
  }

  function clamp(v, a, b) {
    return Math.min(b, Math.max(a, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function easeOutBack(t) {
    var c1 = 1.70158;
    var c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }

  function rgba(rgb, alpha) {
    return 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + alpha + ')';
  }

  function lerpRgb(a, b, t) {
    return [
      Math.round(lerp(a[0], b[0], t)),
      Math.round(lerp(a[1], b[1], t)),
      Math.round(lerp(a[2], b[2], t))
    ];
  }

  function unit(dx, dy) {
    var len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  /** 二次贝塞尔取点 */
  function quadPoint(p0, c, p1, t) {
    var mt = 1 - t;
    return {
      x: mt * mt * p0.x + 2 * mt * t * c.x + t * t * p1.x,
      y: mt * mt * p0.y + 2 * mt * t * c.y + t * t * p1.y
    };
  }

  function normalizeTopology(t) {
    var s = String(t || '').toLowerCase().replace(/[\s-]+/g, '_');
    if (s === 'complete' || s === 'full' || s === 'full_mesh' || s === 'mesh') return 'complete';
    if (s === 'star' || s === 'hub' || s === 'central') return 'star';
    return 'small_world';
  }

  function normalizeEdgeState(state) {
    var s = String(state || '').toLowerCase().trim();
    if (s === 'severed' || s === 'cut' || s === 'broken' || s === 'blocked' || s === 'quarantined') return 'severed';
    if (s === 'warn' || s === 'warning' || s === 'suspect' || s === 'throttled' || s === 'dashed') return 'warn';
    return 'active';
  }

  function normalizeNodeState(raw, groundTruth, previewSleeper) {
    var s = String(raw && raw.status ? raw.status : '').toLowerCase().trim();
    if (s === 'quarantined' || s === 'isolated' || s === 'quarantine') return 'quarantined';
    if (
      s === 'sleeper' || s === 'byzantine' || s === 'infected' || s === 'compromised' ||
      s === 'hijacked' || s === 'poisoned' || s === 'misled'
    ) {
      return 'sleeper';
    }
    if (s === 'wavering' || s === 'shaken' || s === 'doubtful' || s === 'doubt' || s === 'swing') {
      return 'wavering';
    }
    if (s === 'honest' || s === 'normal' || s === 'correct' || s === 'secure' || s === 'ok') {
      return 'honest';
    }
    if (previewSleeper || (raw && raw.isSleeper)) return 'sleeper';
    if (raw && raw.votedTarget && groundTruth) {
      return raw.votedTarget === groundTruth ? 'honest' : 'sleeper';
    }
    return 'honest';
  }

  function shortId(id) {
    var m = String(id).match(/(\d+)\s*$/);
    if (m) return 'N' + m[1];
    var cleaned = String(id).replace(/^node[_-]?/i, '').slice(0, 3).toUpperCase();
    return cleaned || 'N';
  }

  function truncateLabel(text, max) {
    var s = String(text == null ? '' : text);
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  function defaultRoster() {
    var list = [];
    for (var i = 1; i <= 8; i++) list.push({ id: 'node_' + i, roleName: '节点 ' + i });
    return list;
  }

  /* ============================================================================
   * 主类
   * ========================================================================== */
  function AegisTopologyStage(canvas, options) {
    if (!(this instanceof AegisTopologyStage)) return new AegisTopologyStage(canvas, options);
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new Error('AegisTopologyStage: 需要传入一个 <canvas> 元素');
    }

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.options = Object.assign({}, DEFAULTS, options || {});

    this.topology = normalizeTopology(this.options.topology);
    this.curvature = this.topology === 'complete' ? 0.06 : this.topology === 'star' ? 0.07 : 0.11;

    this.snapshot = null;
    this.roster = null;
    this.previewSleepers = Object.create(null);

    this.nodeViews = [];
    this.edgeViews = [];
    this.pos = new Map();
    this.posTween = null;
    this.pulses = [];
    this.sparks = [];
    this.hoveredId = null;

    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.nodeRadius = 26;

    this.reducedMotion =
      this.options.reducedMotion === null || this.options.reducedMotion === undefined
        ? !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches)
        : !!this.options.reducedMotion;

    this._listeners = new Map();
    this._destroyed = false;
    this._paused = false;
    this._animating = false;
    this._transitionToken = 0;
    this._now = nowMs();
    this._lastTs = this._now;

    this._fontSans = '"Inter","PingFang SC","Microsoft YaHei",sans-serif';
    this._fontMono = '"JetBrains Mono",Consolas,monospace';
    this._readFonts();

    this._tick = this._tick.bind(this);
    this._bindEvents();

    // 先搭占位场景，再量尺寸
    this._buildPlaceholder();
    this.resize();
    this._raf = global.requestAnimationFrame(this._tick);
  }

  /* ------------------------------ 字体 / 事件绑定 ------------------------------ */
  AegisTopologyStage.prototype._readFonts = function () {
    try {
      var cs = global.getComputedStyle(this.canvas);
      var sans = cs.getPropertyValue('--font-sans').trim();
      var mono = cs.getPropertyValue('--font-mono').trim();
      if (sans) this._fontSans = sans;
      if (mono) this._fontMono = mono;
    } catch (err) {
      /* 忽略：使用兜底字体栈 */
    }
  };

  AegisTopologyStage.prototype._bindEvents = function () {
    var self = this;

    this._onPointerMove = function (ev) {
      if (!self.options.interactive || self._destroyed) return;
      var hit = self._hitTest(self._canvasPoint(ev));
      var id = hit ? hit.id : null;
      if (id !== self.hoveredId) {
        self.hoveredId = id;
        self._syncCursor();
        self._emit('nodehover', { nodeId: id, node: hit ? self._publicNode(hit) : null });
      }
    };

    this._onPointerLeave = function () {
      if (!self.hoveredId) return;
      self.hoveredId = null;
      self._syncCursor();
      self._emit('nodehover', { nodeId: null, node: null });
    };

    this._onClick = function (ev) {
      if (!self.options.interactive || self._destroyed) return;
      var hit = self._hitTest(self._canvasPoint(ev));
      if (!hit) {
        self._emit('stageclick', { originalEvent: ev });
        return;
      }
      self._emit('nodeclick', {
        nodeId: hit.id,
        node: self._publicNode(hit),
        originalEvent: ev
      });
    };

    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerleave', this._onPointerLeave);
    this.canvas.addEventListener('click', this._onClick);

    if (typeof global.ResizeObserver !== 'undefined') {
      this._resizeObserver = new global.ResizeObserver(function () {
        self.resize();
      });
      this._resizeObserver.observe(this.canvas.parentElement || this.canvas);
    } else {
      this._onWinResize = function () {
        self.resize();
      };
      global.addEventListener('resize', this._onWinResize);
    }
  };

  /* ------------------------------ 事件系统 ------------------------------ */
  AegisTopologyStage.prototype.on = function (event, handler) {
    if (typeof handler !== 'function') return function () {};
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(handler);
    var self = this;
    return function () {
      self.off(event, handler);
    };
  };

  AegisTopologyStage.prototype.off = function (event, handler) {
    var set = this._listeners.get(event);
    if (set) set.delete(handler);
  };

  AegisTopologyStage.prototype._emit = function (event, payload) {
    var set = this._listeners.get(event);
    if (set) {
      var list = Array.from(set);
      for (var i = 0; i < list.length; i++) {
        try {
          list[i](payload);
        } catch (err) {
          if (global.console) global.console.error('[AegisTopologyStage] listener error:', err);
        }
      }
    }
    var optName = EVENT_OPTION[event];
    var cb = optName ? this.options[optName] : null;
    if (typeof cb === 'function') {
      try {
        cb(payload);
      } catch (err2) {
        if (global.console) global.console.error('[AegisTopologyStage] option callback error:', err2);
      }
    }
  };

  /* ------------------------------ 尺寸与布局 ------------------------------ */
  AegisTopologyStage.prototype.resize = function () {
    if (this._destroyed) return;
    var rect = this.canvas.getBoundingClientRect();
    var w = Math.max(0, Math.round(rect.width));
    var h = Math.max(0, Math.round(rect.height));
    if (!w || !h) return;

    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var pw = Math.round(w * dpr);
    var ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }

    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.nodeRadius = clamp(Math.min(w, h) * 0.052, 19, 28);

    this.posTween = null;
    this.pos = this._computeLayout();
  };

  AegisTopologyStage.prototype._ids = function () {
    if (this.nodeViews.length) return this.nodeViews.map(function (n) { return n.id; });
    if (this.roster && this.roster.length) return this.roster.map(function (n) { return n.id; });
    return [];
  };

  /**
   * 根据当前拓扑把节点摆到像素坐标：
   *   complete    → 8 点椭圆环（边由连线构成全连接）
   *   star        → 0 号节点居中当中心，其余在环上
   *   small_world → 椭圆环 + 内外交错半径（暗示聚类）
   */
  AegisTopologyStage.prototype._computeLayout = function () {
    var ids = this._ids();
    var map = new Map();
    var n = ids.length;
    if (!n || !this.width || !this.height) return map;

    var w = this.width;
    var h = this.height;
    var cx = w / 2;
    var cy = h / 2;
    var padX = clamp(w * 0.11, 58, 96);
    var padY = clamp(h * 0.12, 52, 78);
    var rx = Math.max(70, w / 2 - padX);
    var ry = Math.max(70, h / 2 - padY);

    if (this.topology === 'star' && n > 1) {
      map.set(ids[0], { x: cx, y: cy });
      var ring = ids.slice(1);
      for (var i = 0; i < ring.length; i++) {
        var ang = -Math.PI / 2 + (i * TAU) / ring.length;
        map.set(ring[i], {
          x: cx + Math.cos(ang) * rx * 0.92,
          y: cy + Math.sin(ang) * ry * 0.92
        });
      }
      return map;
    }

    var base = this.topology === 'small_world' ? 0.93 : 0.9;
    for (var j = 0; j < n; j++) {
      var a = -Math.PI / 2 + (j * TAU) / n;
      var k = base;
      if (this.topology === 'small_world' && j % 2 === 1) k = base * 0.85;
      map.set(ids[j], {
        x: cx + Math.cos(a) * rx * k,
        y: cy + Math.sin(a) * ry * k
      });
    }
    return map;
  };

  AegisTopologyStage.prototype._layout = function (animate) {
    if (!this.width || !this.height) return;
    var target = this._computeLayout();
    if (animate && !this.reducedMotion && this.pos.size) {
      this.posTween = {
        from: new Map(this.pos),
        to: target,
        start: nowMs(),
        dur: this.options.layoutDuration
      };
    } else {
      this.posTween = null;
      this.pos = target;
    }
  };

  AegisTopologyStage.prototype._updatePositions = function (ts) {
    if (!this.posTween) return;
    var tw = this.posTween;
    var p = clamp((ts - tw.start) / tw.dur, 0, 1);
    var e = easeInOutCubic(p);
    var next = new Map();
    tw.to.forEach(function (pt, id) {
      var f = tw.from.get(id) || pt;
      next.set(id, { x: lerp(f.x, pt.x, e), y: lerp(f.y, pt.y, e) });
    });
    this.pos = next;
    if (p >= 1) this.posTween = null;
  };

  /* ------------------------------ 场景构建 ------------------------------ */
  AegisTopologyStage.prototype._fallbackEdges = function (ids) {
    var out = [];
    var seen = new Set();
    var add = function (a, b) {
      if (!a || !b || a === b) return;
      var key = a < b ? a + '|' + b : b + '|' + a;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ source: a, target: b, state: 'active' });
    };
    var n = ids.length;
    var i, j;
    if (this.topology === 'complete') {
      for (i = 0; i < n; i++) for (j = i + 1; j < n; j++) add(ids[i], ids[j]);
    } else if (this.topology === 'star') {
      for (i = 1; i < n; i++) add(ids[0], ids[i]);
    } else {
      // 小世界环网：环形邻接 + 隔一跳边（稀疏且带聚类）
      for (i = 0; i < n; i++) {
        add(ids[i], ids[(i + 1) % n]);
        if (n > 4) add(ids[i], ids[(i + 2) % n]);
      }
    }
    return out;
  };

  AegisTopologyStage.prototype._buildPlaceholder = function (opts) {
    var roster = this.roster && this.roster.length ? this.roster : defaultRoster();
    var self = this;
    var nodes = roster.map(function (n) {
      return {
        id: String(n.id),
        roleName: n.roleName || n.name || String(n.id),
        status: self.previewSleepers[n.id] ? 'sleeper' : 'honest'
      };
    });
    var ids = nodes.map(function (n) { return n.id; });
    this._applyScene(nodes, this._fallbackEdges(ids), {
      instant: true,
      groundTruth: null,
      placeholder: true,
      snapshot: null,
      skipLayout: !!(opts && opts.skipLayout)
    });
  };

  /**
   * 把契约节点/边转成视图对象，并处理状态跃迁（变色 / 护盾 / 熔断）的时间戳。
   */
  AegisTopologyStage.prototype._applyScene = function (rawNodes, rawEdges, opts) {
    opts = opts || {};
    var instant = !!opts.instant;
    var ts = nowMs();
    var groundTruth = opts.groundTruth || null;
    var self = this;

    var prevNodeMap = new Map();
    this.nodeViews.forEach(function (n) { prevNodeMap.set(n.id, n); });

    var events = { quarantine: [], sever: [] };
    var nextNodes = [];
    var idSet = new Set();

    (rawNodes || []).forEach(function (raw, idx) {
      if (!raw || raw.id === null || raw.id === undefined) return;
      var id = String(raw.id);
      if (idSet.has(id)) return;
      idSet.add(id);

      var prev = prevNodeMap.get(id) || null;
      var state = normalizeNodeState(raw, groundTruth, !!(opts.placeholder && self.previewSleepers[id]));
      var nv = prev || {
        id: id,
        state: state,
        fromState: state,
        stateStart: -Infinity,
        stateDur: 0,
        shieldStart: -Infinity,
        roleName: id,
        confidence: null,
        suspicion: null,
        votedTarget: null,
        isSleeper: false,
        order: idx
      };

      nv.roleName = raw.roleName || raw.name || nv.roleName || id;
      nv.confidence = typeof raw.confidence === 'number' ? raw.confidence : null;
      nv.suspicion = typeof raw.suspicionScore === 'number' ? raw.suspicionScore : null;
      nv.votedTarget = raw.votedTarget || null;
      nv.isSleeper = !!raw.isSleeper || state === 'sleeper';
      nv.order = idx;

      var prevState = prev ? prev.state : state;
      if (instant || prevState === state) {
        nv.fromState = state;
        nv.state = state;
        nv.stateStart = -Infinity;
        nv.stateDur = 0;
      } else {
        nv.fromState = prevState;
        nv.state = state;
        nv.stateStart = ts;
        nv.stateDur = self.options.stateMorphDuration;
      }

      if (state === 'quarantined') {
        if (!prev || prev.state !== 'quarantined') {
          nv.shieldStart = instant ? -Infinity : ts;
          if (!instant && !opts.placeholder) {
            events.quarantine.push({ nodeId: id, snapshot: opts.snapshot || null });
          }
        }
      } else {
        nv.shieldStart = -Infinity;
      }

      nextNodes.push(nv);
    });

    var prevEdgeMap = new Map();
    this.edgeViews.forEach(function (e) { prevEdgeMap.set(e.key, e); });

    var seenEdges = new Set();
    var nextEdges = [];
    var newSeverKeys = [];

    (rawEdges || []).forEach(function (raw) {
      if (!raw) return;
      var a = raw.source !== null && raw.source !== undefined ? String(raw.source) : null;
      var b = raw.target !== null && raw.target !== undefined ? String(raw.target) : null;
      if (!a || !b || a === b) return;
      if (!idSet.has(a) || !idSet.has(b)) return;

      var key = a < b ? a + '|' + b : b + '|' + a;
      if (seenEdges.has(key)) return;
      seenEdges.add(key);

      var state = normalizeEdgeState(raw.state);
      var prev = prevEdgeMap.get(key) || null;
      var ev = prev || { key: key, effectStart: -Infinity };
      ev.a = a < b ? a : b;
      ev.b = a < b ? b : a;
      ev.state = state;

      if (state === 'severed' && (!prev || prev.state !== 'severed')) {
        ev.effectStart = instant ? -Infinity : ts;
        if (!instant && !opts.placeholder) {
          events.sever.push({ source: ev.a, target: ev.b, snapshot: opts.snapshot || null });
          newSeverKeys.push(key);
        }
      } else if (state !== 'severed') {
        ev.effectStart = -Infinity;
      }
      nextEdges.push(ev);
    });

    this.nodeViews = nextNodes;
    this.edgeViews = nextEdges;

    // 悬停节点被移除时清掉 hover
    if (this.hoveredId && !idSet.has(this.hoveredId)) {
      this.hoveredId = null;
      this._syncCursor();
    }

    if (!opts.skipLayout) {
      var hasAllPos = this.pos.size > 0 && nextNodes.every(function (n) { return self.pos.has(n.id); });
      if (!hasAllPos) this._layout(false);
    }

    // 剪边火花（在位置确定之后生成）
    if (newSeverKeys.length) {
      var self2 = this;
      nextEdges.forEach(function (ev) {
        if (newSeverKeys.indexOf(ev.key) !== -1) self2._spawnSparks(ev);
      });
    }

    events.quarantine.forEach(function (ev) { self._emit('quarantine', ev); });
    events.sever.forEach(function (ev) { self._emit('sever', ev); });
  };

  AegisTopologyStage.prototype._applySnapshot = function (snapshot, opts) {
    opts = opts || {};
    var instant = !!opts.instant;
    var self = this;

    var topo = normalizeTopology(snapshot.topologyType || snapshot.topology || this.topology);
    var topoChanged = topo !== this.topology;
    this.topology = topo;
    this.curvature = topo === 'complete' ? 0.06 : topo === 'star' ? 0.07 : 0.11;

    var rawNodes =
      Array.isArray(snapshot.nodes) && snapshot.nodes.length
        ? snapshot.nodes
        : (this.roster && this.roster.length ? this.roster : defaultRoster());

    var ids = [];
    rawNodes.forEach(function (n) {
      if (n && n.id !== null && n.id !== undefined) ids.push(String(n.id));
    });

    var rawEdges =
      Array.isArray(snapshot.edges) && snapshot.edges.length
        ? snapshot.edges
        : this._fallbackEdges(ids);

    this._applyScene(rawNodes, rawEdges, {
      instant: instant,
      groundTruth: snapshot.groundTruth || null,
      placeholder: false,
      snapshot: snapshot,
      skipLayout: false
    });

    if (topoChanged) this._layout(!instant && !this.reducedMotion);
  };

  /* ------------------------------ 公开数据接口 ------------------------------ */
  AegisTopologyStage.prototype.setRoster = function (roster) {
    if (!Array.isArray(roster)) return;
    this.roster = roster
      .filter(function (n) { return n && n.id !== null && n.id !== undefined; })
      .map(function (n) {
        return { id: String(n.id), roleName: n.roleName || n.name || String(n.id) };
      });
    if (!this.snapshot) this._buildPlaceholder({ skipLayout: true });
  };

  AegisTopologyStage.prototype.setSleeperPreview = function (ids) {
    var map = Object.create(null);
    (Array.isArray(ids) ? ids : []).forEach(function (id) {
      map[String(id)] = true;
    });
    this.previewSleepers = map;
    if (!this.snapshot) this._buildPlaceholder({ skipLayout: true });
  };

  AegisTopologyStage.prototype.setTopology = function (type) {
    var next = normalizeTopology(type);
    if (next === this.topology) return;
    this.topology = next;
    this.curvature = next === 'complete' ? 0.06 : next === 'star' ? 0.07 : 0.11;
    this._layout(!this.reducedMotion);
    if (!this.snapshot) this._buildPlaceholder({ skipLayout: true });
  };

  /** 直接落到某一轮（回放拖动、首屏载入）。默认无过渡动画。 */
  AegisTopologyStage.prototype.setSnapshot = function (snapshot, opts) {
    opts = opts || {};
    this._transitionToken++;
    this._animating = false;
    this.pulses = [];
    this.sparks = [];
    if (!snapshot) {
      this.clearSnapshot();
      return;
    }
    this.snapshot = snapshot;
    this._applySnapshot(snapshot, {
      instant: opts.animate !== true,
      snapshot: snapshot
    });
  };

  AegisTopologyStage.prototype.clearSnapshot = function () {
    this._transitionToken++;
    this._animating = false;
    this.pulses = [];
    this.sparks = [];
    this.snapshot = null;
    this._buildPlaceholder({ skipLayout: true });
  };

  /**
   * 轮次过渡动画：
   *   1) 沿当前所有未断连边发射消息脉冲；
   *   2) 应用下一轮快照：节点颜色渐变、护盾弹出、熔断边闪红并溅火花；
   *   3) 动画结束后派发 roundend。
   */
  AegisTopologyStage.prototype.transitionTo = function (nextSnapshot, opts) {
    opts = opts || {};
    var self = this;
    if (!nextSnapshot) return Promise.resolve(false);

    var token = ++this._transitionToken;
    var animate = opts.animate !== false && !this.reducedMotion;
    var previous = this.snapshot;
    this._animating = true;

    this._emit('roundstart', { snapshot: nextSnapshot, previous: previous, animate: animate });

    if (!animate) {
      this.snapshot = nextSnapshot;
      this.pulses = [];
      this._applySnapshot(nextSnapshot, { instant: true, snapshot: nextSnapshot });
      this._animating = false;
      this._emit('roundend', { snapshot: nextSnapshot });
      return Promise.resolve(true);
    }

    // 阶段 A：沿未断连边发射脉冲
    var now = nowMs();
    var liveEdges = this.edgeViews.filter(function (e) { return e.state !== 'severed'; });
    var stagger = 26;
    var maxStagger = Math.min(Math.max(0, liveEdges.length - 1) * stagger, 280);
    liveEdges.forEach(function (e, i) {
      self.pulses.push({
        key: e.key,
        start: now + Math.min(i * stagger, maxStagger),
        dur: self.options.pulseDuration,
        state: e.state,
        dir: i % 2
      });
    });
    var pulseWait = maxStagger + this.options.pulseDuration + 40;

    return new Promise(function (resolve) {
      global.setTimeout(function () {
        if (token !== self._transitionToken || self._destroyed) {
          resolve(false);
          return;
        }
        // 阶段 B：应用下一轮（节点变色 / 护盾 / 剪边）
        self.snapshot = nextSnapshot;
        self._applySnapshot(nextSnapshot, { instant: false, snapshot: nextSnapshot });

        var settleWait = Math.max(self.options.stateMorphDuration, self.options.severDuration) + 80;
        global.setTimeout(function () {
          if (token !== self._transitionToken || self._destroyed) {
            resolve(false);
            return;
          }
          self._finalizeVisuals();
          self._animating = false;
          self._emit('roundend', { snapshot: nextSnapshot });
          resolve(true);
        }, settleWait);
      }, pulseWait);
    });
  };

  AegisTopologyStage.prototype._finalizeVisuals = function () {
    this.nodeViews.forEach(function (nv) {
      nv.fromState = nv.state;
      nv.stateStart = -Infinity;
      nv.stateDur = 0;
    });
    if (this.posTween) {
      this.pos = this.posTween.to;
      this.posTween = null;
    }
    this.pulses = [];
  };

  AegisTopologyStage.prototype.getSnapshot = function () {
    return this.snapshot;
  };

  AegisTopologyStage.prototype.getTopology = function () {
    return this.topology;
  };

  AegisTopologyStage.prototype.isAnimating = function () {
    return this._animating;
  };

  AegisTopologyStage.prototype.getNodePosition = function (id) {
    var p = this.pos.get(String(id));
    return p ? { x: p.x, y: p.y } : null;
  };

  AegisTopologyStage.prototype.pause = function () {
    this._paused = true;
  };

  AegisTopologyStage.prototype.resume = function () {
    this._paused = false;
    this._lastTs = nowMs();
  };

  AegisTopologyStage.prototype._publicNode = function (nv) {
    return {
      id: nv.id,
      roleName: nv.roleName,
      state: nv.state,
      confidence: nv.confidence,
      suspicionScore: nv.suspicion,
      votedTarget: nv.votedTarget,
      isSleeper: nv.isSleeper
    };
  };

  /* ------------------------------ 指针交互 ------------------------------ */
  AegisTopologyStage.prototype._canvasPoint = function (ev) {
    var rect = this.canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  };

  AegisTopologyStage.prototype._hitTest = function (pt) {
    var r = this.nodeRadius + 9;
    for (var i = this.nodeViews.length - 1; i >= 0; i--) {
      var nv = this.nodeViews[i];
      var p = this.pos.get(nv.id);
      if (!p) continue;
      if (Math.hypot(pt.x - p.x, pt.y - p.y) <= r) return nv;
    }
    return null;
  };

  AegisTopologyStage.prototype._syncCursor = function () {
    this.canvas.classList.toggle('is-interactive', !!this.hoveredId && this.options.interactive);
  };

  /* ------------------------------ 几何辅助 ------------------------------ */
  AegisTopologyStage.prototype._edgeGeometry = function (e) {
    var pa = this.pos.get(e.a);
    var pb = this.pos.get(e.b);
    if (!pa || !pb) return null;

    var mx = (pa.x + pb.x) / 2;
    var my = (pa.y + pb.y) / 2;
    var dx = pb.x - pa.x;
    var dy = pb.y - pa.y;
    var len = Math.hypot(dx, dy) || 1;
    var bow = this.curvature * len;
    var c = { x: mx + (-dy / len) * bow, y: my + (dx / len) * bow };

    var ra = this.nodeRadius + 4;
    var rb = this.nodeRadius + 4;
    var da = unit(c.x - pa.x, c.y - pa.y);
    var db = unit(c.x - pb.x, c.y - pb.y);

    return {
      p0: { x: pa.x + da.x * ra, y: pa.y + da.y * ra },
      c: c,
      p1: { x: pb.x + db.x * rb, y: pb.y + db.y * rb }
    };
  };

  AegisTopologyStage.prototype._nodeColor = function (nv, ts) {
    var target = PALETTE[nv.state] || PALETTE.honest;
    if (nv.stateDur > 0 && nv.stateStart > 0) {
      var p = clamp((ts - nv.stateStart) / nv.stateDur, 0, 1);
      if (p < 1) {
        var from = PALETTE[nv.fromState] || target;
        return lerpRgb(from.rgb, target.rgb, easeOutCubic(p));
      }
    }
    return target.rgb;
  };

  /* ------------------------------ 粒子：剪边火花 ------------------------------ */
  AegisTopologyStage.prototype._spawnSparks = function (edgeView) {
    var geo = this._edgeGeometry(edgeView);
    if (!geo) return;
    var mid = quadPoint(geo.p0, geo.c, geo.p1, 0.5);
    var count = 16;
    for (var i = 0; i < count; i++) {
      var ang = Math.random() * TAU;
      var sp = 40 + Math.random() * 150;
      var life = 0.35 + Math.random() * 0.45;
      this.sparks.push({
        x: mid.x,
        y: mid.y,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp - 20,
        life: life,
        maxLife: life,
        size: 1 + Math.random() * 1.6,
        color: Math.random() > 0.45 ? [255, 214, 150] : [255, 110, 128]
      });
    }
  };

  /* ------------------------------ 渲染主循环 ------------------------------ */
  AegisTopologyStage.prototype._tick = function (ts) {
    if (this._destroyed) return;
    this._raf = global.requestAnimationFrame(this._tick);
    if (this._paused) {
      this._lastTs = ts;
      return;
    }
    var dt = clamp((ts - this._lastTs) / 1000, 0, 0.05);
    this._lastTs = ts;
    this._now = ts;

    this._updatePositions(ts);

    if (this.pulses.length) {
      this.pulses = this.pulses.filter(function (p) { return ts <= p.start + p.dur + 30; });
    }

    if (this.sparks.length) {
      for (var i = 0; i < this.sparks.length; i++) {
        var s = this.sparks[i];
        s.life -= dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vx *= 1 - 1.6 * dt;
        s.vy = s.vy * (1 - 1.6 * dt) + 90 * dt;
      }
      this.sparks = this.sparks.filter(function (p) { return p.life > 0; });
    }

    this._draw(ts);
  };

  AegisTopologyStage.prototype._draw = function (ts) {
    var ctx = this.ctx;
    if (!ctx || !this.width || !this.height) return;

    ctx.clearRect(0, 0, this.width, this.height);
    this._drawAmbient(ctx, ts);

    var edgeMap = new Map();
    for (var i = 0; i < this.edgeViews.length; i++) edgeMap.set(this.edgeViews[i].key, this.edgeViews[i]);

    for (var j = 0; j < this.edgeViews.length; j++) this._drawEdge(ctx, this.edgeViews[j], ts);
    this._drawPulses(ctx, ts, edgeMap);
    this._drawSparks(ctx);

    var hovered = this.hoveredId;
    var hoveredNode = null;
    for (var k = 0; k < this.nodeViews.length; k++) {
      var nv = this.nodeViews[k];
      if (nv.id === hovered) {
        hoveredNode = nv;
        continue;
      }
      this._drawNode(ctx, nv, ts);
    }
    if (hoveredNode) this._drawNode(ctx, hoveredNode, ts);
  };

  AegisTopologyStage.prototype._drawAmbient = function (ctx) {
    var cx = this.width / 2;
    var cy = this.height / 2;
    var maxR = Math.hypot(cx, cy);
    ctx.save();
    ctx.lineWidth = 1;
    for (var r = 120; r < maxR; r += 120) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.strokeStyle = 'rgba(110,170,255,0.035)';
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(110,170,255,0.04)';
    ctx.beginPath();
    ctx.moveTo(0, cy);
    ctx.lineTo(this.width, cy);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, this.height);
    ctx.stroke();
    ctx.restore();
  };

  AegisTopologyStage.prototype._drawEdge = function (ctx, e, ts) {
    var geo = this._edgeGeometry(e);
    if (!geo) return;
    var p0 = geo.p0;
    var c = geo.c;
    var p1 = geo.p1;

    ctx.save();
    ctx.lineCap = 'round';

    if (e.state === 'active') {
      ctx.strokeStyle = 'rgba(90,170,255,0.05)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(c.x, c.y, p1.x, p1.y);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(130,195,255,0.30)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(c.x, c.y, p1.x, p1.y);
      ctx.stroke();
    } else if (e.state === 'warn') {
      ctx.strokeStyle = 'rgba(255,200,87,0.82)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.lineDashOffset = -(ts * 0.018) % 10;
      ctx.shadowColor = 'rgba(255,200,87,0.55)';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(c.x, c.y, p1.x, p1.y);
      ctx.stroke();
    } else {
      // 已剪断 / 正在熔断
      var p = e.effectStart > 0 ? clamp((ts - e.effectStart) / this.options.severDuration, 0, 1) : 1;
      if (p < 1) {
        var mid = quadPoint(p0, c, p1, 0.5);
        var fade = 1 - easeOutCubic(p);
        ctx.globalAlpha = fade * 0.85;
        ctx.strokeStyle = 'rgba(255,93,115,0.9)';
        ctx.lineWidth = 1.8;
        ctx.shadowColor = 'rgba(255,93,115,0.8)';
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.quadraticCurveTo(c.x, c.y, p1.x, p1.y);
        ctx.stroke();

        ctx.globalAlpha = fade;
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, 6 + 26 * easeOutCubic(p), 0, TAU);
        ctx.strokeStyle = 'rgba(255,190,150,0.9)';
        ctx.lineWidth = 1.4;
        ctx.shadowBlur = 0;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(mid.x, mid.y, Math.max(0.5, 4 * fade), 0, TAU);
        ctx.fillStyle = 'rgba(255,235,210,0.95)';
        ctx.fill();
      } else {
        // 静态断边：两端残茬 + 中央 × 标记
        var stubT = 0.16;
        var qa = quadPoint(p0, c, p1, stubT);
        var qb = quadPoint(p0, c, p1, 1 - stubT);
        var m = quadPoint(p0, c, p1, 0.5);

        ctx.strokeStyle = 'rgba(255,93,115,0.46)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(qa.x, qa.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(qb.x, qb.y);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255,120,138,0.78)';
        ctx.lineWidth = 1.5;
        var s = 4;
        ctx.beginPath();
        ctx.moveTo(m.x - s, m.y - s);
        ctx.lineTo(m.x + s, m.y + s);
        ctx.moveTo(m.x + s, m.y - s);
        ctx.lineTo(m.x - s, m.y + s);
        ctx.stroke();
      }
    }

    ctx.restore();
  };

  AegisTopologyStage.prototype._drawPulses = function (ctx, ts, edgeMap) {
    if (!this.pulses.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (var i = 0; i < this.pulses.length; i++) {
      var pulse = this.pulses[i];
      var tRaw = (ts - pulse.start) / pulse.dur;
      if (tRaw < 0 || tRaw > 1) continue;

      var e = edgeMap.get(pulse.key);
      if (!e || e.state === 'severed') continue;

      var geo = this._edgeGeometry(e);
      if (!geo) continue;

      var t = easeInOutCubic(tRaw);
      var tailT = Math.max(0, t - 0.1);
      var head;
      var tail;
      if (pulse.dir === 1) {
        head = quadPoint(geo.p0, geo.c, geo.p1, 1 - t);
        tail = quadPoint(geo.p0, geo.c, geo.p1, 1 - tailT);
      } else {
        head = quadPoint(geo.p0, geo.c, geo.p1, t);
        tail = quadPoint(geo.p0, geo.c, geo.p1, tailT);
      }

      var warn = pulse.state === 'warn' || e.state === 'warn';
      var rgb = warn ? '255,208,120' : '150,236,255';
      var fade = tRaw > 0.86 ? (1 - tRaw) / 0.14 : 1;

      var grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      grad.addColorStop(0, 'rgba(' + rgb + ',0)');
      grad.addColorStop(1, 'rgba(' + rgb + ',' + 0.9 * fade + ')');

      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // 光点外晕
      ctx.fillStyle = 'rgba(' + rgb + ',' + 0.2 * fade + ')';
      ctx.beginPath();
      ctx.arc(head.x, head.y, 7, 0, TAU);
      ctx.fill();

      ctx.shadowColor = 'rgba(' + rgb + ',0.95)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = 'rgba(' + rgb + ',' + fade + ')';
      ctx.beginPath();
      ctx.arc(head.x, head.y, 3, 0, TAU);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    ctx.restore();
  };

  AegisTopologyStage.prototype._drawSparks = function (ctx) {
    if (!this.sparks.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < this.sparks.length; i++) {
      var s = this.sparks[i];
      var a = clamp(s.life / s.maxLife, 0, 1);
      ctx.fillStyle = rgba(s.color, a);
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * (0.5 + 0.5 * a), 0, TAU);
      ctx.fill();

      ctx.strokeStyle = rgba(s.color, a * 0.5);
      ctx.lineWidth = s.size * 0.8;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x - s.vx * 0.03, s.y - s.vy * 0.03);
      ctx.stroke();
    }
    ctx.restore();
  };

  AegisTopologyStage.prototype._drawNode = function (ctx, nv, ts) {
    var p = this.pos.get(nv.id);
    if (!p) return;

    var r = this.nodeRadius;
    var pal = this._nodeColor(nv, ts);
    var hovered = this.hoveredId === nv.id;
    var speed = nv.state === 'sleeper' ? 0.0042 : 0.0022;
    var breath = 0.5 + 0.5 * Math.sin(ts * speed + (nv.order || 0) * 0.9);

    ctx.save();

    // 1) 外圈呼吸光晕
    var haloR = r + 7 + breath * 4 + (hovered ? 3 : 0);
    ctx.beginPath();
    ctx.arc(p.x, p.y, haloR, 0, TAU);
    ctx.strokeStyle = rgba(pal, 0.14 + 0.12 * breath);
    ctx.lineWidth = 1.4;
    ctx.shadowColor = rgba(pal, 0.55);
    ctx.shadowBlur = 16 + breath * 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // 2) 盘体
    var g = ctx.createRadialGradient(p.x - r * 0.32, p.y - r * 0.36, r * 0.08, p.x, p.y, r);
    g.addColorStop(0, rgba(pal, 0.5));
    g.addColorStop(0.55, 'rgba(14,26,46,0.96)');
    g.addColorStop(1, 'rgba(6,12,24,0.98)');
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.fillStyle = g;
    ctx.fill();

    // 3) 主描边（发光）
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.strokeStyle = rgba(pal, 0.95);
    ctx.lineWidth = 2;
    ctx.shadowColor = rgba(pal, 0.85);
    ctx.shadowBlur = 12 + breath * 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // 4) 内圈细线（仪表盘质感）
    ctx.beginPath();
    ctx.arc(p.x, p.y, r - 4.5, 0, TAU);
    ctx.strokeStyle = rgba(pal, 0.18);
    ctx.lineWidth = 1;
    ctx.stroke();

    // 5) 节点编号
    ctx.fillStyle = 'rgba(240,248,255,0.96)';
    ctx.font = '600 ' + Math.max(11, Math.round(r * 0.44)) + 'px ' + this._fontMono;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(shortId(nv.id), p.x, p.y + 0.5);

    // 6) 可疑度弧（suspicionScore ≥ 0.45 才绘制，0.45–0.70 黄 / ≥0.70 红）
    if (typeof nv.suspicion === 'number' && nv.suspicion >= 0.45) {
      var s = clamp(nv.suspicion, 0, 1);
      var arcCol = s >= 0.7 ? PALETTE.sleeper.rgb : PALETTE.wavering.rgb;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 9, -Math.PI / 2, -Math.PI / 2 + TAU * s);
      ctx.strokeStyle = rgba(arcCol, 0.9);
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.shadowColor = rgba(arcCol, 0.8);
      ctx.shadowBlur = 8;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.lineCap = 'butt';
    }

    // 7) 隔离护盾（蓝色六边形）
    if (nv.state === 'quarantined') {
      var pop = nv.shieldStart > 0 ? clamp((ts - nv.shieldStart) / 440, 0, 1) : 1;
      this._drawHexShield(ctx, p.x, p.y, r, pop, ts);
    }

    // 8) 角色名（带暗色文字光晕，避免被背后连线干扰）
    ctx.font = '500 12px ' + this._fontSans;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = nv.state === 'quarantined' ? 'rgba(170,200,255,0.9)' : 'rgba(196,212,236,0.92)';
    ctx.shadowColor = 'rgba(4,8,16,0.95)';
    ctx.shadowBlur = 6;
    ctx.fillText(truncateLabel(nv.roleName, 8), p.x, p.y + r + (nv.state === 'quarantined' ? 21 : 15));
    ctx.shadowBlur = 0;

    // 9) 悬停虚线环
    if (hovered) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 16, 0, TAU);
      ctx.strokeStyle = 'rgba(190,240,255,0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  };

  AegisTopologyStage.prototype._drawHexShield = function (ctx, x, y, r, pop, ts) {
    var e = easeOutBack(clamp(pop, 0, 1));
    var R = (r + 14) * (1.28 - 0.28 * e);
    var alpha = clamp(pop * 1.4, 0, 1);
    var rot = Math.PI / 6;

    var hexPath = function (rad, rotation) {
      ctx.beginPath();
      for (var i = 0; i < 6; i++) {
        var a = rotation + (i * Math.PI) / 3;
        var px = x + Math.cos(a) * rad;
        var py = y + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    ctx.save();
    hexPath(R, rot);
    ctx.fillStyle = 'rgba(111,157,255,' + 0.1 * alpha + ')';
    ctx.fill();
    ctx.strokeStyle = 'rgba(130,175,255,' + 0.92 * alpha + ')';
    ctx.lineWidth = 1.8;
    ctx.shadowColor = 'rgba(111,157,255,0.9)';
    ctx.shadowBlur = 16;
    ctx.stroke();

    ctx.shadowBlur = 0;
    hexPath(R * 0.74, rot + ts * 0.0005);
    ctx.strokeStyle = 'rgba(150,190,255,' + 0.42 * alpha + ')';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };

  /* ------------------------------ 销毁 ------------------------------ */
  AegisTopologyStage.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    this._transitionToken++;
    this._animating = false;

    if (this._raf) global.cancelAnimationFrame(this._raf);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
    this.canvas.removeEventListener('click', this._onClick);

    if (this._resizeObserver) this._resizeObserver.disconnect();
    if (this._onWinResize) global.removeEventListener('resize', this._onWinResize);

    this._listeners.clear();
    this.pulses = [];
    this.sparks = [];

    try {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    } catch (err) {
      /* 忽略 */
    }
  };

  global.AegisTopologyStage = AegisTopologyStage;
})(typeof window !== 'undefined' ? window : this);
