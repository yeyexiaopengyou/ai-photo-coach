/* ============================================================================
 * LastPixel · 实验图表  frontend/charts.js
 * 归属：五号位（实验曲线美化）
 *
 * 暴露到 window.LastPixelCharts：
 *   - mount(host, type, data, opts) -> 实例 { update(data), draw(), destroy() }
 *   - DEMO_DATA          示例数据（仅用于视觉联调；真实数据由二号位 benchmark/*.json 注入）
 *   - TYPES              五类图表
 *
 * 五类图表（对应立项书 5.3「重点展示图表」）：
 *   1. accuracyBudget   通信预算 – 任务准确率曲线（Group A/B/C/D，标注 10KB 演示档位）
 *   2. costTime         不同方法的平均通信消耗（KB，左轴）与任务完成时间（s，右轴）
 *   3. intervention     人类干预次数（点击 vs 语音）与通信字节节省量
 *   4. senderEdge       发送端计算能力（算力等级）与传输效率 / 端到端耗时
 *   5. voiceLatency     语音端到端耗时拆解 + D-Text vs D-Voice（RQ6）
 *
 * 特性：零依赖、Canvas 2D、DPR 自适应、入场生长动画、悬停 Tooltip、容器尺寸自适应。
 * 接口位：二号位评测 JSON 的字段若与 DEMO_DATA 结构不同，只需在 DEMO_DATA 同结构处做一次映射
 *         （见 charts.js 底部 LastPixelCharts.fromBenchmark 占位）。
 * ========================================================================== */
