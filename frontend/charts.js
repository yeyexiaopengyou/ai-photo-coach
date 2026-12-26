/**
 * 【五号位专属领地：frontend/charts.js】
 * 职责：底部录音/思考/播报三态声波纹动效 + Benchmark 页面 5 张核心实验评测曲线图渲染。
 *
 * 接口契约：
 * - window.VoiceWave.setState(mode, volumeLevel=0)
 *     mode: "idle" | "listening" | "thinking" | "speaking"（兼容一号位 voice-controller.js 的调用）
 * - window.BenchmarkCharts.renderAll(rootEl, benchmarkJson)
 *     benchmarkJson 缺省/字段不全时自动使用演示示例数据并显著标注“演示数据”，
 *     待二号位 benchmark/ 输出真实统计 JSON 后由其传入替换，绝不冒充真实实验结果。
 */

(function () {
  "use strict";

  /* ================= VoiceWave：三态声波视觉 ================= */

  var STATE_LABELS = {
    idle: "就绪",
    listening: "聆听中",
    thinking: "思考探索中",
    speaking: "语音播报中",
    paused: "已暂停",
  };

  var STATE_COLORS = {
    idle: "#64748b",
    listening: "#60a5fa",
    thinking: "#a78bfa",
    speaking: "#34d399",
    paused: "#f59e0b",
  };

  var waveCanvas = null;
  var waveCtx = null;
  var waveMode = "idle";
  var waveLevel = 0;
  var waveFrame = null;

  function prefersReducedMotion() {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function ensureWaveCanvas() {
    if (waveCanvas) return true;
    waveCanvas = document.getElementById("voice-wave-canvas");
    if (!waveCanvas) return false;
    waveCtx = waveCanvas.getContext("2d");
    return !!waveCtx;
  }

  function drawWave(now) {
    if (!ensureWaveCanvas()) return;
    var w = waveCanvas.width;
    var h = waveCanvas.height;
    var mid = h / 2;
    var bars = 24;
    var gap = w / bars;
    var color = STATE_COLORS[waveMode] || STATE_COLORS.idle;

    waveCtx.clearRect(0, 0, w, h);
    waveCtx.fillStyle = color;

    for (var i = 0; i < bars; i++) {
      var barH;
      if (waveMode === "listening" || waveMode === "speaking") {
        var amp = 2.5 + Math.max(waveLevel, 0.12) * 11;
        barH = amp * (0.45 + 0.55 * Math.abs(Math.sin(now / 130 + i * 1.35)));
      } else if (waveMode === "thinking") {
        barH = 3 + 5 * (0.5 + 0.5 * Math.sin(now / 170 - i * 0.55));
      } else if (waveMode === "paused") {
        barH = 4 + 1.5 * Math.sin(now / 600 + i);
      } else {
        barH = 2 + 1.4 * (0.5 + 0.5 * Math.sin(now / 900 + i * 0.7));
      }
      barH = Math.max(1.6, Math.min(h - 4, barH));
      var x = i * gap + gap * 0.22;
      var bw = Math.max(2, gap * 0.52);
      waveCtx.beginPath();
      if (typeof waveCtx.roundRect === "function") {
        waveCtx.roundRect(x, mid - barH, bw, barH * 2, Math.min(3, bw / 2));
      } else {
        waveCtx.rect(x, mid - barH, bw, barH * 2);
      }
      waveCtx.fill();
    }
  }

  function runWaveLoop() {
    if (waveFrame !== null) return;
    var tick = function (now) {
      drawWave(now || 0);
      if (prefersReducedMotion()) {
        waveFrame = null;
        return;
      }
      waveFrame = requestAnimationFrame(tick);
    };
    waveFrame = requestAnimationFrame(tick);
  }

  function setVoiceState(mode, volumeLevel) {
    var key = String(mode || "idle").toLowerCase();
    waveMode = STATE_LABELS[key] ? key : "idle";
    var lvl = Number(volumeLevel);
    waveLevel = Number.isFinite(lvl) ? Math.max(0, Math.min(1, lvl)) : 0;

    var pill = document.getElementById("voice-state-text");
    if (pill) {
      pill.textContent = STATE_LABELS[key] || String(mode);
      if (STATE_LABELS[key]) {
        pill.dataset.state = key;
      } else if (pill.dataset) {
        delete pill.dataset.state;
      }
    }
    if (ensureWaveCanvas()) {
      if (prefersReducedMotion()) {
        drawWave(performance.now());
      } else {
        runWaveLoop();
      }
    }
  }

  /* ================= BenchmarkCharts：5 张实验图 ================= */

  var SERIES_COLORS = {
    A: "#94a3b8",
    B: "#f59e0b",
    C: "#3b82f6",
    D: "#a78bfa",
    "D-Text": "#f59e0b",
    "D-Voice": "#34d399",
  };

  // 演示示例数据：仅用于页面视觉验收，数值取自立项文档的预期示例量级，真实数据由二号位回填
  var DEMO_DATA = {
    demo: true,
    accuracy_vs_budget: {
      xLabel: "通信预算 (KB)",
      yLabel: "任务准确率 (%)",
      x: [1, 5, 10, 20, 50],
      series: {
        A: [22, 38, 44, 52, 61],
        B: [35, 52, 63, 72, 80],
        C: [40, 60, 74, 82, 88],
        D: [44, 66, 81, 88, 92],
      },
    },
    method_compare: {
      labels: ["A 传统压缩", "B 人类手动", "C AI 自主", "D 人机协同"],
      bytes: [10190, 6840, 6656, 5120],
      colors: ["#94a3b8", "#f59e0b", "#3b82f6", "#a78bfa"],
    },
    intervention_vs_saved: {
      xLabel: "人类干预次数（点击/语音）",
      yLabel: "节省字节 (B)",
      x: [0, 1, 2, 3, 4, 5],
      saved: [0, 420, 980, 1410, 1620, 1750],
    },
    sender_compute: {
      xLabel: "发送端边缘算力档位",
      yLabel: "平均字节节省 (%)",
      x: ["无", "轻量检测", "边缘热区", "智能发送端"],
      savedPct: [0, 9, 16, 21],
    },
    voice_latency: {
      categories: ["D-Text 文本交互", "D-Voice 语音交互"],
      stacks: [
        { name: "ASR 转写", color: "#60a5fa", values: [0, 310] },
        { name: "视觉探索", color: "#a78bfa", values: [2450, 2480] },
        { name: "TTS 首包 (TTFA)", color: "#34d399", values: [0, 420] },
      ],
      unit: "ms",
    },
  };

  function esc(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmt(n) {
    var v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString("en-US") : "0";
  }

  var CHART_W = 340;
  var CHART_H = 212;
  var PAD = { l: 38, r: 12, t: 12, b: 30 };

  function axesSkeleton(yTicks, yLabel, xLabel) {
    var plotW = CHART_W - PAD.l - PAD.r;
    var plotH = CHART_H - PAD.t - PAD.b;
    var parts = [];
    parts.push('<svg viewBox="0 0 ' + CHART_W + " " + CHART_H + '" role="img" aria-label="' + esc(yLabel) + '">');
    yTicks.forEach(function (t) {
      var y = PAD.t + plotH - (t.value / t.max) * plotH;
      parts.push(
        '<line x1="' + PAD.l + '" y1="' + y + '" x2="' + (PAD.l + plotW) + '" y2="' + y +
          '" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>'
      );
      parts.push(
        '<text x="' + (PAD.l - 6) + '" y="' + (y + 3) + '" text-anchor="end" font-size="9" fill="#94a3b8">' +
          esc(t.label) + "</text>"
      );
    });
    parts.push(
      '<line x1="' + PAD.l + '" y1="' + PAD.t + '" x2="' + PAD.l + '" y2="' + (PAD.t + plotH) +
        '" stroke="rgba(148,163,184,0.45)" stroke-width="1"/>'
    );
    parts.push(
      '<line x1="' + PAD.l + '" y1="' + (PAD.t + plotH) + '" x2="' + (PAD.l + plotW) + '" y2="' + (PAD.t + plotH) +
        '" stroke="rgba(148,163,184,0.45)" stroke-width="1"/>'
    );
    parts.push(
      '<text x="10" y="' + (PAD.t + plotH / 2) +
        '" text-anchor="middle" font-size="9" fill="#94a3b8" transform="rotate(-90 10 ' +
        (PAD.t + plotH / 2) + ')">' + esc(yLabel) + "</text>"
    );
    parts.push(
      '<text x="' + (PAD.l + plotW / 2) + '" y="' + (CHART_H - 4) +
        '" text-anchor="middle" font-size="9" fill="#94a3b8">' + esc(xLabel) + "</text>"
    );
    return { parts: parts, plotW: plotW, plotH: plotH };
  }

  function buildLineChart(opts) {
    var yMax = opts.yMax;
    var yTicks = [];
    for (var t = 0; t <= 4; t++) {
      var val = (yMax / 4) * t;
      yTicks.push({ value: val, max: yMax, label: String(Math.round(val)) });
    }
    var skel = axesSkeleton(yTicks, opts.yLabel, opts.xLabel);
    var parts = skel.parts;
    var plotW = skel.plotW;
    var plotH = skel.plotH;

    function X(i) {
      if (opts.x.length === 1) return PAD.l + plotW / 2;
      return PAD.l + (i / (opts.x.length - 1)) * plotW;
    }
    function Y(v) {
      return PAD.t + plotH - (Number(v) / yMax) * plotH;
    }

    // x 轴刻度
    opts.x.forEach(function (xv, i) {
      parts.push(
        '<text x="' + X(i) + '" y="' + (PAD.t + plotH + 14) +
          '" text-anchor="middle" font-size="9" fill="#94a3b8">' + esc(xv) + "</text>"
      );
    });

    opts.series.forEach(function (s) {
      var pts = s.points
        .map(function (v, i) {
          return X(i).toFixed(1) + "," + Y(v).toFixed(1);
        })
        .join(" ");
      parts.push(
        '<polyline points="' + pts + '" fill="none" stroke="' + s.color + '" stroke-width="2.2" stroke-linejoin="round"/>'
      );
      s.points.forEach(function (v, i) {
        parts.push(
          '<circle cx="' + X(i) + '" cy="' + Y(v) + '" r="3" fill="' + s.color + '" stroke="#0b1020" stroke-width="1.2"/>'
        );
      });
    });

    parts.push("</svg>");
    return parts.join("");
  }

  function buildBarChart(opts) {
    var values = opts.values;
    var yMax = opts.yMax || Math.max.apply(null, values.concat([1])) * 1.15;
    var yTicks = [];
    for (var t = 0; t <= 4; t++) {
      var val = (yMax / 4) * t;
      yTicks.push({ value: val, max: yMax, label: String(Math.round(val)) });
    }
    var skel = axesSkeleton(yTicks, opts.yLabel, opts.xLabel || "");
    var parts = skel.parts;
    var plotW = skel.plotW;
    var plotH = skel.plotH;
    var n = values.length;
    var slot = plotW / n;
    var barW = Math.min(46, slot * 0.55);

    values.forEach(function (v, i) {
      var h = (Number(v) / yMax) * plotH;
      var x = PAD.l + slot * i + (slot - barW) / 2;
      var y = PAD.t + plotH - h;
      var color = (opts.colors && opts.colors[i]) || "#3b82f6";
      parts.push(
        '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW + '" height="' +
          h.toFixed(1) + '" rx="3" fill="' + color + '"/>'
      );
      parts.push(
        '<text x="' + (x + barW / 2) + '" y="' + (y - 5) +
          '" text-anchor="middle" font-size="9" font-weight="700" fill="#e2e8f0">' + esc(opts.formatValue(v)) + "</text>"
      );
      parts.push(
        '<text x="' + (x + barW / 2) + '" y="' + (PAD.t + plotH + 14) +
          '" text-anchor="middle" font-size="9" fill="#94a3b8">' + esc(opts.labels[i]) + "</text>"
      );
    });

    parts.push("</svg>");
    return parts.join("");
  }

  function buildStackedBarChart(opts) {
    var cats = opts.categories;
    var totals = cats.map(function (_, ci) {
      return opts.stacks.reduce(function (sum, s) {
        return sum + (Number(s.values[ci]) || 0);
      }, 0);
    });
    var yMax = Math.max.apply(null, totals.concat([1])) * 1.18;
    var yTicks = [];
    for (var t = 0; t <= 4; t++) {
      var val = (yMax / 4) * t;
      yTicks.push({ value: val, max: yMax, label: String(Math.round(val)) });
    }
    var skel = axesSkeleton(yTicks, opts.yLabel, "");
    var parts = skel.parts;
    var plotW = skel.plotW;
    var plotH = skel.plotH;
    var slot = plotW / cats.length;
    var barW = Math.min(64, slot * 0.48);

    cats.forEach(function (cat, ci) {
      var x = PAD.l + slot * ci + (slot - barW) / 2;
      var cursor = PAD.t + plotH;
      opts.stacks.forEach(function (s) {
        var v = Number(s.values[ci]) || 0;
        if (!v) return;
        var h = (v / yMax) * plotH;
        cursor -= h;
        parts.push(
          '<rect x="' + x.toFixed(1) + '" y="' + cursor.toFixed(1) + '" width="' + barW +
            '" height="' + h.toFixed(1) + '" fill="' + s.color + '"/>'
        );
      });
      parts.push(
        '<text x="' + (x + barW / 2) + '" y="' + (cursor - 6) +
          '" text-anchor="middle" font-size="10" font-weight="700" fill="#e2e8f0">' + fmt(totals[ci]) + " ms</text>"
      );
      parts.push(
        '<text x="' + (x + barW / 2) + '" y="' + (PAD.t + plotH + 14) +
          '" text-anchor="middle" font-size="9" fill="#94a3b8">' + esc(cat) + "</text>"
      );
    });

    parts.push("</svg>");
    return parts.join("");
  }

  function legendHtml(items) {
    var spans = items
      .map(function (it) {
        return (
          '<span class="legend-item"><span class="swatch" style="background:' +
          it.color + '"></span>' + esc(it.name) + "</span>"
        );
      })
      .join("");
    return '<div class="chart-legend">' + spans + "</div>";
  }

  function chartCard(title, subtitle, svg, legendItems, caption, isDemo) {
    var el = document.createElement("article");
    el.className = "chart-card";
    el.innerHTML =
      '<h3 class="chart-title">' + esc(title) + "</h3>" +
      (subtitle ? '<p class="chart-subtitle">' + esc(subtitle) + "</p>" : "") +
      svg +
      (legendItems && legendItems.length ? legendHtml(legendItems) : "") +
      '<p class="chart-caption">' +
      (isDemo ? '<span class="demo-tag">[演示数据]</span> ' : "") +
      esc(caption) +
      "</p>";
    return el;
  }

  function seriesFromMap(map, labelNames) {
    return Object.keys(map || {}).map(function (key) {
      return {
        name: labelNames && labelNames[key] ? labelNames[key] : key,
        color: SERIES_COLORS[key] || "#3b82f6",
        points: map[key],
      };
    });
  }

  function renderAll(rootEl, benchmarkJson) {
    if (!rootEl) return;
    var data = benchmarkJson && typeof benchmarkJson === "object" && Object.keys(benchmarkJson).length ? benchmarkJson : DEMO_DATA;
    var isDemo = !!data.demo || benchmarkJson == null;

    rootEl.innerHTML = "";

    // 图1：预算 — 准确率曲线（RQ1–RQ3 主图）
    var acc = data.accuracy_vs_budget || DEMO_DATA.accuracy_vs_budget;
    var accSeries = seriesFromMap(acc.series);
    rootEl.appendChild(
      chartCard(
        "图1 · 通信预算与任务准确率",
        "RQ1–RQ3：A 传统压缩 / B 人类手动 / C AI 自主 / D 人机协同",
        buildLineChart({
          x: acc.x,
          xLabel: acc.xLabel || "通信预算 (KB)",
          yLabel: acc.yLabel || "任务准确率 (%)",
          yMax: 100,
          series: accSeries,
        }),
        accSeries.map(function (s) {
          return { name: s.name, color: s.color };
        }),
        "在 10KB 附近比较四组准确率差异（对应立项 RQ1 与 RQ3）。",
        isDemo
      )
    );

    // 图2：平均字节消耗
    var mc = data.method_compare || DEMO_DATA.method_compare;
    rootEl.appendChild(
      chartCard(
        "图2 · 平均视觉字节消耗",
        "越低越节省（10KB = 10,240B 硬红线）",
        buildBarChart({
          labels: mc.labels,
          values: mc.bytes,
          colors: mc.colors,
          yLabel: "平均字节 (B)",
          yMax: 10240,
          formatValue: function (v) {
            return fmt(v) + " B";
          },
        }),
        mc.labels.map(function (label, i) {
          return { name: label, color: (mc.colors && mc.colors[i]) || "#3b82f6" };
        }),
        "传统整图压缩一次性耗尽预算；主动局部探索把字节留给关键区域。",
        isDemo
      )
    );

    // 图3：人类干预 vs 节省字节
    var iv = data.intervention_vs_saved || DEMO_DATA.intervention_vs_saved;
    rootEl.appendChild(
      chartCard(
        "图3 · 人类干预与字节节省",
        "Copilot 中每次点击/语音纠偏的边际收益（RQ3）",
        buildLineChart({
          x: iv.x,
          xLabel: iv.xLabel || "人类干预次数",
          yLabel: iv.yLabel || "节省字节 (B)",
          yMax: 2000,
          series: [{ name: "节省字节", color: "#34d399", points: iv.saved }],
        }),
        [{ name: "累计节省字节", color: "#34d399" }],
        "干预并非越多越好，寻找边际收益拐点以平衡交互成本与流量节省。",
        isDemo
      )
    );

    // 图4：发送端算力 vs 效率
    var sc = data.sender_compute || DEMO_DATA.sender_compute;
    rootEl.appendChild(
      chartCard(
        "图4 · 发送端算力与传输效率",
        "第二阶段非对称双端智能（RQ4）",
        buildLineChart({
          x: sc.x,
          xLabel: sc.xLabel || "发送端边缘算力档位",
          yLabel: sc.yLabel || "平均字节节省 (%)",
          yMax: 25,
          series: [{ name: "字节节省", color: "#60a5fa", points: sc.savedPct }],
        }),
        [{ name: "平均字节节省", color: "#60a5fa" }],
        "轻量边缘检测用少量本地算力换取候选区预筛，降低回传字节。",
        isDemo
      )
    );

    // 图5：语音端到端延迟拆解 + Text vs Voice（RQ6）
    var vl = data.voice_latency || DEMO_DATA.voice_latency;
    rootEl.appendChild(
      chartCard(
        "图5 · 语音端到端延迟拆解",
        "RQ6：D-Text vs D-Voice（ASR / 视觉探索 / TTS 首包）",
        buildStackedBarChart({
          categories: vl.categories,
          stacks: vl.stacks,
          yLabel: "耗时 (ms)",
        }),
        vl.stacks.map(function (s) {
          return { name: s.name, color: s.color };
        }),
        "TTFA（答案生成至首段语音播报）与总耗时对比，语音组额外付出 ASR/TTS 延迟，换取免手操作。",
        isDemo
      )
    );

    console.log("[LastPixel Pos5] BenchmarkCharts.renderAll", isDemo ? "(demo data)" : "(provided data)");
  }

  /* ================= BackgroundDots：首屏指针响应点阵背景 =================
   * 平时是一层很淡的点阵；鼠标滑过时附近的点被推开并变蓝，鼠标离开后
   * 靠弹簧恢复力弹回原位（带轻微过冲回弹）；整层点阵另外带一点视差，
   * 会随着鼠标位置缓慢漂移。canvas 本身 pointer-events:none、不拦截操作，
   * 挂在页面背景层（样式见 styles.css 的 .bg-dot-canvas）。 */

  var BG_SPACING = 28;
  var BG_RADIUS = 96;
  var BG_STIFFNESS = 0.055;
  var BG_DAMPING = 0.8;

  var bgCanvas = null;
  var bgCtx = null;
  var bgDots = [];
  var bgW = 0;
  var bgH = 0;
  var bgPointer = { x: -9999, y: -9999, active: false };
  var bgParallax = { x: 0, y: 0, tx: 0, ty: 0 };
  var bgFrame = null;
  var bgReducedMotion = false;

  function bgBuildDots() {
    bgDots = [];
    var margin = 36;
    for (var y = -margin; y <= bgH + margin; y += BG_SPACING) {
      for (var x = -margin; x <= bgW + margin; x += BG_SPACING) {
        bgDots.push({ bx: x, by: y, ox: 0, oy: 0, vx: 0, vy: 0 });
      }
    }
  }

  function bgResize() {
    if (!bgCanvas) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    bgW = window.innerWidth;
    bgH = window.innerHeight;
    bgCanvas.width = Math.round(bgW * dpr);
    bgCanvas.height = Math.round(bgH * dpr);
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bgBuildDots();
    if (bgReducedMotion) bgDrawFrame(performance.now(), true);
  }

  function bgDrawFrame(now, staticOnly) {
    if (!bgCtx) return;
    bgCtx.clearRect(0, 0, bgW, bgH);

    if (!staticOnly) {
      bgParallax.x += (bgParallax.tx - bgParallax.x) * 0.06;
      bgParallax.y += (bgParallax.ty - bgParallax.y) * 0.06;
    }

    for (var i = 0; i < bgDots.length; i++) {
      var d = bgDots[i];
      var heat = 0;

      if (!staticOnly) {
        var px = d.bx + d.ox + bgParallax.x;
        var py = d.by + d.oy + bgParallax.y;
        var dx = px - bgPointer.x;
        var dy = py - bgPointer.y;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (bgPointer.active && dist < BG_RADIUS && dist > 0.01) {
          heat = 1 - dist / BG_RADIUS;
          var push = heat * heat * 2.1 + heat * 0.35;
          d.vx += (dx / dist) * push;
          d.vy += (dy / dist) * push;
        }
        // 弹簧恢复力 + 阻尼：松手后点会弹回原位并轻微过冲
        d.vx += -d.ox * BG_STIFFNESS;
        d.vy += -d.oy * BG_STIFFNESS;
        d.vx *= BG_DAMPING;
        d.vy *= BG_DAMPING;
        d.ox += d.vx;
        d.oy += d.vy;
      }

      var disp = Math.sqrt(d.ox * d.ox + d.oy * d.oy);
      var t = Math.max(0, Math.min(1, heat * 0.9 + disp / 40));
      var r = Math.round(148 + (125 - 148) * t);
      var g = Math.round(163 + (165 - 163) * t);
      var b = Math.round(184 + (235 - 184) * t);
      var a = 0.16 + t * 0.42;
      bgCtx.fillStyle = "rgba(" + r + "," + g + "," + b + "," + a.toFixed(3) + ")";
      bgCtx.beginPath();
      bgCtx.arc(d.bx + d.ox + bgParallax.x, d.by + d.oy + bgParallax.y, 1.15 + t * 1.0, 0, Math.PI * 2);
      bgCtx.fill();
    }
  }

  function bgTick(now) {
    bgDrawFrame(now || 0, false);
    bgFrame = requestAnimationFrame(bgTick);
  }

  function initBackgroundDots() {
    if (bgCanvas) return;
    bgCanvas = document.createElement("canvas");
    bgCanvas.className = "bg-dot-canvas";
    bgCanvas.setAttribute("aria-hidden", "true");
    document.body.insertBefore(bgCanvas, document.body.firstChild);
    bgCtx = bgCanvas.getContext("2d");
    if (!bgCtx) return;

    bgReducedMotion = prefersReducedMotion();
    bgResize();

    window.addEventListener("resize", bgResize, { passive: true });
    window.addEventListener(
      "pointermove",
      function (e) {
        bgPointer.x = e.clientX;
        bgPointer.y = e.clientY;
        bgPointer.active = true;
        bgParallax.tx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 16;
        bgParallax.ty = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 10;
      },
      { passive: true }
    );
    function deactivate() {
      bgPointer.active = false;
      bgParallax.tx = 0;
      bgParallax.ty = 0;
    }
    document.documentElement.addEventListener("pointerleave", deactivate);
    window.addEventListener("blur", deactivate);
    window.addEventListener("pointerout", function (e) {
      if (!e.relatedTarget) deactivate();
    });

    if (!bgReducedMotion) {
      bgFrame = requestAnimationFrame(bgTick);
    }
    console.log("[LastPixel Pos5] BackgroundDots ready");
  }

  /* ================= 初始化 ================= */

  function init() {
    initBackgroundDots();
    if (ensureWaveCanvas()) {
      setVoiceState("idle", 0);
    }
    var root = document.getElementById("benchmark-charts-root");
    if (root && !root.childElementCount) {
      renderAll(root, null);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.VoiceWave = {
    setState: setVoiceState,
    getState: function () {
      return waveMode;
    },
  };

  window.BenchmarkCharts = {
    renderAll: renderAll,
    DEMO_DATA: DEMO_DATA,
  };

  window.BackgroundDots = {
    init: initBackgroundDots,
    _drawFrame: bgDrawFrame,
  };
})();
