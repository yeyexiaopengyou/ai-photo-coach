/**
 * 【五号位专属领地：frontend/pixel-canvas.js】
 * 职责：左侧传统 10KB 糊图 vs 右侧渐进局部锐化拼图画布（雷达扫描框动效、Copilot 推荐虚线框、鼠标手动框选回调）。
 *
 * 数据契约（docs/INTERFACES.md）：
 * - initSession(SessionInit)      消费 thumbnail / traditional_baseline_10kb（可为空，走演示场景兜底）
 * - applyRegionPacket(RegionPacket) 消费 bbox_norm / crop.data_base64 / used_bytes / remaining_bytes / cache_hit
 * - showCopilotProposal(bboxNorm, estimatedBytes)
 * - renderFinalReveal(FinalReveal)   终局三图：Ground Truth / Acquired View / Visual Evidence
 * 演示兜底：尚无后端图片时，依次使用 assets/demo-meters/ 的电表模拟图像（AI 生成，
 *          清单见该目录 catalog.json）、再回退到程序化绘制的示意场景模拟糊图→局部锐化全过程，
 *          仅供前端联调与视觉验收，不读取 sender/ 原图，也不代表真实评测结果。
 */

(function () {
  var W = 640;
  var H = 360;

  var leftCanvas = null;
  var rightCanvas = null;
  var leftCtx = null;
  var rightCtx = null;
  var sceneCanvas = null; // 程序化演示场景（照片素材加载失败时的兜底高清源）
  var sceneImage = null; // assets/demo-meters/ 电表模拟图像（加载成功后优先于程序场景）
  var scenePhotoCanvas = null; // 上图按 cover 预渲染的 640x360 源画布，图块绘制走整图路径
  var demoIndex = 1; // 当前演示图在 DEMO_METERS 中的下标

  // 五号位演示素材清单（详见 assets/demo-meters/catalog.json 与 test-cases.json；均为 AI 生成模拟图像）
  // 每项同时是一条五号位视觉验收测试用例：question / expectedAnswer / category / evidenceBboxNorm。
  // evidenceBboxNorm 为 640x360 显示坐标下的人工近似标注（方图 cover 裁切后），仅供前端视觉回归，
  // 不是算法评测真值；reading 类才有可核验读数，其余为定位类或诚实拒答类。
  var DEMO_METERS = [
    {
      file: "assets/demo-meters/meter-01-mechanical-counter.jpg", title: "机械字轮电能表", reading: "24367",
      question: "机械字轮电能表的读数是多少？", expectedAnswer: "24367", category: "reading",
      evidenceBboxNorm: [0.36, 0.29, 0.68, 0.50],
    },
    {
      file: "assets/demo-meters/meter-02-digital-kwh.jpg", title: "数字电能表", reading: "0528 kWh",
      question: "这块电表的用电量是多少？", expectedAnswer: "0528 kWh", category: "reading",
      evidenceBboxNorm: [0.19, 0.28, 0.57, 0.68],
    },
    {
      file: "assets/demo-meters/meter-03-gray-multifunction.jpg", title: "灰色多功能电能表", reading: "",
      question: "显示屏上方的电容号是多少？", expectedAnswer: "无法可靠确认（AI 生成伪文字，应诚实拒答）", category: "abstain",
      evidenceBboxNorm: [0.29, 0.06, 0.66, 0.46],
    },
    {
      file: "assets/demo-meters/meter-04-vintage-round.jpg", title: "复古圆形电表", reading: "",
      question: "圆形电表的表盘在哪里？", expectedAnswer: "画面中部偏左的圆形表盘区域", category: "localization",
      evidenceBboxNorm: [0.32, 0.13, 0.75, 0.92],
    },
    {
      file: "assets/demo-meters/meter-05-smart-lcd-cabinet.jpg", title: "智能电量监测屏", reading: "",
      question: "柜内智能监测屏在哪里？", expectedAnswer: "画面中部白色柜机上的显示屏区域", category: "localization",
      evidenceBboxNorm: [0.30, 0.23, 0.62, 0.68],
    },
    {
      file: "assets/demo-meters/meter-06-outdoor-meter-box.jpg", title: "户外三表电表箱", reading: "",
      question: "电表箱中间那只电表在哪里？", expectedAnswer: "电表箱内三只表中的中间一只", category: "localization",
      evidenceBboxNorm: [0.44, 0.18, 0.58, 0.61],
    },
    {
      file: "assets/demo-meters/meter-07-ic-card-meter.jpg", title: "IC 卡智能电表", reading: "218 元 / 19.28",
      question: "IC 卡电表的剩余金额是多少元？", expectedAnswer: "剩余金额 218 元（电量 19.28 同屏）", category: "reading",
      evidenceBboxNorm: [0.33, 0.07, 0.68, 0.40],
    },
    {
      file: "assets/demo-meters/meter-08-red-led-panel.jpg", title: "红色 LED 面板表", reading: "",
      question: "面板表显示的电流是多少？", expectedAnswer: "无法可靠确认（88.88 为测试图案，非真实读数）", category: "abstain",
      evidenceBboxNorm: [0.26, 0.13, 0.66, 0.64],
    },
    {
      file: "assets/demo-meters/meter-09-din-rail-meter.jpg", title: "DIN 导轨电表", reading: "",
      question: "导轨电表的显示屏在哪里？", expectedAnswer: "画面中部导轨表黑框中的显示屏区域", category: "localization",
      evidenceBboxNorm: [0.31, 0.43, 0.55, 0.66],
    },
    {
      file: "assets/demo-meters/meter-10-white-din-meter.jpg", title: "白色导轨电能表", reading: "",
      question: "白色电能表显示的温度是多少？", expectedAnswer: "无法可靠确认（“℃”单位为 AI 生成错误，应诚实拒答）", category: "abstain",
      evidenceBboxNorm: [0.21, 0.27, 0.49, 0.66],
    },
  ];
  var DEFAULT_DEMO_INDEX = 1; // meter-02-digital-kwh：显示屏大、读数清晰

  var thumbnailImage = null;
  var baselineImage = null;
  var tiles = []; // { bbox:[x1,y1,x2,y2], image:HTMLImageElement|null }
  var proposal = null; // { bbox, bytes }
  var evidence = null; // bbox_norm
  var selection = null; // 拖拽中的手动框选 bbox_norm
  var scan = null; // { bbox, startedAt, duration }
  var selectCallback = null;
  var animFrame = null;
  var bound = false;
  var demoPlaying = false;

  /* ---------------- 工具 ---------------- */

  function clamp01(v) {
    return Math.max(0, Math.min(1, Number(v) || 0));
  }

  function normalizeBBox(bbox) {
    if (!Array.isArray(bbox) || bbox.length !== 4) return null;
    var x1 = clamp01(bbox[0]);
    var y1 = clamp01(bbox[1]);
    var x2 = clamp01(bbox[2]);
    var y2 = clamp01(bbox[3]);
    if (x2 - x1 < 0.005 || y2 - y1 < 0.005) return null;
    return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  }

  function px(bbox) {
    return [bbox[0] * W, bbox[1] * H, bbox[2] * W, bbox[3] * H];
  }

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatBytes(n) {
    var v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString("en-US") : "0";
  }

  function seededRandom(seed) {
    var t = seed >>> 0;
    return function () {
      t += 0x6d2b79f5;
      var r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  function loadImageFromBase64(dataBase64, format) {
    return new Promise(function (resolve) {
      if (!dataBase64) {
        resolve(null);
        return;
      }
      var img = new Image();
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        resolve(null);
      };
      var mime = format === "png" ? "png" : format === "webp" ? "webp" : "jpeg";
      img.src = "data:image/" + mime + ";base64," + dataBase64;
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, w, h);
    }
  }

  function setBadge(text) {
    var badge = document.getElementById("round-badge");
    if (badge && text) badge.textContent = text;
  }

  function syncBudgetFooter(packet) {
    if (!packet) return;
    var used = Number(packet.used_bytes);
    var remaining = Number(packet.remaining_bytes);
    if (window.LastPixelApp && window.LastPixelApp.state && typeof window.LastPixelApp.updateBudgetUI === "function") {
      if (Number.isFinite(used)) window.LastPixelApp.state.usedBytes = used;
      if (Number.isFinite(remaining)) window.LastPixelApp.state.remainingBytes = remaining;
      window.LastPixelApp.updateBudgetUI();
      return;
    }
    var usedEl = document.getElementById("used-bytes");
    var remEl = document.getElementById("remaining-bytes");
    if (usedEl && Number.isFinite(used)) usedEl.textContent = formatBytes(used);
    if (remEl && Number.isFinite(remaining)) remEl.textContent = formatBytes(remaining);
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  /* ---------------- 程序化演示场景 ---------------- */

  function meterBox(ctx, x, y, w, h, title, value, unit, accent) {
    ctx.save();
    roundRect(ctx, x, y, w, h, 8);
    ctx.fillStyle = "#1b2745";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.55)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(title, x + 10, y + 16);

    roundRect(ctx, x + 10, y + 24, w - 20, Math.max(28, h - 52), 5);
    ctx.fillStyle = "#06130d";
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.stroke();

    ctx.fillStyle = "#7dffb0";
    ctx.font = "700 " + (w > 140 ? 26 : 19) + "px ui-monospace, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText(value, x + w / 2 - 14, y + 24 + Math.max(28, h - 52) / 2 + 7);
    ctx.font = "700 12px ui-monospace, Consolas, monospace";
    ctx.fillStyle = accent;
    ctx.fillText(unit, x + w - 24, y + 24 + Math.max(28, h - 52) / 2 + 6);
    ctx.restore();
  }

  function getSceneCanvas() {
    if (sceneCanvas) return sceneCanvas;
    var c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    var ctx = c.getContext("2d");

    var bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#18233f");
    bg.addColorStop(0.62, "#111a30");
    bg.addColorStop(1, "#0c1426");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 墙面网格
    ctx.strokeStyle = "rgba(148,163,184,0.10)";
    ctx.lineWidth = 1;
    for (var gx = 0; gx <= W; gx += 32) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, 252);
      ctx.stroke();
    }
    for (var gy = 0; gy <= 252; gy += 32) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(W, gy);
      ctx.stroke();
    }

    // 工作台面
    ctx.fillStyle = "#0a1120";
    ctx.fillRect(0, 252, W, H - 252);
    ctx.fillStyle = "rgba(59,130,246,0.5)";
    ctx.fillRect(0, 252, W, 2);

    // 确定性纹理噪点（种子固定，画面稳定可复现）
    var rnd = seededRandom(20261226);
    ctx.fillStyle = "rgba(226,232,240,0.05)";
    for (var i = 0; i < 520; i++) {
      ctx.fillRect(rnd() * W, rnd() * 252, 2, 2);
    }

    // 左：示波器
    roundRect(ctx, 24, 64, 192, 164, 10);
    ctx.fillStyle = "#1b2745";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.55)";
    ctx.stroke();
    roundRect(ctx, 38, 80, 164, 104, 6);
    ctx.fillStyle = "#04140c";
    ctx.fill();
    ctx.strokeStyle = "#10b981";
    ctx.stroke();
    ctx.beginPath();
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 2.5;
    for (var sx = 0; sx <= 150; sx += 5) {
      var syv = 132 + Math.sin(sx / 13) * 26 + Math.sin(sx / 4.2) * 5;
      if (sx === 0) ctx.moveTo(46 + sx, syv);
      else ctx.lineTo(46 + sx, syv);
    }
    ctx.stroke();
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("示波器 · 波形监测", 38, 206);
    ctx.fillStyle = "#475569";
    for (var k = 0; k < 4; k++) {
      ctx.beginPath();
      ctx.arc(56 + k * 26, 216, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 中上：两台小仪表
    meterBox(ctx, 232, 36, 98, 92, "电压表 ①", "9.87", "V", "#60a5fa");
    meterBox(ctx, 338, 36, 98, 92, "稳压电源", "5.02", "V", "#60a5fa");

    // 右上：第三台仪表（文档示例的目标仪表，读数屏对齐证据区 [0.72,0.12,0.88,0.24]）
    roundRect(ctx, 452, 30, 172, 118, 8);
    ctx.fillStyle = "#1b2745";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.55)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // 显示屏：x 462–590 / y 50–88，证据框 [461,43]–[563,86] 正好包住读数
    roundRect(ctx, 462, 50, 128, 38, 5);
    ctx.fillStyle = "#06130d";
    ctx.fill();
    ctx.strokeStyle = "#10b981";
    ctx.stroke();
    ctx.fillStyle = "#7dffb0";
    ctx.font = "700 24px ui-monospace, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("12.36", 516, 77);
    ctx.font = "700 13px ui-monospace, Consolas, monospace";
    ctx.fillStyle = "#10b981";
    ctx.textAlign = "right";
    ctx.fillText("V", 582, 77);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("第三台仪表 · 直尺量程", 538, 106);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.fillText("▲ DC 直流模式", 538, 128);

    // 中下：电路板
    roundRect(ctx, 232, 168, 204, 118, 8);
    ctx.fillStyle = "#0d2b1f";
    ctx.fill();
    ctx.strokeStyle = "rgba(52,211,153,0.5)";
    ctx.stroke();
    ctx.strokeStyle = "rgba(52,211,153,0.28)";
    for (var lx = 246; lx < 428; lx += 18) {
      ctx.beginPath();
      ctx.moveTo(lx, 178);
      ctx.lineTo(lx, 276);
      ctx.stroke();
    }
    roundRect(ctx, 292, 200, 92, 52, 5);
    ctx.fillStyle = "#111827";
    ctx.fill();
    ctx.strokeStyle = "#9ca3af";
    ctx.stroke();
    ctx.fillStyle = "#e5e7eb";
    ctx.font = "700 13px ui-monospace, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("STM32", 338, 223);
    ctx.fillText("F103C8T6", 338, 241);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillText("主控芯片 · 电路板", 334, 270);

    // 右下：电源与开关
    roundRect(ctx, 452, 168, 172, 118, 8);
    ctx.fillStyle = "#1b2745";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.55)";
    ctx.stroke();
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("控制面板 · 开关组", 464, 188);
    for (var s = 0; s < 3; s++) {
      var bx = 466 + s * 52;
      roundRect(ctx, bx, 200, 40, 58, 6);
      ctx.fillStyle = s === 1 ? "#065f46" : "#0f172a";
      ctx.fill();
      ctx.strokeStyle = s === 1 ? "#10b981" : "rgba(148,163,184,0.5)";
      ctx.stroke();
      ctx.fillStyle = s === 1 ? "#a7f3d0" : "#94a3b8";
      ctx.font = "700 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(s === 1 ? "ON 开" : "OFF 关", bx + 20, 236);
    }
    ctx.fillStyle = "#64748b";
    ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("实验室巡检场景（演示示意）", 24, 246);

    sceneCanvas = c;
    return c;
  }

  /* ---------------- 演示源图（模拟照片优先，程序场景兜底） ---------------- */

  function getSceneSource() {
    return scenePhotoCanvas || getSceneCanvas();
  }

  function sceneToDataURL() {
    return getSceneSource().toDataURL("image/png");
  }

  function loadDemoImage(index) {
    var target = DEMO_METERS[index];
    if (!target) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        sceneImage = img;
        demoIndex = index;
        var pc = document.createElement("canvas");
        pc.width = W;
        pc.height = H;
        drawCover(pc.getContext("2d"), img, 0, 0, W, H);
        scenePhotoCanvas = pc;
        composeLeft();
        composeRight(performance.now());
        console.log("[LastPixel Pos5] Demo meter loaded", index, target.file);
        resolve(img);
      };
      img.onerror = function () {
        console.warn("[LastPixel Pos5] Demo meter load failed, falling back to procedural scene:", target.file);
        resolve(null);
      };
      img.src = target.file;
    });
  }

  function setDemoImage(index) {
    tiles = [];
    evidence = null;
    proposal = null;
    scan = null;
    return loadDemoImage(index);
  }

  /* ---------------- 视觉验收测试案例（五号位） ---------------- */

  function getTestCase(index) {
    var m = DEMO_METERS[index];
    if (!m) return null;
    return {
      index: index,
      caseId: "pos5-meter-" + String(index + 1).padStart(2, "0"),
      file: m.file,
      title: m.title,
      category: m.category,
      question: m.question,
      expectedAnswer: m.expectedAnswer,
      evidenceBboxNorm: m.evidenceBboxNorm ? m.evidenceBboxNorm.slice() : null,
    };
  }

  // 加载指定测试图并框出其证据区； resolves 为该用例的加载核验结果（不做识别断言）
  function runTestCase(index) {
    var tc = getTestCase(index);
    if (!tc) return Promise.resolve({ index: index, loaded: false, error: "unknown index" });
    tiles = [];
    proposal = null;
    scan = null;
    return loadDemoImage(index).then(function (img) {
      var loaded = !!img && !!sceneImage;
      if (loaded && tc.evidenceBboxNorm) showEvidence(tc.evidenceBboxNorm);
      setBadge(tc.title + " · " + tc.category);
      var cropLen = 0;
      try {
        if (loaded && tc.evidenceBboxNorm) cropLen = cropToDataURL(getSceneSource(), normalizeBBox(tc.evidenceBboxNorm), null).length;
      } catch (e) {
        cropLen = 0;
      }
      var result = {
        caseId: tc.caseId,
        index: index,
        file: tc.file,
        category: tc.category,
        question: tc.question,
        expectedAnswer: tc.expectedAnswer,
        loaded: loaded,
        width: loaded ? sceneImage.naturalWidth : 0,
        height: loaded ? sceneImage.naturalHeight : 0,
        evidenceCropDataUrlLength: cropLen,
        pass: loaded && cropLen > 1000,
      };
      console.log("[LastPixel Pos5] TestCase", result.caseId, result.pass ? "PASS" : "FAIL", result);
      return result;
    });
  }

  // 依次运行全部 10 条测试案例并汇总（仅核验图片加载与证据裁切通路）
  function runAllTestCases() {
    var results = [];
    var chain = Promise.resolve();
    DEMO_METERS.forEach(function (_, i) {
      chain = chain.then(function () {
        return runTestCase(i).then(function (r) {
          results.push(r);
        });
      });
    });
    return chain.then(function () {
      var passed = results.filter(function (r) {
        return r.pass;
      }).length;
      console.log("[LastPixel Pos5] TestCases summary: " + passed + "/" + results.length + " passed");
      return results;
    });
  }

  /* ---------------- 合成绘制 ---------------- */

  function drawCover(ctx, source, dx, dy, dw, dh) {
    var sw = source.naturalWidth || source.width;
    var sh = source.naturalHeight || source.height;
    if (!sw || !sh) {
      ctx.drawImage(source, dx, dy, dw, dh);
      return;
    }
    var scale = Math.max(dw / sw, dh / sh);
    var cw = dw / scale;
    var ch = dh / scale;
    var cx = (sw - cw) / 2;
    var cy = (sh - ch) / 2;
    ctx.drawImage(source, cx, cy, cw, ch, dx, dy, dw, dh);
  }

  function drawBlurredFull(ctx, source, downscale) {
    var tmp = document.createElement("canvas");
    tmp.width = Math.max(2, Math.round(W / downscale));
    tmp.height = Math.max(2, Math.round(H / downscale));
    var tctx = tmp.getContext("2d");
    drawCover(tctx, source, 0, 0, tmp.width, tmp.height);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmp, 0, 0, W, H);
    ctx.restore();
  }

  function drawTile(ctx, tile) {
    var p = px(tile.bbox);
    var x1 = p[0];
    var y1 = p[1];
    var x2 = p[2];
    var y2 = p[3];
    ctx.save();
    ctx.beginPath();
    ctx.rect(x1, y1, x2 - x1, y2 - y1);
    ctx.clip();
    if (tile.image) {
      drawCover(ctx, tile.image, x1, y1, x2 - x1, y2 - y1);
    } else {
      ctx.drawImage(getSceneSource(), 0, 0);
    }
    ctx.restore();
    ctx.strokeStyle = "rgba(96,165,250,0.9)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
  }

  function drawCornerBrackets(ctx, x1, y1, x2, y2, color, len, width) {
    var corners = [
      [x1, y1, 1, 1],
      [x2, y1, -1, 1],
      [x1, y2, 1, -1],
      [x2, y2, -1, -1],
    ];
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    corners.forEach(function (cn) {
      ctx.moveTo(cn[0] + cn[2] * len, cn[1]);
      ctx.lineTo(cn[0], cn[1]);
      ctx.lineTo(cn[0], cn[1] + cn[3] * len);
    });
    ctx.stroke();
  }

  function composeLeft() {
    if (!leftCtx) return;
    leftCtx.save();
    leftCtx.clearRect(0, 0, W, H);
    if (baselineImage) {
      drawCover(leftCtx, baselineImage, 0, 0, W, H);
    } else {
      drawBlurredFull(leftCtx, getSceneSource(), 9);
    }
    leftCtx.restore();
  }

  function composeRight(now) {
    if (!rightCtx) return;
    var ctx = rightCtx;
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (thumbnailImage) {
      drawBlurredFull(ctx, thumbnailImage, 5);
    } else {
      drawBlurredFull(ctx, getSceneSource(), 10);
    }

    tiles.forEach(function (tile) {
      drawTile(ctx, tile);
    });

    if (scan) {
      var p = px(scan.bbox);
      var progress = Math.min(1, (now - scan.startedAt) / scan.duration);
      var sx = p[0] + (p[2] - p[0]) * progress;
      var grad = ctx.createLinearGradient(sx - 42, 0, sx + 6, 0);
      grad.addColorStop(0, "rgba(59,130,246,0)");
      grad.addColorStop(1, "rgba(125,211,252,0.55)");
      ctx.fillStyle = grad;
      ctx.fillRect(sx - 42, p[1], 48, p[3] - p[1]);
      ctx.fillStyle = "rgba(186,230,253,0.95)";
      ctx.fillRect(sx - 1.5, p[1], 3, p[3] - p[1]);
      drawCornerBrackets(ctx, p[0], p[1], p[2], p[3], "#7dd3fc", 16, 3);
    }

    if (proposal) {
      var pp = px(proposal.bbox);
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -(now / 45) % 14;
      ctx.strokeStyle = "#c4b5fd";
      ctx.lineWidth = 2.5;
      ctx.strokeRect(pp[0], pp[1], pp[2] - pp[0], pp[3] - pp[1]);
      ctx.restore();

      var label = "建议查看 · 约 " + formatBytes(proposal.bytes) + " B";
      ctx.font = "700 12px system-ui, sans-serif";
      var tw = ctx.measureText(label).width + 16;
      var lx = Math.max(4, Math.min(pp[0], W - tw - 4));
      var ly = pp[1] >= 26 ? pp[1] - 26 : pp[3] + 6;
      roundRect(ctx, lx, ly, tw, 22, 6);
      ctx.fillStyle = "rgba(76,29,149,0.92)";
      ctx.fill();
      ctx.fillStyle = "#ede9fe";
      ctx.textAlign = "left";
      ctx.fillText(label, lx + 8, ly + 15);
    }

    if (evidence) {
      var ep = px(evidence);
      ctx.strokeStyle = "#10b981";
      ctx.lineWidth = 3;
      ctx.strokeRect(ep[0], ep[1], ep[2] - ep[0], ep[3] - ep[1]);
      drawCornerBrackets(ctx, ep[0], ep[1], ep[2], ep[3], "#34d399", 14, 3);
      ctx.font = "700 12px system-ui, sans-serif";
      var et = "视觉证据";
      var ew = ctx.measureText(et).width + 14;
      roundRect(ctx, ep[0], Math.max(4, ep[1] - 24), ew, 20, 5);
      ctx.fillStyle = "rgba(6,78,59,0.92)";
      ctx.fill();
      ctx.fillStyle = "#a7f3d0";
      ctx.textAlign = "left";
      ctx.fillText(et, ep[0] + 7, Math.max(4, ep[1] - 24) + 14);
    }

    if (selection) {
      var sp = px(selection);
      ctx.fillStyle = "rgba(139,92,246,0.22)";
      ctx.fillRect(sp[0], sp[1], sp[2] - sp[0], sp[3] - sp[1]);
      ctx.strokeStyle = "#a78bfa";
      ctx.lineWidth = 2;
      ctx.strokeRect(sp[0], sp[1], sp[2] - sp[0], sp[3] - sp[1]);
    }

    ctx.restore();
  }

  function ensureAnimLoop() {
    if (animFrame !== null) return;
    var tick = function (now) {
      if (scan && now - scan.startedAt >= scan.duration) scan = null;
      composeRight(now);
      if (scan || proposal) {
        animFrame = requestAnimationFrame(tick);
      } else {
        animFrame = null;
        composeRight(now);
      }
    };
    animFrame = requestAnimationFrame(tick);
  }

  /* ---------------- 对外接口（契约） ---------------- */

  function initSession(sessionInitPacket) {
    tiles = [];
    proposal = null;
    evidence = null;
    selection = null;
    scan = null;
    thumbnailImage = null;
    baselineImage = null;

    var thumbBytes =
      sessionInitPacket && sessionInitPacket.thumbnail ? sessionInitPacket.thumbnail.encoded_bytes : null;
    setBadge(thumbBytes ? "缩略图 " + formatBytes(thumbBytes) + " B · 等待提问" : "等待提问");
    if (sessionInitPacket) syncBudgetFooter(sessionInitPacket);

    composeLeft();
    composeRight(performance.now());

    var jobs = [];
    if (sessionInitPacket && sessionInitPacket.thumbnail && sessionInitPacket.thumbnail.data_base64) {
      jobs.push(
        loadImageFromBase64(sessionInitPacket.thumbnail.data_base64, sessionInitPacket.thumbnail.format).then(function (img) {
          if (img) {
            thumbnailImage = img;
            composeRight(performance.now());
          }
        })
      );
    }
    if (
      sessionInitPacket &&
      sessionInitPacket.traditional_baseline_10kb &&
      sessionInitPacket.traditional_baseline_10kb.data_base64
    ) {
      jobs.push(
        loadImageFromBase64(
          sessionInitPacket.traditional_baseline_10kb.data_base64,
          sessionInitPacket.traditional_baseline_10kb.format
        ).then(function (img) {
          if (img) {
            baselineImage = img;
            composeLeft();
          }
        })
      );
    }
    console.log("[LastPixel Pos5] PixelCanvas.initSession", sessionInitPacket && sessionInitPacket.session_id);
    return Promise.all(jobs);
  }

  function applyRegionPacket(regionPacket) {
    if (!regionPacket) return Promise.resolve();
    var bbox = normalizeBBox(regionPacket.bbox_norm || regionPacket.bbox);
    if (!bbox) {
      console.warn("[LastPixel Pos5] applyRegionPacket: invalid bbox_norm", regionPacket.bbox_norm);
      return Promise.resolve();
    }

    if (regionPacket.accepted === false) {
      setBadge("请求被拒绝 · " + (regionPacket.reject_reason || "超出预算"));
      console.log("[LastPixel Pos5] RegionPacket rejected", regionPacket.reject_reason);
      return Promise.resolve();
    }

    syncBudgetFooter(regionPacket);
    if (regionPacket.cache_hit) {
      setBadge("缓存命中 · 复用 0 B");
    } else if (Number.isFinite(Number(regionPacket.used_bytes))) {
      setBadge(
        "第 " + (regionPacket.round_index != null ? regionPacket.round_index : "·") +
          " 轮 · 已用 " + formatBytes(regionPacket.used_bytes) + " B"
      );
    }

    var crop = regionPacket.crop || {};
    return loadImageFromBase64(crop.data_base64, crop.format || crop.visual_mode).then(function (img) {
      tiles.push({ bbox: bbox, image: img });
      scan = { bbox: bbox, startedAt: performance.now(), duration: 650 };
      ensureAnimLoop();
      console.log("[LastPixel Pos5] PixelCanvas.applyRegionPacket", regionPacket.bbox_norm);
    });
  }

  function showCopilotProposal(bboxNorm, estimatedBytes) {
    var bbox = normalizeBBox(bboxNorm);
    if (!bbox) return;
    proposal = { bbox: bbox, bytes: Number(estimatedBytes) || 0 };
    ensureAnimLoop();
    console.log("[LastPixel Pos5] Copilot proposal", bboxNorm, estimatedBytes);
  }

  function clearProposal() {
    proposal = null;
    composeRight(performance.now());
  }

  function onBoxSelect(cb) {
    if (typeof cb === "function") selectCallback = cb;
  }

  function emitSelect(bboxNorm) {
    if (typeof selectCallback === "function") selectCallback(bboxNorm);
  }

  function showEvidence(bboxNorm) {
    var bbox = normalizeBBox(bboxNorm);
    if (!bbox) return;
    evidence = bbox;
    composeRight(performance.now());
  }

  function getAcquiredSnapshot() {
    composeRight(performance.now());
    return rightCanvas ? rightCanvas.toDataURL("image/png") : null;
  }

  function cropToDataURL(source, bbox, borderColor) {
    var p = px(bbox);
    var w = Math.max(2, Math.round(p[2] - p[0]));
    var h = Math.max(2, Math.round(p[3] - p[1]));
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    var ctx = c.getContext("2d");
    var sw = source.naturalWidth || source.width;
    var sh = source.naturalHeight || source.height;
    // 与 drawCover 一致的映射：source 先按 cover 铺满 640x360 画布，再裁归一化区域。
    // 程序场景画布同尺寸时 scale=1、offset=0，与直裁等价；方图照片则自动扣除上下裁切带。
    var scale = Math.max(W / sw, H / sh);
    var offX = (W - sw * scale) / 2;
    var offY = (H - sh * scale) / 2;
    ctx.drawImage(source, (p[0] - offX) / scale, (p[1] - offY) / scale, (p[2] - p[0]) / scale, (p[3] - p[1]) / scale, 0, 0, w, h);
    if (borderColor) {
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 3;
      ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
    }
    return c.toDataURL("image/png");
  }

  function buildRevealCard(imgSrc, title, desc, modifierClass) {
    var figure = document.createElement("figure");
    figure.className = "reveal-card" + (modifierClass ? " " + modifierClass : "");
    var img = document.createElement("img");
    img.alt = title;
    if (imgSrc) img.src = imgSrc;
    var cap = document.createElement("figcaption");
    cap.innerHTML = "<b>" + escapeHtml(title) + "</b><br />" + escapeHtml(desc);
    figure.appendChild(img);
    figure.appendChild(cap);
    return { figure: figure, img: img };
  }

  function renderFinalReveal(finalReveal) {
    var section = document.getElementById("final-reveal-section");
    var grid = document.getElementById("reveal-grid");
    if (!section || !grid || !finalReveal) return Promise.resolve();

    clearProposal();
    var evidenceBBox = normalizeBBox(finalReveal.evidence_bbox_norm) || [0.72, 0.12, 0.88, 0.24];
    showEvidence(evidenceBBox);

    var answerEl = section.querySelector(".reveal-answer");
    if (!answerEl) {
      answerEl = document.createElement("p");
      answerEl.className = "reveal-answer";
      section.insertBefore(answerEl, grid);
    }
    var conf = Number(finalReveal.confidence);
    var confHtml = Number.isFinite(conf)
      ? ' 置信度 <span class="reveal-confidence">' + Math.round(conf <= 1 ? conf * 100 : conf) + "%</span>"
      : "";
    var statusHtml = finalReveal.abstained
      ? ' <span class="reveal-abstained">（证据不足，已诚实拒答）</span>'
      : "";
    answerEl.innerHTML =
      "<strong>结论：</strong>" + escapeHtml(finalReveal.answer_text || "—") + confHtml + statusHtml;

    grid.innerHTML = "";
    var gt = buildRevealCard(
      sceneToDataURL(),
      "Ground Truth · 完整真实世界",
      sceneImage
        ? "终局才下发的原始高清图；演示模式为本地电表模拟图像（AI 生成），仅用于视觉验收，不参与推理。"
        : "终局才下发的原始高清图；演示模式为程序化示意场景。仅用于揭晓对照，不参与推理。",
      ""
    );
    var acq = buildRevealCard(
      getAcquiredSnapshot(),
      "Acquired View · AI 实际看到的世界",
      "10KB 预算内实际获得的缩略图 + 局部拼图（Foveated Canvas）。",
      ""
    );
    var ev = buildRevealCard(
      cropToDataURL(getSceneSource(), evidenceBBox, "#10b981"),
      "Visual Evidence · 关键证据",
      "支撑最终结论的局部区域 bbox [" + evidenceBBox.map(function (v) { return v.toFixed(2); }).join(", ") + "]。",
      "reveal-card--evidence"
    );
    grid.appendChild(gt.figure);
    grid.appendChild(acq.figure);
    grid.appendChild(ev.figure);
    section.hidden = false;

    var gtB64 = finalReveal.ground_truth_image_base64;
    var result = gtB64
      ? loadImageFromBase64(gtB64, "jpeg").then(function (img) {
          if (!img) return;
          gt.img.src = img.toDataURL ? img.toDataURL() : gt.img.src;
          var tracked = document.createElement("canvas");
          tracked.width = img.naturalWidth || W;
          tracked.height = img.naturalHeight || H;
          tracked.getContext("2d").drawImage(img, 0, 0);
          ev.img.src = cropToDataURL(tracked, evidenceBBox, "#10b981");
          acq.img.src = getAcquiredSnapshot();
        })
      : Promise.resolve();

    try {
      section.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (e) {
      /* scrollIntoView 选项不被支持时静默跳过 */
    }
    console.log("[LastPixel Pos5] FinalReveal rendered", finalReveal.status);
    return result;
  }

  /* ---------------- 演示序列（无后端时的视觉验收通路） ---------------- */

  function playDemo() {
    if (demoPlaying) return Promise.resolve();
    demoPlaying = true;
    var done = function () {
      demoPlaying = false;
    };

    var session = {
      type: "SessionInit",
      session_id: "sess_demo_pos5",
      scene_type: "electronics_lab",
      control_mode: "autonomous",
      budget_bytes: 10240,
      used_bytes: 1228,
      remaining_bytes: 9012,
      aspect_ratio: 1.7778,
      thumbnail: { format: "webp", data_base64: "", encoded_bytes: 1216, meta_bytes: 12 },
      traditional_baseline_10kb: { format: "jpeg", data_base64: "", encoded_bytes: 10190 },
    };

    var packets = [
      {
        type: "RegionPacket",
        round_index: 1,
        accepted: true,
        cache_hit: false,
        bbox_norm: [0.68, 0.08, 0.92, 0.34],
        crop: { format: "webp", visual_mode: "color", data_base64: "", encoded_bytes: 2640, meta_bytes: 16 },
        used_bytes: 3884,
        remaining_bytes: 6356,
      },
      {
        type: "RegionPacket",
        round_index: 2,
        accepted: true,
        cache_hit: false,
        bbox_norm: [0.72, 0.12, 0.88, 0.24],
        crop: { format: "webp", visual_mode: "color", data_base64: "", encoded_bytes: 1472, meta_bytes: 16 },
        used_bytes: 5372,
        remaining_bytes: 4868,
      },
      {
        type: "RegionPacket",
        round_index: 3,
        accepted: true,
        cache_hit: false,
        bbox_norm: [0.75, 0.26, 0.86, 0.36],
        crop: { format: "webp", visual_mode: "color", data_base64: "", encoded_bytes: 1268, meta_bytes: 16 },
        used_bytes: 6656,
        remaining_bytes: 3584,
      },
    ];

    // 照片模式（默认演示图 meter-02）专用区域：由 768x768 方图 cover 到 640x360 的映射反推
    var photoPackets = [
      {
        type: "RegionPacket",
        round_index: 1,
        accepted: true,
        cache_hit: false,
        bbox_norm: [0.16, 0.05, 0.75, 0.55],
        crop: { format: "webp", visual_mode: "color", data_base64: "", encoded_bytes: 2640, meta_bytes: 16 },
        used_bytes: 3884,
        remaining_bytes: 6356,
      },
      {
        type: "RegionPacket",
        round_index: 2,
        accepted: true,
        cache_hit: false,
        bbox_norm: [0.19, 0.28, 0.57, 0.68],
        crop: { format: "webp", visual_mode: "color", data_base64: "", encoded_bytes: 1472, meta_bytes: 16 },
        used_bytes: 5372,
        remaining_bytes: 4868,
      },
      {
        type: "RegionPacket",
        round_index: 3,
        accepted: true,
        cache_hit: false,
        bbox_norm: [0.26, 0.32, 0.54, 0.61],
        crop: { format: "webp", visual_mode: "color", data_base64: "", encoded_bytes: 1268, meta_bytes: 16 },
        used_bytes: 6656,
        remaining_bytes: 3584,
      },
    ];

    var usePhoto = false;
    var chain = loadDemoImage(DEFAULT_DEMO_INDEX)
      .then(function () {
        usePhoto = !!sceneImage && demoIndex === DEFAULT_DEMO_INDEX;
        return initSession(session);
      })
      .then(function () {
        return delay(650);
      });
    chain = chain.then(function () {
      var list = usePhoto ? photoPackets : packets;
      var seq = Promise.resolve();
      list.forEach(function (pkt) {
        seq = seq
          .then(function () {
            return applyRegionPacket(pkt);
          })
          .then(function () {
            return delay(950);
          });
      });
      return seq;
    });
    return chain
      .then(function () {
        var reveal = {
          type: "FinalReveal",
          session_id: "sess_demo_pos5",
          status: "answered",
          answer_text: "右上角第三个仪表显示的电压为 12.36V，当前处于直流（DC）测量模式。",
          evidence_bbox_norm: [0.72, 0.12, 0.88, 0.24],
          confidence: 0.95,
          abstained: false,
          speech_output: {
            spoken_script: "右上角第三个仪表显示的电压为十二点三六伏，直流模式，共用六点五千字节。",
            audio_base64: null,
            ttfa_ms: 420,
          },
          summary_metrics: { total_used_bytes: 6656, remaining_bytes: 3584, request_count: 3, total_latency_ms: 4120 },
          ground_truth_image_base64: "",
        };
        if (usePhoto) {
          reveal.answer_text = "演示电表（AI 模拟图像）显示的用电量为 0528 kWh。";
          reveal.evidence_bbox_norm = [0.19, 0.28, 0.57, 0.68];
          reveal.speech_output.spoken_script =
            "演示电表显示的用电量为零五二八千瓦时，本次探索共用六点五千字节视觉流量。";
        }
        return renderFinalReveal(reveal);
      })
      .then(done, done);
  }

  /* ---------------- 手动框选（Manual / Copilot 空间指代） ---------------- */

  function pointerToNorm(event) {
    var rect = rightCanvas.getBoundingClientRect();
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    };
  }

  function bindBoxSelect() {
    if (!rightCanvas || bound) return;
    bound = true;
    var start = null;

    rightCanvas.addEventListener("pointerdown", function (event) {
      start = pointerToNorm(event);
      selection = [start.x, start.y, start.x, start.y];
      if (rightCanvas.setPointerCapture) {
        try {
          rightCanvas.setPointerCapture(event.pointerId);
        } catch (e) {}
      }
      composeRight(performance.now());
    });

    rightCanvas.addEventListener("pointermove", function (event) {
      if (!start) return;
      var cur = pointerToNorm(event);
      selection = normalizeBBox([start.x, start.y, cur.x, cur.y]) || [cur.x, cur.y, cur.x, cur.y];
      composeRight(performance.now());
    });

    function finish(event) {
      if (!start) return;
      var cur = pointerToNorm(event);
      var bbox = normalizeBBox([start.x, start.y, cur.x, cur.y]);
      if (!bbox) {
        // 单击：以点击点为中心生成一个小框选区（Copilot 空间指代）
        bbox = normalizeBBox([
          Math.max(0, cur.x - 0.06),
          Math.max(0, cur.y - 0.08),
          Math.min(1, cur.x + 0.06),
          Math.min(1, cur.y + 0.08),
        ]);
      }
      start = null;
      selection = null;
      composeRight(performance.now());
      if (bbox) emitSelect(bbox);
    }

    rightCanvas.addEventListener("pointerup", finish);
    rightCanvas.addEventListener("pointercancel", function () {
      start = null;
      selection = null;
      composeRight(performance.now());
    });
  }

  /* ---------------- 初始化 ---------------- */

  function initCanvases() {
    leftCanvas = document.getElementById("canvas-traditional");
    rightCanvas = document.getElementById("canvas-lastpixel");
    if (leftCanvas) leftCtx = leftCanvas.getContext("2d");
    if (rightCanvas) rightCtx = rightCanvas.getContext("2d");
    if (!leftCtx || !rightCtx) return;
    bindBoxSelect();
    composeLeft();
    composeRight(performance.now());
    loadDemoImage(DEFAULT_DEMO_INDEX);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initCanvases);
  } else {
    initCanvases();
  }

  window.PixelCanvas = {
    initSession: initSession,
    applyRegionPacket: applyRegionPacket,
    showCopilotProposal: showCopilotProposal,
    clearProposal: clearProposal,
    onBoxSelect: onBoxSelect,
    showEvidence: showEvidence,
    drawEvidence: showEvidence,
    renderFinalReveal: renderFinalReveal,
    getAcquiredSnapshot: getAcquiredSnapshot,
    playDemo: playDemo,
    setDemoImage: setDemoImage,
    loadDemoImage: loadDemoImage,
    getTestCase: getTestCase,
    runTestCase: runTestCase,
    runAllTestCases: runAllTestCases,
    DEMO_METERS: DEMO_METERS,
    getDemoIndex: function () {
      return demoIndex;
    },
    _emitSelect: emitSelect,
  };
})();