(function (global) {
  'use strict';

  var LP = (global.LastPixel = global.LastPixel || {});
  var doc = global.document;

  var P = {
    amber: '#ffb020',
    amber2: '#ff8a3d',
    mint: '#3ddc97',
    cyan: '#4fc3ff',
    violet: '#a78bfa',
    red: '#ff5d5d',
    gray: '#7c8896',
    text: '#e9eef4',
    text2: '#a3b1c0',
    text3: '#7e8c9b',
    grid: 'rgba(233,238,244,0.065)',
    gridStrong: 'rgba(233,238,244,0.16)'
  };

  function colorOf(c) {
    if (!c) return P.amber;
    return P[c] || c;
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function now() { return global.performance && global.performance.now ? global.performance.now() : Date.now(); }
  function raf(cb) {
    if (global.requestAnimationFrame) return global.requestAnimationFrame(cb);
    return setTimeout(function () { cb(now()); }, 16);
  }
  function caf(id) {
    if (global.cancelAnimationFrame) global.cancelAnimationFrame(id);
    else clearTimeout(id);
  }
  function isReducedMotion() {
    return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function setFont(ctx, size, weight, sans) {
    var family = sans
      ? '"HarmonyOS Sans SC","MiSans","PingFang SC","Microsoft YaHei","Segoe UI",sans-serif'
      : '"JetBrains Mono","Cascadia Code","SFMono-Regular",Consolas,"Microsoft YaHei",monospace';
    ctx.font = (weight || 500) + ' ' + size + 'px ' + family;
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
  /** 仅顶部圆角的柱形路径（y 为柱顶，h 为高度，向下延伸） */
  function barPath(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, Math.abs(h)));
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  function niceMax(v) {
    if (!(v > 0)) return 1;
    var exp = Math.floor(Math.log10(v));
    var f = v / Math.pow(10, exp);
    var nf = f <= 1 ? 1 : f <= 1.5 ? 1.5 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return nf * Math.pow(10, exp);
  }

  /* --------------------------------------------------------------------------
   * 通用绘制：图例 / 坐标轴 / 标签 / Tooltip
   * ------------------------------------------------------------------------ */
  function drawLegend(ctx, items, x, y, maxW) {
    var cx = x, cy = y;
    setFont(ctx, 11, 500, true);
    items.forEach(function (it) {
      var tw = ctx.measureText(it.name).width;
      var itemW = 20 + tw + 16;
      if (cx + itemW > x + maxW && cx > x) { cx = x; cy += 19; }
      var col = colorOf(it.color);
      if (it.type === 'rect') {
        roundRect(ctx, cx, cy - 9, 10, 10, 2.5);
        ctx.fillStyle = col;
        ctx.fill();
      } else if (it.type === 'dash') {
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, cy - 4);
        ctx.lineTo(cx + 14, cy - 4);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx, cy - 4);
        ctx.lineTo(cx + 14, cy - 4);
        ctx.stroke();
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(cx + 7, cy - 4, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = P.text2;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(it.name, cx + 20, cy - 3.5);
      cx += itemW;
    });
    return cy + 8; // 图例区域底部 y
  }

  function drawYAxis(ctx, area, cfg) {
    var step = (cfg.max - cfg.min) / cfg.ticks;
    ctx.save();
    setFont(ctx, 10.5, 500, true);
    ctx.textBaseline = 'middle';
    for (var i = 0; i <= cfg.ticks; i++) {
      var val = cfg.min + step * i;
      var y = area.y + area.h - (area.h * (val - cfg.min)) / (cfg.max - cfg.min);
      if (cfg.grid !== false) {
        ctx.strokeStyle = i === 0 ? P.gridStrong : P.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(area.x, Math.round(y) + 0.5);
        ctx.lineTo(area.x + area.w, Math.round(y) + 0.5);
        ctx.stroke();
      }
      ctx.fillStyle = P.text3;
      var label = cfg.format ? cfg.format(val) : String(Math.round(val * 100) / 100);
      if (cfg.side === 'right') {
        ctx.textAlign = 'left';
        ctx.fillText(label, area.x + area.w + 8, y);
      } else {
        ctx.textAlign = 'right';
        ctx.fillText(label, area.x - 8, y);
      }
    }
    ctx.restore();
  }

  function drawXLabels(ctx, items, y) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    items.forEach(function (it) {
      setFont(ctx, it.size || 11.5, 600, true);
      ctx.fillStyle = it.color || P.text2;
      ctx.fillText(it.lines[0], it.x, y);
      for (var i = 1; i < it.lines.length; i++) {
        setFont(ctx, 10.5, 500, true);
        ctx.fillStyle = (it.colors && it.colors[i]) || it.subColor || P.text3;
        ctx.fillText(it.lines[i], it.x, y + 17 * i + 1);
      }
    });
    ctx.restore();
  }

  function addHit(c, hit) {
    hit.id = c.type + ':' + c._hits.length;
    c._hits.push(hit);
  }

  function drawHoverMarker(ctx, hit) {
    ctx.save();
    if (hit.r != null) {
      ctx.strokeStyle = hit.color || P.amber;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hit.x, hit.y, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = hit.color || P.amber;
      ctx.beginPath();
      ctx.arc(hit.x, hit.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (hit.w != null) {
      roundRect(ctx, hit.x - 1, hit.y - 1, hit.w + 2, hit.h + 2, 4);
      ctx.strokeStyle = 'rgba(233,238,244,0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawTooltip(ctx, w, h, hit) {
    var pad = 9, lineH = 16;
    setFont(ctx, 11.5, 700, true);
    var bw = ctx.measureText(hit.title).width;
    setFont(ctx, 11, 500, true);
    hit.lines.forEach(function (l) { bw = Math.max(bw, ctx.measureText(l).width); });
    bw += pad * 2 + 4;
    var bh = pad * 2 + 17 + hit.lines.length * lineH - 2;

    var x = (hit._mx != null ? hit._mx + 14 : hit.x + 12);
    var y = (hit._my != null ? hit._my - bh - 12 : hit.y - bh - 8);
    if (x + bw > w - 4) x = w - bw - 4;
    if (x < 4) x = 4;
    if (y < 4) y = 4;
    if (y + bh > h - 4) y = h - bh - 4;

    ctx.save();
    roundRect(ctx, x, y, bw, bh, 8);
    ctx.fillStyle = 'rgba(9,13,18,0.95)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(233,238,244,0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    setFont(ctx, 11.5, 700, true);
    ctx.fillStyle = P.text;
    ctx.fillText(hit.title, x + pad, y + pad - 1);
    setFont(ctx, 11, 500, true);
    hit.lines.forEach(function (l, i) {
      ctx.fillStyle = P.text2;
      ctx.fillText(l, x + pad, y + pad + 17 + i * lineH);
    });
    ctx.restore();
  }

  /** 柱体渐变填充 */
  function barFill(ctx, x, top, w, h, color, alphaTop, alphaBottom) {
    var g = ctx.createLinearGradient(0, top, 0, top + h);
    g.addColorStop(0, hexA(color, alphaTop == null ? 0.96 : alphaTop));
    g.addColorStop(1, hexA(color, alphaBottom == null ? 0.38 : alphaBottom));
    ctx.fillStyle = g;
    barPath(ctx, x, top, w, h, Math.min(5, w / 2));
    ctx.fill();
  }

  function hexA(hex, a) {
    var h = colorOf(hex);
    if (h.charAt(0) !== '#') return h;
    var n = parseInt(h.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  /* --------------------------------------------------------------------------
   * 图表 1：通信预算 – 任务准确率曲线
   * data: { budgets:[KB], series:[{name,color,values:[%]}], highlightX:10 }
   * ------------------------------------------------------------------------ */
  function renderAccuracy(ctx, w, h, prog) {
    var c = this;
    var d = c.data;
    var budgets = d.budgets || [];
    var series = d.series || [];
    var padL = 48, padR = 18, padB = 40;
    var legendBottom = drawLegend(ctx, series.map(function (s) { return { name: s.name, color: s.color, type: 'line' }; }), padL, 20, w - padL - padR);
    var area = { x: padL, y: legendBottom + 16, w: w - padL - padR, h: h - legendBottom - 16 - padB };
    if (area.h < 30 || area.w < 40) return;

    drawYAxis(ctx, area, { min: 0, max: 100, ticks: 4, format: function (v) { return Math.round(v) + '%'; } });

    var n = budgets.length;
    var inner = 14;
    var xs = budgets.map(function (_, i) { return area.x + inner + ((area.w - inner * 2) * i) / Math.max(1, n - 1); });

    // 10KB 演示档位竖线
    var hi = budgets.indexOf(d.highlightX != null ? d.highlightX : 10);
    if (hi >= 0) {
      var hx = xs[hi];
      ctx.save();
      ctx.strokeStyle = 'rgba(255,176,32,0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(hx + 0.5, area.y);
      ctx.lineTo(hx + 0.5, area.y + area.h);
      ctx.stroke();
      ctx.setLineDash([]);
      // 顶部小标签
      var tag = '10KB 演示档位';
      setFont(ctx, 10, 600, true);
      var tw = ctx.measureText(tag).width + 14;
      var tx = clamp(hx - tw / 2, area.x, area.x + area.w - tw);
      roundRect(ctx, tx, area.y + 4, tw, 18, 9);
      ctx.fillStyle = 'rgba(255,176,32,0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,176,32,0.45)';
      ctx.stroke();
      ctx.fillStyle = P.amber;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, tx + tw / 2, area.y + 13.5);
      ctx.restore();
    }

    // 折线（裁剪生长）
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.x - 4, area.y - 6, (area.w + 8) * prog + 0.01, area.h + 12);
    ctx.clip();
    series.forEach(function (s) {
      var pts = s.values.map(function (v, i) {
        return { x: xs[i], y: area.y + area.h * (1 - clamp(v, 0, 100) / 100), v: v };
      });
      ctx.strokeStyle = colorOf(s.color);
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
      ctx.stroke();
    });
    ctx.restore();

    // 圆点 + 命中区
    series.forEach(function (s) {
      var col = colorOf(s.color);
      s.values.forEach(function (v, i) {
        var x = xs[i], y = area.y + area.h * (1 - clamp(v, 0, 100) / 100);
        ctx.save();
        ctx.globalAlpha = clamp(prog * 1.4 - 0.3, 0, 1);
        ctx.fillStyle = '#0d141b';
        ctx.beginPath();
        ctx.arc(x, y, 4.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(x, y, 3.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        addHit(c, {
          x: x, y: y, r: 13, color: col,
          title: s.name,
          lines: ['通信预算 ' + budgets[i] + ' KB', '任务准确率 ' + v + '%']
        });
      });
    });

    drawXLabels(ctx, budgets.map(function (b, i) { return { x: xs[i], lines: [b + ' KB'] }; }), area.y + area.h + 10);
  }

  /* --------------------------------------------------------------------------
   * 图表 2：平均通信消耗 vs 任务完成时间（分组双轴柱）
   * data: { groups:[{name, sub, bytes, time}], bytesUnit:'KB', timeUnit:'s' }
   * ------------------------------------------------------------------------ */
  function renderCostTime(ctx, w, h, prog) {
    var c = this;
    var d = c.data;
    var groups = d.groups || [];
    var bytesUnit = d.bytesUnit || 'KB', timeUnit = d.timeUnit || 's';
    var padL = 46, padR = 44, padB = 42;
    var legendBottom = drawLegend(ctx, [
      { name: '平均通信消耗 (' + bytesUnit + ') · 左轴', color: 'amber', type: 'rect' },
      { name: '平均完成耗时 (' + timeUnit + ') · 右轴', color: 'cyan', type: 'rect' }
    ], padL, 20, w - padL - padR);
    var area = { x: padL, y: legendBottom + 18, w: w - padL - padR, h: h - legendBottom - 18 - padB };
    if (area.h < 30 || area.w < 40) return;

    var maxB = niceMax(Math.max.apply(null, groups.map(function (g) { return g.bytes; })) * 1.18);
    var maxT = niceMax(Math.max.apply(null, groups.map(function (g) { return g.time; })) * 1.18);
    drawYAxis(ctx, area, { min: 0, max: maxB, ticks: 5, format: function (v) { return v.toFixed(1); } });
    drawYAxis(ctx, area, { min: 0, max: maxT, ticks: 5, side: 'right', grid: false, format: function (v) { return v.toFixed(1) + timeUnit; } });

    var n = groups.length;
    var band = area.w / n;
    var barW = Math.min(26, band * 0.25);
    var gap = 4;
    var base = area.y + area.h;

    groups.forEach(function (g, i) {
      var center = area.x + band * (i + 0.5);
      var bx = center - barW - gap / 2;
      var tx = center + gap / 2;

      // 消耗柱（左轴）
      var bh = Math.max(0, (g.bytes / maxB) * area.h * prog);
      if (bh > 0.5) {
        barFill(ctx, bx, base - bh, barW, bh, 'amber', 0.98, 0.36);
        ctx.save();
        setFont(ctx, 10.5, 600, true);
        ctx.fillStyle = P.amber;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.globalAlpha = clamp(prog * 1.6 - 0.5, 0, 1);
        ctx.fillText(g.bytes.toFixed(1), center - (barW + gap) / 2, base - bh - 5);
        ctx.restore();
      }
      addHit(c, { x: bx - 3, y: base - Math.max(bh, 14), w: barW + 6, h: Math.max(bh, 14), title: g.name, lines: ['平均通信消耗 ' + g.bytes.toFixed(1) + ' ' + bytesUnit] });

      // 耗时柱（右轴）
      var th = Math.max(0, (g.time / maxT) * area.h * prog);
      if (th > 0.5) {
        barFill(ctx, tx, base - th, barW, th, 'cyan', 0.92, 0.3);
        ctx.save();
        setFont(ctx, 10.5, 600, true);
        ctx.fillStyle = P.cyan;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.globalAlpha = clamp(prog * 1.6 - 0.5, 0, 1);
        ctx.fillText(g.time.toFixed(1) + timeUnit, center + (barW + gap) / 2, base - th - 5);
        ctx.restore();
      }
      addHit(c, { x: tx - 3, y: base - Math.max(th, 14), w: barW + 6, h: Math.max(th, 14), title: g.name, lines: ['平均完成耗时 ' + g.time.toFixed(1) + ' ' + timeUnit] });
    });

    drawXLabels(ctx, groups.map(function (g, i) {
      return { x: area.x + band * (i + 0.5), lines: g.sub ? [g.name, g.sub] : [g.name] };
    }), base + 10);
  }

  /* --------------------------------------------------------------------------
   * 图表 3：人类干预次数 vs 通信字节节省（点击 vs 语音）
   * data: { xs:[次数], series:[{name,color,values:[KB],fill}] }
   * ------------------------------------------------------------------------ */
  function renderIntervention(ctx, w, h, prog) {
    var c = this;
    var d = c.data;
    var xsVals = d.xs || [];
    var series = d.series || [];
    var padL = 46, padR = 18, padB = 44;
    var legendBottom = drawLegend(ctx, series.map(function (s) { return { name: s.name, color: s.color, type: 'line' }; }), padL, 20, w - padL - padR);
    var area = { x: padL, y: legendBottom + 16, w: w - padL - padR, h: h - legendBottom - 16 - padB };
    if (area.h < 30 || area.w < 40) return;

    var maxV = 0;
    series.forEach(function (s) { s.values.forEach(function (v) { maxV = Math.max(maxV, v); }); });
    var maxY = niceMax(maxV * 1.2 || 1);
    drawYAxis(ctx, area, { min: 0, max: maxY, ticks: 4, format: function (v) { return (Math.round(v * 10) / 10) + ''; } });

    var n = xsVals.length;
    var inner = 16;
    var xs = xsVals.map(function (_, i) { return area.x + inner + ((area.w - inner * 2) * i) / Math.max(1, n - 1); });
    var base = area.y + area.h;

    // 面积填充（仅 fill:true 的系列）
    series.forEach(function (s) {
      if (!s.fill) return;
      var col = colorOf(s.color);
      var pts = s.values.map(function (v, i) { return { x: xs[i], y: base - (v / maxY) * area.h }; });
      ctx.save();
      ctx.beginPath();
      ctx.rect(area.x - 2, area.y - 4, (area.w + 4) * prog + 0.01, area.h + 8);
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, base);
      pts.forEach(function (p) { ctx.lineTo(p.x, p.y); });
      ctx.lineTo(pts[pts.length - 1].x, base);
      ctx.closePath();
      var g = ctx.createLinearGradient(0, area.y, 0, base);
      g.addColorStop(0, hexA(col, 0.26));
      g.addColorStop(1, hexA(col, 0.01));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.restore();
    });

    // 折线
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.x - 4, area.y - 6, (area.w + 8) * prog + 0.01, area.h + 12);
    ctx.clip();
    series.forEach(function (s) {
      var pts = s.values.map(function (v, i) { return { x: xs[i], y: base - (v / maxY) * area.h }; });
      ctx.strokeStyle = colorOf(s.color);
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
      ctx.stroke();
    });
    ctx.restore();

    // 圆点 + 命中区
    series.forEach(function (s) {
      var col = colorOf(s.color);
      s.values.forEach(function (v, i) {
        var x = xs[i], y = base - (v / maxY) * area.h;
        ctx.save();
        ctx.globalAlpha = clamp(prog * 1.4 - 0.3, 0, 1);
        ctx.fillStyle = '#0d141b';
        ctx.beginPath(); ctx.arc(x, y, 4.6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(x, y, 3.1, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        addHit(c, {
          x: x, y: y, r: 13, color: col,
          title: s.name,
          lines: ['人类干预 ' + xsVals[i] + ' 次', '节省视觉字节 ' + v.toFixed(1) + ' KB']
        });
      });
    });

    drawXLabels(ctx, xsVals.map(function (v, i) { return { x: xs[i], lines: [v + ' 次'] }; }), base + 10);
  }

  /* --------------------------------------------------------------------------
   * 图表 4：发送端算力等级 vs 传输字节 / 端到端耗时
   * data: { stages:[{name, sub, bytes, latency}] }
   * ------------------------------------------------------------------------ */
  function renderSenderEdge(ctx, w, h, prog) {
    var c = this;
    var d = c.data;
    var stages = d.stages || [];
    var padL = 46, padR = 44, padB = 64;
    var legendBottom = drawLegend(ctx, [
      { name: '平均传输字节 (KB) · 左轴', color: 'mint', type: 'rect' },
      { name: '端到端耗时 (s) · 右轴', color: 'cyan', type: 'line' }
    ], padL, 20, w - padL - padR);
    var area = { x: padL, y: legendBottom + 18, w: w - padL - padR, h: h - legendBottom - 18 - padB };
    if (area.h < 30 || area.w < 40) return;

    var maxB = niceMax(Math.max.apply(null, stages.map(function (s) { return s.bytes; })) * 1.2);
    var maxT = niceMax(Math.max.apply(null, stages.map(function (s) { return s.latency; })) * 1.45);
    drawYAxis(ctx, area, { min: 0, max: maxB, ticks: 5, format: function (v) { return v.toFixed(1); } });
    drawYAxis(ctx, area, { min: 0, max: maxT, ticks: 5, side: 'right', grid: false, format: function (v) { return v.toFixed(1) + 's'; } });

    var n = stages.length;
    var band = area.w / n;
    var barW = Math.min(46, band * 0.42);
    var base = area.y + area.h;

    // 柱：传输字节
    stages.forEach(function (s, i) {
      var center = area.x + band * (i + 0.5);
      var bh = Math.max(0, (s.bytes / maxB) * area.h * prog);
      var x = center - barW / 2;
      if (bh > 0.5) {
        barFill(ctx, x, base - bh, barW, bh, 'mint', 0.95, 0.3);
        ctx.save();
        setFont(ctx, 11, 700, true);
        ctx.fillStyle = P.mint;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.globalAlpha = clamp(prog * 1.6 - 0.5, 0, 1);
        ctx.fillText(s.bytes.toFixed(1) + ' KB', center, base - bh - 6);
        ctx.restore();
      }
      addHit(c, { x: x - 4, y: base - Math.max(bh, 14), w: barW + 8, h: Math.max(bh, 14), title: s.name, lines: ['平均传输字节 ' + s.bytes.toFixed(1) + ' KB', s.sub || ''] });
    });

    // 折线：端到端耗时
    var pts = stages.map(function (s, i) {
      return { x: area.x + band * (i + 0.5), y: base - (s.latency / maxT) * area.h, v: s.latency };
    });
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.x - 6, area.y - 8, (area.w + 12) * prog + 0.01, area.h + 16);
    ctx.clip();
    ctx.strokeStyle = P.cyan;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
    ctx.stroke();
    ctx.restore();

    pts.forEach(function (p, i) {
      ctx.save();
      ctx.globalAlpha = clamp(prog * 1.4 - 0.3, 0, 1);
      ctx.fillStyle = '#0d141b';
      ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = P.cyan;
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.3, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      addHit(c, { x: p.x, y: p.y, r: 13, color: P.cyan, title: stages[i].name, lines: ['端到端耗时 ' + p.v.toFixed(1) + ' s'] });
    });

    // 耗时数值放在 x 轴第三行（青色），避免压在柱体/柱顶字节标签上
    drawXLabels(ctx, stages.map(function (s, i) {
      var lines = s.sub ? [s.name, s.sub, '耗时 ' + s.latency.toFixed(1) + 's'] : [s.name, '耗时 ' + s.latency.toFixed(1) + 's'];
      var colors = lines.length === 3 ? [null, null, P.cyan] : [null, P.cyan];
      return { x: area.x + band * (i + 0.5), lines: lines, colors: colors };
    }), base + 10);
  }

  /* --------------------------------------------------------------------------
   * 图表 5：语音端到端耗时拆解 + D-Text vs D-Voice（RQ6）
   * data: { groups:[{name, segments:[{name,value,color}], total, badge}], annotation:{text,group} }
   * ------------------------------------------------------------------------ */
  function renderVoiceLatency(ctx, w, h, prog) {
    var c = this;
    var d = c.data;
    var groups = d.groups || [];
    var padL = 46, padR = 18, padB = 46;

    // 图例：按段名去重
    var seen = {}, legendItems = [];
    groups.forEach(function (g) {
      g.segments.forEach(function (s) {
        if (!seen[s.name]) { seen[s.name] = 1; legendItems.push({ name: s.name, color: s.color, type: 'rect' }); }
      });
    });
    var legendBottom = drawLegend(ctx, legendItems, padL, 20, w - padL - padR);
    var area = { x: padL, y: legendBottom + 18, w: w - padL - padR, h: h - legendBottom - 18 - padB };
    if (area.h < 30 || area.w < 40) return;

    var maxTotal = 0;
    groups.forEach(function (g) { maxTotal = Math.max(maxTotal, g.total || 0); });
    var maxY = niceMax(maxTotal * 1.24 || 1);
    var step = maxY / 4;
    drawYAxis(ctx, area, {
      min: 0, max: maxY, ticks: 4,
      format: function (v) { return (step < 1 ? v.toFixed(1) : Math.round(v)) + 's'; }
    });

    var n = groups.length;
    var band = area.w / n;
    var barW = Math.min(76, band * 0.44);
    var base = area.y + area.h;

    groups.forEach(function (g, i) {
      var center = area.x + band * (i + 0.5);
      var x = center - barW / 2;
      var acc = 0;
      var segs = g.segments || [];
      segs.forEach(function (s, si) {
        var yBottom = base - (acc / maxY) * area.h * prog;
        acc += s.value;
        var yTop = base - (acc / maxY) * area.h * prog;
        var sh = yBottom - yTop;
        if (sh > 0.3) {
          ctx.save();
          ctx.fillStyle = colorOf(s.color);
          if (si === segs.length - 1) {
            barPath(ctx, x, yTop, barW, sh, 5);
            ctx.fill();
          } else {
            ctx.fillRect(x, yTop, barW, sh + 0.5);
          }
          // 段间细分隔线
          if (si > 0) {
            ctx.fillStyle = 'rgba(8,11,15,0.55)';
            ctx.fillRect(x, yTop, barW, 1);
          }
          ctx.restore();
          addHit(c, {
            x: x, y: yTop, w: barW, h: Math.max(sh, 6),
            title: s.name,
            lines: [g.name, '耗时 ' + s.value.toFixed(1) + ' s']
          });
        }
      });

      // 总耗时标签
      var totalH = (g.total / maxY) * area.h * prog;
      ctx.save();
      setFont(ctx, 12, 700, true);
      ctx.fillStyle = P.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.globalAlpha = clamp(prog * 1.6 - 0.5, 0, 1);
      ctx.fillText(g.total.toFixed(1) + 's', center, base - totalH - 7);
      ctx.restore();

      // 注记（如 "总耗时 −41%"）
      if (d.annotation && d.annotation.group === i && d.annotation.text) {
        ctx.save();
        setFont(ctx, 11, 700, true);
        var atw = ctx.measureText(d.annotation.text).width + 16;
        var ax = Math.min(center + barW / 2 + 10, area.x + area.w - atw);
        var ay = base - totalH + 4;
        roundRect(ctx, ax, ay, atw, 20, 10);
        ctx.fillStyle = 'rgba(61,220,151,0.16)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(61,220,151,0.5)';
        ctx.stroke();
        ctx.fillStyle = P.mint;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(d.annotation.text, ax + 8, ay + 10.5);
        ctx.restore();
      }
    });

    drawXLabels(ctx, groups.map(function (g, i) {
      return {
        x: area.x + band * (i + 0.5),
        lines: g.badge ? [g.name, g.badge] : [g.name],
        subColor: P.mint
      };
    }), base + 10);
  }

  var RENDERERS = {
    accuracyBudget: renderAccuracy,
    costTime: renderCostTime,
    intervention: renderIntervention,
    senderEdge: renderSenderEdge,
    voiceLatency: renderVoiceLatency
  };

  /* --------------------------------------------------------------------------
   * 示例数据（⚠️ 示例数据，非真实实验结果；接口位：由二号位 benchmark JSON 覆盖）
   * ------------------------------------------------------------------------ */
  var DEMO_DATA = {
    accuracyBudget: {
      budgets: [1, 2, 5, 10, 20, 50],
      highlightX: 10,
      series: [
        { name: 'A 传统整图压缩', color: 'gray', values: [12, 16, 22, 28, 34, 41] },
        { name: 'B Manual 人类手动', color: 'cyan', values: [18, 30, 48, 62, 72, 78] },
        { name: 'C Autonomous AI 自主', color: 'amber', values: [22, 36, 58, 76, 84, 88] },
        { name: 'D Copilot 人机协同', color: 'mint', values: [26, 42, 66, 84, 90, 93] }
      ]
    },
    costTime: {
      bytesUnit: 'KB',
      timeUnit: 's',
      groups: [
        { name: 'A 传统压缩', sub: '整图 10KB', bytes: 10.0, time: 4.2 },
        { name: 'B Manual', sub: '人类选图', bytes: 10.0, time: 11.6 },
        { name: 'C Autonomous', sub: 'AI 自主', bytes: 6.4, time: 7.8 },
        { name: 'D Copilot', sub: '人机协同', bytes: 5.1, time: 5.4 }
      ]
    },
    intervention: {
      xs: [0, 1, 2, 3, 4, 5, 6],
      series: [
        { name: '点击干预 · 节省字节 (KB)', color: 'cyan', values: [0, 1.6, 2.9, 3.7, 4.1, 4.3, 4.4] },
        { name: '语音干预 · 节省字节 (KB)', color: 'mint', values: [0, 2.3, 3.8, 4.6, 5.0, 5.2, 5.3], fill: true }
      ]
    },
    senderEdge: {
      stages: [
        { name: '普通发送端', sub: '仅按请求裁剪', bytes: 8.6, latency: 3.1 },
        { name: '边缘热区', sub: '+ OpenCV 候选框', bytes: 6.9, latency: 3.4 },
        { name: '智能发送端', sub: '+ 候选元数据计费', bytes: 5.8, latency: 3.8 }
      ]
    },
    voiceLatency: {
      groups: [
        {
          name: 'D-Text 文本协同', total: 6.8, badge: '免手完成率 0%',
          segments: [
            { name: '文本输入 / 点击', value: 2.8, color: 'gray' },
            { name: '视觉探索', value: 3.1, color: 'amber' },
            { name: '结果呈现', value: 0.9, color: 'cyan' }
          ]
        },
        {
          name: 'D-Voice 语音协同', total: 4.0, badge: '免手完成率 92%',
          segments: [
            { name: 'ASR 转写', value: 0.5, color: 'mint' },
            { name: '视觉探索', value: 3.1, color: 'amber' },
            { name: 'TTS 首包', value: 0.4, color: 'violet' }
          ]
        }
      ],
      annotation: { text: '总耗时 −41%', group: 1 }
    }
  };

  /* --------------------------------------------------------------------------
   * Chart 实例
   * ------------------------------------------------------------------------ */
  function Chart(host, type, data, opts) {
    this.host = typeof host === 'string' ? doc.querySelector(host) : host;
    if (!this.host) throw new Error('[LastPixelCharts] host not found');
    if (!RENDERERS[type]) throw new Error('[LastPixelCharts] unknown chart type: ' + type);
    this.type = type;
    this.data = data || DEMO_DATA[type];
    this.opts = opts || {};

    this.canvas = doc.createElement('canvas');
    this.canvas.setAttribute('role', 'img');
    this.host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this._hits = [];
    this._hover = null;
    this._progress = 0;
    this._animStart = now();
    this._animating = !isReducedMotion();
    this._rafId = 0;
    this._destroyed = false;

    this._tick = this._tick.bind(this);
    this._onMove = this._onMove.bind(this);
    this._onLeave = this._onLeave.bind(this);
    this.canvas.addEventListener('pointermove', this._onMove);
    this.canvas.addEventListener('pointerleave', this._onLeave);
    if (global.ResizeObserver) {
      var self = this;
      this._ro = new global.ResizeObserver(function () { self.draw(); });
      this._ro.observe(this.host);
    }
    if (this._animating) this._rafId = raf(this._tick);
    else { this._progress = 1; this.draw(); }
  }

  Chart.prototype._tick = function () {
    if (this._destroyed) return;
    this._rafId = 0;
    var p = clamp((now() - this._animStart) / (this.opts.duration || 850), 0, 1);
    this._progress = easeOutCubic(p);
    this._animating = p < 1;
    this.draw();
    if (this._animating) this._rafId = raf(this._tick);
  };

  Chart.prototype.update = function (data) {
    if (data) this.data = data;
    this._animStart = now();
    this._animating = !isReducedMotion();
    if (this._animating) {
      if (!this._rafId) this._rafId = raf(this._tick);
    } else {
      this._progress = 1;
      this.draw();
    }
    return this;
  };

  Chart.prototype.draw = function () {
    if (this._destroyed) return;
    var rect = this.host.getBoundingClientRect();
    var w = Math.round(rect.width), h = Math.round(rect.height);
    if (w < 40 || h < 40) return;
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    var ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this._hits = [];
    RENDERERS[this.type].call(this, ctx, w, h, this._progress);
    if (this._hover) {
      drawHoverMarker(ctx, this._hover);
      drawTooltip(ctx, w, h, this._hover);
    }
  };

  Chart.prototype._onMove = function (e) {
    var r = this.canvas.getBoundingClientRect();
    var mx = e.clientX - r.left, my = e.clientY - r.top;
    var best = null, bestD = Infinity;
    for (var i = 0; i < this._hits.length; i++) {
      var hit = this._hits[i];
      if (hit.r != null) {
        var d = Math.sqrt((mx - hit.x) * (mx - hit.x) + (my - hit.y) * (my - hit.y));
        if (d <= hit.r && d < bestD) { best = hit; bestD = d; }
      } else if (hit.w != null) {
        if (mx >= hit.x && mx <= hit.x + hit.w && my >= hit.y && my <= hit.y + hit.h) {
          best = hit;
          break;
        }
      }
    }
    var prevId = this._hover ? this._hover.id : null;
    var nextId = best ? best.id : null;
    if (nextId) this._hover = Object.assign({}, best, { _mx: mx, _my: my });
    else this._hover = null;
    this.canvas.style.cursor = nextId ? 'pointer' : '';
    if (nextId !== prevId || nextId) this.draw();
  };

  Chart.prototype._onLeave = function () {
    if (!this._hover) return;
    this._hover = null;
    this.canvas.style.cursor = '';
    this.draw();
  };

  Chart.prototype.destroy = function () {
    this._destroyed = true;
    if (this._rafId) { caf(this._rafId); this._rafId = 0; }
    if (this._ro) this._ro.disconnect();
    this.canvas.removeEventListener('pointermove', this._onMove);
    this.canvas.removeEventListener('pointerleave', this._onLeave);
    if (this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
  };

  /* --------------------------------------------------------------------------
   * 导出
   * ------------------------------------------------------------------------ */
  var Charts = {
    mount: function (host, type, data, opts) { return new Chart(host, type, data, opts); },
    DEMO_DATA: DEMO_DATA,
    TYPES: Object.keys(RENDERERS),
    palette: P,
    /**
     * 接口位：二号位 benchmark 统计 JSON → 五类图表数据结构 的映射占位。
     * 约定输入（待 docs/INTERFACES.md 锁定后填充）：
     *   { accuracy_by_budget: {...}, cost_time: {...}, intervention: {...}, sender_edge: {...}, voice_latency: {...} }
     * 当前原样透传：若字段结构一致可直接返回；不一致时在此处做一次字段重命名。
     */
    fromBenchmark: function (json) {
      if (!json || typeof json !== 'object') return {};
      return {
        accuracyBudget: json.accuracyBudget || json.accuracy_by_budget || DEMO_DATA.accuracyBudget,
        costTime: json.costTime || json.cost_time || DEMO_DATA.costTime,
        intervention: json.intervention || DEMO_DATA.intervention,
        senderEdge: json.senderEdge || json.sender_edge || DEMO_DATA.senderEdge,
        voiceLatency: json.voiceLatency || json.voice_latency || DEMO_DATA.voiceLatency
      };
    }
  };

  /* --------------------------------------------------------------------------
   * 仪表盘：把 5 张图按统一卡片排版一次性挂载（visual-preview 与 Benchmark 页共用）
   *   renderDashboard(host, data, opts) -> { charts: {type: Chart}, update(newData) }
   *   data 形如 fromBenchmark() 的返回值；缺省用 DEMO_DATA
   * ------------------------------------------------------------------------ */
  var CARD_META = [
    { type: 'accuracyBudget', fig: 'FIG 01', badge: 'RQ1–RQ3', title: '通信预算 – 任务准确率曲线',
      sub: 'Group A / B / C / D 在 1–50KB 档位下的任务准确率，虚线标注 10KB 演示档位。' },
    { type: 'costTime', fig: 'FIG 02', badge: 'EFFICIENCY', title: '平均通信消耗 vs 任务完成时间',
      sub: '左轴为平均通信消耗（KB），右轴为平均完成耗时（s），同一组对比两种代价。' },
    { type: 'intervention', fig: 'FIG 03', badge: 'COPILOT', title: '人类干预与通信字节节省',
      sub: '点击干预 vs 语音干预：干预次数越多节省越多，但边际收益递减；语音指代更省力。' },
    { type: 'senderEdge', fig: 'FIG 04', badge: 'PHASE 2', title: '发送端算力与传输效率',
      sub: '第二阶段非对称双端：发送端增加少量边缘计算后，平均传输字节下降、端到端耗时略升。' },
    { type: 'voiceLatency', fig: 'FIG 05', badge: 'RQ6 · VOICE', wide: true,
      title: '语音端到端耗时拆解：D-Text 文本协同 vs D-Voice 语音协同',
      sub: '堆叠段为「输入 → 视觉探索 → 输出」耗时构成，柱顶为任务总耗时，横轴下方为免手完成率（RQ6）。' }
  ];

  Charts.renderDashboard = function (host, data, opts) {
    var el = typeof host === 'string' ? doc.querySelector(host) : host;
    if (!el) return null;
    opts = opts || {};
    var mapped = data || DEMO_DATA;
    var prefix = opts.idPrefix || 'lpChart';
    if (el.classList && !el.classList.contains('lp-charts')) el.classList.add('lp-charts');
    el.innerHTML = '';
    var charts = {};
    CARD_META.forEach(function (m, i) {
      var dataObj = mapped[m.type] || DEMO_DATA[m.type];
      var card = doc.createElement('article');
      card.className = 'lp-chart-card' + (m.wide ? ' lp-chart-card--wide' : '');
      card.dataset.chart = m.type;
      card.innerHTML =
        '<div class="lp-chart-card__head"><div>' +
          '<h3 class="lp-chart-card__title"><span>' + m.fig + '</span>' + m.title + '</h3>' +
          '<p class="lp-chart-card__sub">' + m.sub + '</p>' +
        '</div><span class="lp-badge">' + m.badge + '</span></div>' +
        '<div class="lp-chart-card__plot" id="' + prefix + (i + 1) + '"></div>' +
        '<div class="lp-chart-card__foot"><span>' + (opts.foot || '悬停查看数值 · 数据来自 benchmark JSON') + '</span>' +
        '<span>LastPixelCharts.mount(host, \'' + m.type + '\')</span></div>';
      el.appendChild(card);
      try {
        charts[m.type] = new Chart(card.querySelector('.lp-chart-card__plot'), m.type, dataObj);
      } catch (err) {
        console.error('[LastPixel] chart mount failed:', m.type, err);
      }
    });
    return {
      charts: charts,
      update: function (newData) {
        var next = newData || {};
        Object.keys(charts).forEach(function (k) {
          if (next[k]) charts[k].update(next[k]);
        });
      },
      destroy: function () {
        Object.keys(charts).forEach(function (k) { charts[k].destroy(); });
        el.innerHTML = '';
      }
    };
  };

  global.LastPixelCharts = Charts;
  if (LP) LP.Charts = Charts;

  /* --------------------------------------------------------------------------
   * 兼容层：一号位 index.html 里 <div id="benchmark-charts-root"> 的旧占位接口
   *   window.BenchmarkCharts.renderAll(rootEl, benchmarkJson)
   *   传 null / {} 时用 DEMO_DATA 渲染（离线兜底）；传二号位统计 JSON 时经 fromBenchmark 映射。
   * ------------------------------------------------------------------------ */
  global.BenchmarkCharts = global.BenchmarkCharts || {
    renderAll: function (rootEl, benchmarkJson) {
      var host = typeof rootEl === 'string' ? doc.querySelector(rootEl) : rootEl;
      if (!host) { console.warn('[LastPixel] BenchmarkCharts.renderAll: 容器不存在'); return null; }
      var hasData = benchmarkJson && typeof benchmarkJson === 'object' && Object.keys(benchmarkJson).length > 0;
      return Charts.renderDashboard(host, Charts.fromBenchmark(hasData ? benchmarkJson : {}), {
        idPrefix: 'lpBenchChart',
        foot: hasData ? '数据来自 benchmark JSON · 悬停查看数值' : '示例数据（未接入 benchmark JSON）· 悬停查看数值'
      });
    }
  };

  /* --------------------------------------------------------------------------
   * 兼容层兜底：index.html 目前只引了 charts.js。
   *   若 voice-wave.js 已加载 → 直接复用它的静态门面；
   *   否则给旧占位接口 window.VoiceWave.setState(mode, level) 一个极简条形波实现。
   * ------------------------------------------------------------------------ */
  if (!global.VoiceWave && doc) {
    var LW_LABEL = { idle: '就绪', listening: '聆听中', thinking: '思考中', speaking: '播报中', waiting: '等待回复', interrupted: '已打断' };
    var LW_RGB = { idle: [163, 177, 192], listening: [61, 220, 151], thinking: [255, 176, 32], speaking: [255, 176, 32], waiting: [79, 195, 255], interrupted: [255, 93, 93] };
    var lw = { mode: 'idle', level: 0, raf: 0, t0: 0, canvas: null };
    var lwDraw = function () {
      lw.raf = raf(lwDraw);
      if (!lw.canvas) lw.canvas = doc.getElementById('voice-wave-canvas');
      if (!lw.canvas || !lw.canvas.getContext) return;
      var cvs = lw.canvas, ctx = cvs.getContext('2d');
      var w = cvs.width || 160, h = cvs.height || 32, n = 16;
      var col = LW_RGB[lw.mode] || LW_RGB.idle;
      var t = (now() - lw.t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgb(' + col.join(',') + ')';
      ctx.lineWidth = 2;
      for (var i = 0; i < n; i++) {
        var x01 = i / (n - 1);
        var env = 0.35 + 0.65 * Math.sin(Math.PI * x01);
        var amp = lw.mode === 'idle' ? 0.12
          : (0.22 + 0.78 * Math.max(lw.level, 0.35) * (0.5 + 0.5 * Math.sin(t * 6 + i * 1.9)));
        var half = Math.max(1.2, amp * env * (h / 2 - 2));
        var x = 6 + x01 * (w - 12);
        ctx.beginPath();
        ctx.moveTo(x, h / 2 - half);
        ctx.lineTo(x, h / 2 + half);
        ctx.stroke();
      }
    };
    global.VoiceWave = {
      setState: function (mode, level) {
        var m = String(mode || 'idle').toLowerCase();
        lw.mode = LW_RGB[m] ? m : 'idle';
        if (level != null && isFinite(Number(level))) lw.level = clamp(Number(level), 0, 1);
        var pill = doc.getElementById('voice-state-text');
        if (pill) pill.textContent = LW_LABEL[lw.mode] || lw.mode;
        if (!lw.raf) { lw.t0 = now(); lwDraw(); }
      },
      pulse: function () { global.VoiceWave.setState('interrupted', 1); }
    };
  }
})(typeof window !== 'undefined' ? window : this);
