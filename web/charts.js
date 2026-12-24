/* ============================================================================
 * AegisNet · 科研对比图表（五号位专属文件）
 * 文件归属：web/charts.js（零依赖，Canvas 2D 手绘，直接 <script> 引入）
 * ----------------------------------------------------------------------------
 * 自动在容器内生成三张图卡（复用 web/styles.css 的 .charts-dock / .chart-card）：
 *   1. 认知污染感染率 I(t)      —— 多系列折线，Y 轴 0–100%
 *   2. 群体信念熵 Belief Entropy —— 多系列折线，Y 轴自动取整（bit）
 *   3. 拜占庭容错对比            —— 分组柱状图，Y 轴 0–100%（最终共识准确率）
 *
 * 对外接口（一号位只需要用这些，与旧版完全兼容）：
 *   const charts = new AegisCharts(document.getElementById('charts-dock'));
 *
 *   charts.update(payload)        // 传一次全量数据，三张图带生长动画重绘
 *   charts.setActiveRound(3)      // 折线图上画一条当前轮次竖线（传 null 清除）
 *   charts.clear()                // 清空为「等待推演数据」空态
 *   charts.resize() / charts.destroy()
 *
 * payload 形状（单位均为 0–1 的比例，不是百分数）：
 *   {
 *     rounds: [1, 2, 3, 4],                       // 可省略，默认 1..N
 *     infection: [                                // 感染率曲线 I(t)
 *       { id: 'bare', label: '裸奔 · 全连接', color: '#ff5d73', values: [0.125, 0.5, 0.875, 1] },
 *       { id: 'aegis', label: 'AegisNet 免疫网', color: '#35e0a1', values: [0.125, 0.25, 0.125, 0] }
 *     ],
 *     entropy: [                                  // 信念熵曲线（单位 bit，可 0–3）
 *       { id: 'bare', label: '裸奔 · 全连接', color: '#ff5d73', values: [1.9, 1.2, 0.55, 0.32] }
 *     ],
 *     tolerance: {                                // 容错对比柱状图
 *       categories: ['1 内鬼', '2 内鬼串谋'],
 *       series: [
 *         { id: 'bare', label: '无防护', color: '#ff5d73', values: [0.125, 0] },
 *         { id: 'aegis', label: 'AegisNet', color: '#35e0a1', values: [0.875, 0.75] }
 *       ]
 *     },
 *     activeRound: 3                              // 可选，等价于再调 setActiveRound(3)
 *   }
 *
 * 说明：
 *   - 颜色优先用 payload 里的 color；没给时按 SERIES_COLORS 轮转；
 *   - 图表的坐标/字体/网格颜色统一读取容器上的 CSS 变量（index.html 注入黑金夜局色盘，
 *     preview-stage.html 由 .aegis-lab 提供暗夜实验室色盘），换肤只改 CSS；
 *   - 小高度底栏（约 172px 高、画布约 230×122）自动进入紧凑排版：更窄的轴距、
 *     更少的 Y 刻度、更小的字号，保证刻度不挤不裁；
 *   - 鼠标悬停：折线图显示当前轮次十字线 + 三系列读数，柱状图高亮柱并列出同组对比，
 *     Tooltip 为图卡内绝对定位的 DOM（样式见 styles.css 的 .chart-tip）。
 *   - 三张图全部由本模块生成 DOM，一号位只需要在 index.html 放一个空容器：
 *       <section class="charts-dock" id="charts-dock"></section>
 *   - 数值结算（感染率、信念熵、准确率）是二号位的 metrics 模块职责，本文件只负责画。
 * ========================================================================== */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

  var SERIES_COLORS = ['#d4283a', '#c9a45c', '#8fb487', '#b07d24', '#e6c98b', '#a3121f'];

  var FALLBACK = {
    text1: '#e9dfca',
    text2: '#b6a48b',
    text3: '#7f705e',
    accent: '#c9a45c',
    grid: 'rgba(201, 164, 92, 0.12)',
    gridStrong: 'rgba(201, 164, 92, 0.28)',
    bg: '#140e0d',
    fontSans: '"Inter","PingFang SC","Microsoft YaHei",sans-serif',
    fontMono: '"JetBrains Mono",Consolas,monospace'
  };

  // 标题保持精简：底栏三卡并排时标题区只有约 100px 宽，长标题会被省略号截断
  var CHART_DEFS = [
    { key: 'infection', title: '认知污染感染率', meta: 'INFECTION I(t)' },
    { key: 'entropy', title: '群体信念熵', meta: 'BELIEF ENTROPY' },
    { key: 'tolerance', title: '拜占庭容错对比', meta: 'ACCURACY' }
  ];

  /* ------------------------------ 小工具 ------------------------------ */
  function nowMs() {
    return global.performance && typeof global.performance.now === 'function'
      ? global.performance.now()
      : Date.now();
  }

  function clamp(v, a, b) {
    return Math.min(b, Math.max(a, v));
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function prefersReducedMotion() {
    return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // payload 里的颜色会写进 style，只放行常见的颜色写法
  function safeColor(c) {
    var s = String(c == null ? '' : c).trim();
    return /^[#a-zA-Z0-9(),.%\s-]{3,40}$/.test(s) ? s : '#c9a45c';
  }

  function fmtPct(v) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (Math.round(n * 1000) / 10) + '%';
  }

  function fmtBit(v) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (Math.round(n * 100) / 100) + ' bit';
  }

  function readTokens(el) {
    var t = {};
    var k;
    for (k in FALLBACK) t[k] = FALLBACK[k];
    try {
      var cs = global.getComputedStyle(el);
      var get = function (name, fallback) {
        var v = cs.getPropertyValue(name).trim();
        return v || fallback;
      };
      t.text1 = get('--text-1', FALLBACK.text1);
      t.text2 = get('--text-2', FALLBACK.text2);
      t.text3 = get('--text-3', FALLBACK.text3);
      t.accent = get('--accent', FALLBACK.accent);
      t.grid = get('--line-1', FALLBACK.grid);
      t.gridStrong = get('--line-2', FALLBACK.gridStrong);
      t.bg = get('--bg-1', FALLBACK.bg);
      t.fontSans = get('--font-sans', FALLBACK.fontSans);
      t.fontMono = get('--font-mono', FALLBACK.fontMono);
    } catch (err) {
      /* 使用兜底 token */
    }
    return t;
  }

  function normalizeSeries(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (s, i) {
      if (!s || !Array.isArray(s.values)) return;
      out.push({
        id: s.id || 'series_' + i,
        label: s.label || s.name || '系列 ' + (i + 1),
        color: s.color || SERIES_COLORS[i % SERIES_COLORS.length],
        values: s.values.map(function (v) {
          var n = Number(v);
          return Number.isFinite(n) ? n : 0;
        })
      });
    });
    return out;
  }

  function normalizePayload(payload) {
    if (!payload || typeof payload !== 'object') return null;

    var out = {
      rounds: [],
      infection: normalizeSeries(payload.infection),
      entropy: normalizeSeries(payload.entropy),
      tolerance: null,
      activeRound: payload.activeRound !== undefined ? payload.activeRound : null
    };

    if (Array.isArray(payload.rounds) && payload.rounds.length) {
      out.rounds = payload.rounds.slice();
    } else {
      var maxLen = 0;
      out.infection.concat(out.entropy).forEach(function (s) {
        maxLen = Math.max(maxLen, s.values.length);
      });
      for (var i = 1; i <= maxLen; i++) out.rounds.push(i);
    }

    var tol = payload.tolerance;
    if (tol && Array.isArray(tol.series)) {
      var series = normalizeSeries(tol.series);
      var cats = Array.isArray(tol.categories) ? tol.categories.slice() : [];
      if (!cats.length) {
        cats = series.map(function (s, i) { return '组 ' + (i + 1); });
      }
      out.tolerance = { categories: cats, series: series };
    }

    return out;
  }

  function maxPointCount(data) {
    var n = data.rounds.length;
    data.infection.concat(data.entropy).forEach(function (s) {
      n = Math.max(n, s.values.length);
    });
    return Math.max(1, n);
  }

  function roundLabelOf(rounds, i) {
    var r = rounds[i];
    if (r === undefined || r === null) return 'R' + (i + 1);
    var s = String(r);
    return /^\d+$/.test(s) ? 'R' + s : s;
  }

  function roundTitleOf(rounds, i) {
    var r = rounds[i];
    if (r === undefined || r === null) return '第 ' + (i + 1) + ' 轮';
    var s = String(r);
    return /^\d+$/.test(s) ? '第 ' + s + ' 轮' : s;
  }

  /* ------------------------------ 图例布局 ------------------------------ */
  function layoutLegend(ctx, series, startX, maxWidth, tokens, compact) {
    var items = [];
    var x = startX;
    var row = 0;
    var top = compact ? 4 : 6;
    var fs = compact ? 9 : 10;
    var rowH = compact ? 13 : 14;
    var sampleW = compact ? 8 : 10;
    var gap = compact ? 10 : 14;

    ctx.save();
    ctx.font = fs + 'px ' + tokens.fontMono;
    series.forEach(function (s) {
      var text = String(s.label || '');
      var tw = ctx.measureText(text).width;
      var itemW = sampleW + 4 + tw + gap;
      if (x > startX && x + itemW > startX + maxWidth) {
        x = startX;
        row++;
      }
      items.push({ x: x, yTop: top + row * rowH, color: s.color, label: text });
      x += itemW;
    });
    ctx.restore();

    return { items: items, rows: row + 1, height: top + (row + 1) * rowH, fs: fs, sampleW: sampleW };
  }

  function drawLegend(ctx, legend, tokens, compact) {
    var fs = compact ? 9 : 10;
    ctx.save();
    ctx.font = fs + 'px ' + tokens.fontMono;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    legend.items.forEach(function (it) {
      var cy = it.yTop + (compact ? 4.5 : 5);
      ctx.strokeStyle = it.color;
      ctx.lineWidth = compact ? 1.8 : 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(it.x, cy);
      ctx.lineTo(it.x + (compact ? 8 : 10), cy);
      ctx.stroke();
      ctx.fillStyle = tokens.text2;
      ctx.fillText(it.label, it.x + (compact ? 12 : 15), cy + 0.5);
    });
    ctx.restore();
  }

  /* ------------------------------ 空态 ------------------------------ */
  function drawEmpty(ctx, w, h, tokens) {
    ctx.save();
    ctx.strokeStyle = tokens.grid;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    if (w > 40 && h > 36) {
      ctx.strokeRect(12.5, 12.5, w - 25, h - 25);
    }
    ctx.setLineDash([]);
    ctx.fillStyle = tokens.text3;
    ctx.font = '10px ' + tokens.fontMono;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('等待推演数据 · AWAITING RUN', w / 2, h / 2);
    ctx.restore();
  }

  function roundRectTop(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, Math.max(0, h));
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  /* ============================================================================
   * 主类
   * ========================================================================== */
  function AegisCharts(container, options) {
    if (!(this instanceof AegisCharts)) return new AegisCharts(container, options);
    if (!container) throw new Error('AegisCharts: 需要传入图表容器元素');

    this.container = container;
    this.options = Object.assign(
      { animate: true, animationDuration: 720 },
      options || {}
    );

    this.tokens = readTokens(container);
    this.data = null;
    this.activeRound = null;
    this.progress = 1;
    this.charts = [];
    this._raf = null;
    this._animStart = 0;
    this._destroyed = false;
    this._hover = null;

    this._build();
    this._bindResize();
    this._drawAll();
  }

  /* ------------------------------ DOM 与尺寸 ------------------------------ */
  AegisCharts.prototype._build = function () {
    this.container.classList.add('charts-dock');
    this.container.innerHTML = '';

    var self = this;
    this.charts = CHART_DEFS.map(function (def) {
      var card = document.createElement('article');
      card.className = 'chart-card';
      card.setAttribute('data-chart', def.key);

      var head = document.createElement('header');
      head.className = 'chart-card__head';

      var title = document.createElement('h3');
      title.className = 'chart-card__title';
      title.textContent = def.title;

      var meta = document.createElement('span');
      meta.className = 'chart-card__meta';
      meta.textContent = def.meta;

      head.appendChild(title);
      head.appendChild(meta);

      var wrap = document.createElement('div');
      wrap.className = 'chart-card__canvas';

      var canvas = document.createElement('canvas');
      wrap.appendChild(canvas);

      var tip = document.createElement('div');
      tip.className = 'chart-tip';
      wrap.appendChild(tip);

      card.appendChild(head);
      card.appendChild(wrap);
      self.container.appendChild(card);

      var chart = {
        key: def.key,
        title: def.title,
        canvas: canvas,
        ctx: canvas.getContext('2d'),
        tip: tip,
        w: 0,
        h: 0,
        dpr: 1,
        _hit: null
      };
      self._bindHover(chart);
      return chart;
    });
  };

  AegisCharts.prototype._resizeChart = function (chart) {
    var wrap = chart.canvas.parentElement;
    if (!wrap) return false;
    var rect = wrap.getBoundingClientRect();
    var w = Math.max(0, Math.round(rect.width));
    var h = Math.max(0, Math.round(rect.height));
    if (!w || !h) return false;

    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var pw = Math.round(w * dpr);
    var ph = Math.round(h * dpr);
    if (chart.canvas.width !== pw || chart.canvas.height !== ph) {
      chart.canvas.width = pw;
      chart.canvas.height = ph;
    }
    chart.w = w;
    chart.h = h;
    chart.dpr = dpr;
    chart.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  };

  AegisCharts.prototype._bindResize = function () {
    var self = this;
    if (typeof global.ResizeObserver !== 'undefined') {
      this._resizeObserver = new global.ResizeObserver(function () {
        if (self._destroyed) return;
        self.resize();
      });
      this._resizeObserver.observe(this.container);
    } else {
      this._onWinResize = function () {
        self.resize();
      };
      global.addEventListener('resize', this._onWinResize);
    }
  };

  AegisCharts.prototype.resize = function () {
    if (this._destroyed) return;
    this.tokens = readTokens(this.container);
    for (var i = 0; i < this.charts.length; i++) this._resizeChart(this.charts[i]);
    this._drawAll();
  };

  /* ------------------------------ 悬停交互 ------------------------------ */
  AegisCharts.prototype._bindHover = function (chart) {
    var self = this;
    chart._onMove = function (ev) { self._onMove(chart, ev); };
    chart._onLeave = function () { self._clearHover(chart); };
    chart.canvas.addEventListener('pointermove', chart._onMove);
    chart.canvas.addEventListener('pointerdown', chart._onMove);
    chart.canvas.addEventListener('pointerleave', chart._onLeave);
    chart.canvas.addEventListener('mousemove', chart._onMove);
    chart.canvas.addEventListener('mouseleave', chart._onLeave);
    chart.canvas.setAttribute('tabindex', '0');
    chart.canvas.setAttribute('aria-label', chart.title + '圖表，方向鍵可切換輪次讀數');
    chart._onKey = function (ev) {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Escape') return;
      if (ev.key === 'Escape') { self._clearHover(chart); return; }
      var hit = chart._hit; if (!hit) return;
      var cur = self._hover && self._hover.key === chart.key ? self._hover.index : -1;
      var max = hit.type === 'line' ? hit.n - 1 : hit.bars.length - 1;
      if (max < 0) return;
      var idx = cur < 0 ? (ev.key === 'ArrowRight' ? 0 : max)
        : Math.min(max, Math.max(0, cur + (ev.key === 'ArrowRight' ? 1 : -1)));
      var found = { key: chart.key, kind: hit.type, index: idx };
      self._hover = found; self._drawAll();
      var x = hit.type === 'line' ? hit.x0 + hit.plotW * (hit.n > 1 ? idx / (hit.n - 1) : .5)
        : hit.bars[idx].x + hit.bars[idx].w / 2;
      self._showTip(chart, x, hit.padT + 10, found);
      ev.preventDefault();
    };
    chart.canvas.addEventListener('keydown', chart._onKey);
    chart.canvas.addEventListener('blur', chart._onLeave);
  };

  AegisCharts.prototype._clearHover = function (chart) {
    this._hideTip(chart);
    if (this._hover && this._hover.key === chart.key) {
      this._hover = null;
      this._drawAll();
    }
  };

  AegisCharts.prototype._hideTip = function (chart) {
    if (chart && chart.tip) chart.tip.classList.remove('on');
  };

  AegisCharts.prototype._hideAllTips = function () {
    for (var i = 0; i < this.charts.length; i++) this._hideTip(this.charts[i]);
    this._hover = null;
  };

  AegisCharts.prototype._onMove = function (chart, ev) {
    if (this._destroyed || this._raf) return;
    var hit = chart._hit;
    if (!hit) { this._clearHover(chart); return; }
    var rect = chart.canvas.getBoundingClientRect();
    var px = ev.clientX - rect.left;
    var py = ev.clientY - rect.top;
    if (px < 0 || py < 0 || px > chart.w || py > chart.h) { this._clearHover(chart); return; }

    var found = null;

    if (hit.type === 'line') {
      if (hit.n < 1) { this._clearHover(chart); return; }
      if (py < hit.padT - 6 || py > hit.padT + hit.plotH + 10) { this._clearHover(chart); return; }
      var idx;
      if (hit.n === 1) {
        idx = 0;
      } else {
        idx = Math.round(((px - hit.x0) / hit.plotW) * (hit.n - 1));
      }
      idx = clamp(idx, 0, hit.n - 1);
      var cx = hit.n === 1 ? hit.x0 + hit.plotW / 2 : hit.x0 + hit.plotW * (idx / (hit.n - 1));
      var tol = hit.n === 1 ? 48 : Math.max(22, (hit.plotW / (hit.n - 1)) * 0.5);
      if (Math.abs(px - cx) > tol) { this._clearHover(chart); return; }
      found = { key: chart.key, kind: 'line', index: idx };
    } else if (hit.type === 'bar') {
      var best = -1, bestDist = 1e9;
      for (var i = 0; i < hit.bars.length; i++) {
        var b = hit.bars[i];
        var inX = px >= b.x - 5 && px <= b.x + b.w + 5;
        var inY = py >= Math.min(b.y, hit.baseline) - 8 && py <= hit.baseline + 10;
        var dist = Math.abs(px - (b.x + b.w / 2));
        if (inX && inY) { best = i; bestDist = 0; break; }
        if (dist < bestDist) { bestDist = dist; best = i; }
      }
      if (best < 0) { this._clearHover(chart); return; }
      var hb = hit.bars[best];
      if (bestDist > 0 && Math.abs(px - (hb.x + hb.w / 2)) > 46) { this._clearHover(chart); return; }
      found = { key: chart.key, kind: 'bar', index: best };
    }

    if (!found) { this._clearHover(chart); return; }

    var prev = this._hover;
    var same = prev && prev.key === found.key && prev.kind === found.kind && prev.index === found.index;
    if (!same) {
      this._hover = found;
      this._drawAll();
    }
    this._showTip(chart, px, py, found);
  };

  AegisCharts.prototype._tipHtml = function (chart, hover) {
    var hit = chart._hit;
    if (!hit) return '';
    var html = '';
    if (hover.kind === 'line') {
      var i = hover.index;
      html += '<div class="chart-tip__title">' + escHtml(roundTitleOf(hit.rounds, i)) + '</div>';
      hit.series.forEach(function (s) {
        var v = s.values[i];
        var txt = (v === undefined || v === null || !isFinite(v)) ? '—' : hit.tipFormat(v);
        var col = safeColor(s.color);
        html += '<div class="chart-tip__row">' +
          '<i class="chart-tip__dot" style="background:' + col + ';color:' + col + '"></i>' +
          '<span class="chart-tip__label">' + escHtml(s.label) + '</span>' +
          '<b class="chart-tip__val">' + escHtml(txt) + '</b></div>';
      });
      return html;
    }
    if (hover.kind === 'bar') {
      var b = hit.bars[hover.index];
      if (!b) return '';
      html += '<div class="chart-tip__title">' + escHtml(b.cat) + '</div>';
      hit.series.forEach(function (s) {
        var v = s.values[b.ci];
        var txt = (typeof v === 'number' && isFinite(v)) ? fmtPct(v) : '—';
        var col = safeColor(s.color);
        html += '<div class="chart-tip__row">' +
          '<i class="chart-tip__dot" style="background:' + col + ';color:' + col + '"></i>' +
          '<span class="chart-tip__label">' + escHtml(s.label) + '</span>' +
          '<b class="chart-tip__val">' + escHtml(txt) + '</b></div>';
      });
      return html;
    }
    return '';
  };

  AegisCharts.prototype._showTip = function (chart, px, py, hover) {
    var tip = chart.tip;
    var wrap = chart.canvas.parentElement;
    if (!tip || !wrap) return;
    var html = this._tipHtml(chart, hover);
    if (!html) { tip.classList.remove('on'); return; }
    var sig = chart.key + ':' + hover.kind + ':' + hover.index;
    if (tip.__sig !== sig) { tip.innerHTML = html; tip.__sig = sig; }
    tip.classList.add('on');

    var wrapW = wrap.clientWidth;
    var wrapH = wrap.clientHeight;
    var tw = tip.offsetWidth;
    var th = tip.offsetHeight;

    var left = px + 12;
    if (left + tw > wrapW - 4) left = px - tw - 12;
    if (left < 4) left = 4;
    if (left + tw > wrapW - 4) left = Math.max(4, wrapW - tw - 4);

    var top = py - th - 10;
    if (top < 4) top = py + 16;
    if (top + th > wrapH - 4) top = Math.max(4, wrapH - th - 4);

    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  };

  /* ------------------------------ 公开 API ------------------------------ */
  /**
   * 传入全量数据并重绘（默认带 720ms 生长动画）。
   * @param {Object} payload 见文件头注释
   * @param {{animate?: boolean}} [opts]
   */
  AegisCharts.prototype.update = function (payload, opts) {
    if (this._destroyed) return;
    opts = opts || {};
    this._hideAllTips();
    this.data = normalizePayload(payload);
    if (this.data && this.data.activeRound !== null && this.data.activeRound !== undefined) {
      this.activeRound = this.data.activeRound;
    }

    var animate = this.options.animate !== false && opts.animate !== false && !prefersReducedMotion();
    if (!animate || !this.data) {
      this._cancelAnim();
      this.progress = 1;
      this._drawAll();
      return;
    }
    this._startAnim();
  };

  /**
   * 高亮当前轮次（折线图竖线）。传 null 清除。
   */
  AegisCharts.prototype.setActiveRound = function (round) {
    this.activeRound = round === undefined ? null : round;
    if (this._destroyed) return;
    this._drawAll();
  };

  AegisCharts.prototype.clear = function () {
    this._cancelAnim();
    this._hideAllTips();
    this.data = null;
    this.activeRound = null;
    this.progress = 1;
    this._drawAll();
  };

  AegisCharts.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    this._cancelAnim();
    this._hideAllTips();
    if (this._resizeObserver) this._resizeObserver.disconnect();
    if (this._onWinResize) global.removeEventListener('resize', this._onWinResize);
    this.container.innerHTML = '';
    this.charts = [];
  };

  AegisCharts.prototype._startAnim = function () {
    var self = this;
    this._cancelAnim();
    this.progress = 0;
    this._animStart = nowMs();

    var step = function () {
      if (self._destroyed) return;
      var p = clamp((nowMs() - self._animStart) / self.options.animationDuration, 0, 1);
      self.progress = easeOutCubic(p);
      self._drawAll();
      if (p < 1) {
        self._raf = global.requestAnimationFrame(step);
      } else {
        self._raf = null;
        self.progress = 1;
        self._drawAll();
      }
    };
    this._raf = global.requestAnimationFrame(step);
  };

  AegisCharts.prototype._cancelAnim = function () {
    if (this._raf) global.cancelAnimationFrame(this._raf);
    this._raf = null;
  };

  /* ------------------------------ 统一绘制入口 ------------------------------ */
  AegisCharts.prototype._drawAll = function () {
    if (this._destroyed) return;
    var data = this.data;
    var tokens = this.tokens;
    var self = this;

    this.charts.forEach(function (chart) {
      if (!chart.w || !chart.h) self._resizeChart(chart);
      if (!chart.w || !chart.h) return;

      var ctx = chart.ctx;
      chart._hit = null;
      ctx.clearRect(0, 0, chart.w, chart.h);

      if (!data) {
        drawEmpty(ctx, chart.w, chart.h, tokens);
        return;
      }

      if (chart.key === 'infection') {
        self._drawLineChart(chart, {
          series: data.infection,
          rounds: data.rounds,
          n: maxPointCount(data),
          yMin: 0,
          yMax: 1,
          ticks: 4,
          formatYTick: function (v) { return Math.round(v * 100) + '%'; },
          tipFormat: fmtPct,
          activeIndex: self._activeIndex(data.rounds),
          progress: self.progress
        });
      } else if (chart.key === 'entropy') {
        var yMax = entropyYMax(data.entropy);
        var ticks = yMax % 4 === 0 ? 4 : (yMax % 3 === 0 ? 3 : 4);
        self._drawLineChart(chart, {
          series: data.entropy,
          rounds: data.rounds,
          n: maxPointCount(data),
          yMin: 0,
          yMax: yMax,
          ticks: ticks,
          formatYTick: function (v) { return String(parseFloat(v.toFixed(2))); },
          tipFormat: fmtBit,
          activeIndex: self._activeIndex(data.rounds),
          progress: self.progress
        });
      } else if (chart.key === 'tolerance') {
        self._drawBarChart(chart, {
          categories: data.tolerance ? data.tolerance.categories : [],
          series: data.tolerance ? data.tolerance.series : [],
          progress: self.progress
        });
      }
    });
  };

  AegisCharts.prototype._activeIndex = function (rounds) {
    if (this.activeRound === null || this.activeRound === undefined) return -1;
    var target = String(this.activeRound);
    for (var i = 0; i < rounds.length; i++) {
      if (String(rounds[i]) === target) return i;
    }
    return -1;
  };

  AegisCharts.prototype._hoverIndex = function (chart, kind) {
    var h = this._hover;
    return (h && h.key === chart.key && h.kind === kind) ? h.index : -1;
  };

  /* ------------------------------ 折线图 ------------------------------ */
  AegisCharts.prototype._drawLineChart = function (chart, cfg) {
    var ctx = chart.ctx;
    var w = chart.w;
    var h = chart.h;
    var tokens = this.tokens;

    if (!cfg.series.length) {
      drawEmpty(ctx, w, h, tokens);
      return;
    }

    // 小高度底栏（画布约 230×122）进入紧凑排版：刻度更少、字号更小、轴距更窄
    var compact = h < 152 || w < 252;
    var fs = compact ? 9 : 10;
    var padL = compact ? 32 : 42;
    var padR = compact ? 8 : 16;
    var padB = compact ? 16 : 22;
    var legend = layoutLegend(ctx, cfg.series, padL, w - padL - padR, tokens, compact);
    var padT = (compact ? 4 : 6) + legend.rows * (compact ? 13 : 14) + (compact ? 4 : 6);
    var plotW = w - padL - padR;
    var plotH = h - padT - padB;
    if (plotW < 24 || plotH < 24) return;

    var yMin = cfg.yMin;
    var yMax = cfg.yMax;
    var yOf = function (v) {
      return padT + plotH * (1 - clamp((v - yMin) / (yMax - yMin || 1), 0, 1));
    };
    var xOf = function (i) {
      return cfg.n > 1 ? padL + plotW * (i / (cfg.n - 1)) : padL + plotW * 0.5;
    };

    var ticks = compact ? Math.min(cfg.ticks, 2) : cfg.ticks;

    // 网格与 Y 轴刻度
    ctx.save();
    ctx.font = fs + 'px ' + tokens.fontMono;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    for (var t = 0; t <= ticks; t++) {
      var v = yMin + ((yMax - yMin) * t) / ticks;
      var gy = Math.round(yOf(v)) + 0.5;
      ctx.strokeStyle = tokens.grid;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(w - padR, gy);
      ctx.stroke();

      ctx.fillStyle = tokens.text3;
      ctx.fillText(cfg.formatYTick(v), padL - (compact ? 5 : 8), gy);
    }
    ctx.restore();

    // X 轴轮次标签（点太密时自动隔点显示，避免重叠）
    ctx.save();
    ctx.font = fs + 'px ' + tokens.fontMono;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = tokens.text3;
    var xStep = Math.max(1, Math.ceil((cfg.n * (compact ? 24 : 30)) / Math.max(1, plotW)));
    for (var xi = 0; xi < cfg.n; xi++) {
      if (xi % xStep !== 0 && xi !== cfg.n - 1) continue;
      ctx.fillText(roundLabelOf(cfg.rounds, xi), xOf(xi), padT + plotH + (compact ? 4 : 7));
    }
    ctx.restore();

    // 当前轮次竖线
    if (cfg.activeIndex >= 0 && cfg.activeIndex < cfg.n) {
      var ax = xOf(cfg.activeIndex);
      ctx.save();
      ctx.strokeStyle = tokens.accent;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(ax, padT);
      ctx.lineTo(ax, padT + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // 图例
    drawLegend(ctx, legend, tokens, compact);

    // 系列折线
    var reveal = clamp(cfg.progress, 0, 1);
    var dotR = compact ? 2.6 : 3.2;
    cfg.series.forEach(function (s) {
      var count = Math.min(s.values.length, cfg.n);
      if (!count) return;

      var maxSeg = Math.max(1, count - 1);
      var seg = Math.min(maxSeg, reveal * maxSeg);
      var fullIdx = Math.floor(seg);
      var frac = seg - fullIdx;

      var visible = [];
      for (var i = 0; i <= fullIdx && i < count; i++) {
        visible.push({ x: xOf(i), y: yOf(s.values[i]), dot: true });
      }
      if (frac > 0.001 && fullIdx + 1 < count) {
        var a = visible[visible.length - 1];
        var bx = xOf(fullIdx + 1);
        var by = yOf(s.values[fullIdx + 1]);
        visible.push({
          x: a.x + (bx - a.x) * frac,
          y: a.y + (by - a.y) * frac,
          dot: false
        });
      }

      if (visible.length > 1) {
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = s.color;
        ctx.lineWidth = compact ? 1.8 : 2;
        ctx.shadowColor = s.color;
        ctx.shadowBlur = compact ? 6 : 8;
        ctx.beginPath();
        for (var j = 0; j < visible.length; j++) {
          if (j === 0) ctx.moveTo(visible[j].x, visible[j].y);
          else ctx.lineTo(visible[j].x, visible[j].y);
        }
        ctx.stroke();
        ctx.restore();
      }

      for (var k = 0; k < visible.length; k++) {
        var pt = visible[k];
        if (!pt.dot) continue;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, dotR, 0, TAU);
        ctx.fillStyle = tokens.bg;
        ctx.fill();
        ctx.lineWidth = compact ? 1.5 : 1.8;
        ctx.strokeStyle = s.color;
        ctx.stroke();
      }
    });

    // 悬停十字线 + 高亮圆点
    var hoverIdx = this._hoverIndex(chart, 'line');
    if (hoverIdx >= 0 && hoverIdx < cfg.n && reveal >= 1) {
      var hx = xOf(hoverIdx);
      ctx.save();
      ctx.strokeStyle = tokens.accent;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + plotH);
      ctx.stroke();
      ctx.globalAlpha = 1;
      cfg.series.forEach(function (s) {
        if (hoverIdx >= s.values.length) return;
        var hy = yOf(s.values[hoverIdx]);
        ctx.beginPath();
        ctx.arc(hx, hy, dotR + 1.8, 0, TAU);
        ctx.fillStyle = s.color;
        ctx.shadowColor = s.color;
        ctx.shadowBlur = 10;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = tokens.bg;
        ctx.stroke();
      });
      ctx.restore();
    }

    // 记录命中区，供鼠标悬停读数使用
    chart._hit = {
      type: 'line',
      x0: padL,
      plotW: plotW,
      padT: padT,
      plotH: plotH,
      n: cfg.n,
      rounds: cfg.rounds,
      tipFormat: cfg.tipFormat,
      series: cfg.series.map(function (s) {
        return { label: s.label, color: s.color, values: s.values };
      })
    };
  };

  /* ------------------------------ 柱状图 ------------------------------ */
  AegisCharts.prototype._drawBarChart = function (chart, cfg) {
    var ctx = chart.ctx;
    var w = chart.w;
    var h = chart.h;
    var tokens = this.tokens;

    if (!cfg.series.length || !cfg.categories.length) {
      drawEmpty(ctx, w, h, tokens);
      return;
    }

    var compact = h < 152 || w < 252;
    var fs = compact ? 9 : 10;
    var padL = compact ? 32 : 42;
    var padR = compact ? 8 : 16;
    var padB = compact ? 17 : 24;
    var legend = layoutLegend(ctx, cfg.series, padL, w - padL - padR, tokens, compact);
    var labelRoom = compact ? 12 : 14;
    var padT = (compact ? 4 : 6) + legend.rows * (compact ? 13 : 14) + (compact ? 6 : 10);
    var plotW = w - padL - padR;
    var plotH = h - padT - labelRoom - padB;
    if (plotW < 24 || plotH < 24) return;

    var topY = padT + labelRoom;
    var baseline = topY + plotH;
    var yOf = function (v) {
      return baseline - plotH * clamp(v, 0, 1);
    };

    var ticks = compact ? 2 : 4;

    // 网格与 Y 轴（0–100%）
    ctx.save();
    ctx.font = fs + 'px ' + tokens.fontMono;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    for (var t = 0; t <= ticks; t++) {
      var v = t / ticks;
      var gy = Math.round(yOf(v)) + 0.5;
      ctx.strokeStyle = tokens.grid;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(w - padR, gy);
      ctx.stroke();

      ctx.fillStyle = tokens.text3;
      ctx.fillText(Math.round(v * 100) + '%', padL - (compact ? 5 : 8), gy);
    }
    ctx.restore();

    drawLegend(ctx, legend, tokens, compact);

    var reveal = clamp(cfg.progress, 0, 1);
    var cats = cfg.categories;
    var series = cfg.series;
    var catCount = cats.length;
    var sCount = series.length;
    var groupW = plotW / catCount;
    var barGap = compact ? 5 : 6;
    var barW = Math.min(compact ? 24 : 30, (groupW * 0.62 - barGap * (sCount - 1)) / sCount);
    barW = Math.max(6, barW);
    var totalW = barW * sCount + barGap * (sCount - 1);

    var hoverBar = this._hoverIndex(chart, 'bar');
    var bars = [];

    for (var ci = 0; ci < catCount; ci++) {
      var gx = padL + groupW * ci + (groupW - totalW) / 2;

      for (var si = 0; si < sCount; si++) {
        var s = series[si];
        var raw = typeof s.values[ci] === 'number' ? s.values[ci] : 0;
        var val = clamp(raw, 0, 1);
        var shown = val * reveal;
        var bx = gx + si * (barW + barGap);
        var by = yOf(shown);
        var bh = Math.max(0, baseline - by);

        bars.push({ x: bx, y: yOf(val), w: barW, h: Math.max(0, baseline - yOf(val)), ci: ci, si: si, cat: String(cats[ci]), value: val, color: s.color, label: s.label });

        var isHot = hoverBar >= 0 && bars.length - 1 === hoverBar;

        if (bh > 0.5) {
          ctx.save();
          var grad = ctx.createLinearGradient(0, by, 0, baseline);
          grad.addColorStop(0, s.color);
          grad.addColorStop(1, 'rgba(20, 14, 13, 0.45)');
          roundRectTop(ctx, bx, by, barW, bh, compact ? 3 : 4);
          ctx.fillStyle = grad;
          ctx.globalAlpha = isHot ? 1 : 0.9;
          ctx.shadowColor = s.color;
          ctx.shadowBlur = isHot ? 14 : (compact ? 7 : 10);
          ctx.fill();
          ctx.restore();

          // 柱顶高光线
          ctx.save();
          ctx.strokeStyle = s.color;
          ctx.globalAlpha = isHot ? 1 : 0.88;
          ctx.lineWidth = isHot ? 1.8 : 1.4;
          ctx.beginPath();
          ctx.moveTo(bx + 2, by + 0.5);
          ctx.lineTo(bx + barW - 2, by + 0.5);
          ctx.stroke();
          ctx.restore();
        }

        // 数值标签（生长动画后段淡入）
        var labelAlpha = clamp((reveal - 0.5) / 0.5, 0, 1);
        if (labelAlpha > 0.01) {
          ctx.save();
          ctx.globalAlpha = labelAlpha;
          ctx.fillStyle = tokens.text1;
          ctx.font = '600 ' + (compact ? 9 : 10) + 'px ' + tokens.fontMono;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(Math.round(val * 100) + '%', bx + barW / 2, yOf(val) - (compact ? 3 : 4));
          ctx.restore();
        }
      }

      // 分类标签
      ctx.save();
      ctx.fillStyle = tokens.text2;
      ctx.font = (compact ? 10 : 11) + 'px ' + tokens.fontSans;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(cats[ci]), padL + groupW * ci + groupW / 2, baseline + (compact ? 5 : 8));
      ctx.restore();
    }

    chart._hit = {
      type: 'bar',
      bars: bars,
      baseline: baseline,
      padT: padT,
      series: series.map(function (s) {
        return { label: s.label, color: s.color, values: s.values };
      })
    };
  };

  /* ------------------------------ 信念熵刻度 ------------------------------ */
  function entropyYMax(series) {
    var max = 0;
    series.forEach(function (s) {
      s.values.forEach(function (v) {
        if (Number.isFinite(v) && v > max) max = v;
      });
    });
    return Math.max(1, Math.ceil(max * 1.08));
  }

  AegisCharts.SERIES_COLORS = SERIES_COLORS;
  AegisCharts.normalizePayload = normalizePayload;

  global.AegisCharts = AegisCharts;
})(typeof window !== 'undefined' ? window : this);
