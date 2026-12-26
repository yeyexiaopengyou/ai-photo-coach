# LastPixel · 五号位视觉层（Interaction & Visualization）

> 归属：五号位。专属领地：`frontend/styles.css`、`frontend/pixel-canvas.js`、`frontend/charts.js`、`frontend/voice-wave.js`、`frontend/assets/`、`frontend/visual-preview.html`（联调台）。
> **不改动**一号位领地：`frontend/index.html`、`frontend/app.js`、`frontend/voice-controller.js`、`frontend/replay-card.js`。

全部零依赖、纯浏览器原生（Canvas 2D + IIFE 挂 `window.LastPixel*`），`file://` 直接打开也能跑。

---

## 1. 文件与职责

| 文件 | 职责 |
| :--- | :--- |
| `styles.css` | 全站视觉规范（Signal Lab 主题）：`--lp-*` 令牌、排版、按钮/徽标/面板/分屏舞台/预算水条/声波/字幕条/三图揭晓/图表卡片；类名统一 `lp-` 前缀 |
| `pixel-canvas.js` | `LastPixel.{contracts, PixelCanvas, BudgetBar, RevealTriptych}`：左右分屏舞台、缩略图起步 → 逐片雷达扫描原地锐化、手动框选、Copilot 推荐框、证据框、终局三图 |
| `voice-wave.js` | `LastPixel.VoiceWave`：`idle / listening / thinking / speaking / waiting / interrupted` 六态声波（`hero` 大号 / `mini` 字幕条小号），支持外部电平驱动与 Barge-in 红色脉冲 |
| `charts.js` | `LastPixelCharts`：5 张实验曲线（`accuracyBudget / costTime / intervention / senderEdge / voiceLatency`）+ 仪表盘排版 + `fromBenchmark()` 接口位 |
| `visual-preview.html` | **五号位联调台**（非产品入口）：设计规范、分屏舞台、声波、三图揭晓、5 张图表、接口位说明 |
| `assets/demo/` | 10 张电表测试素材（`01-roller-counter.jpg` … `10-din-energy-meter.jpg`，1280×1280） |

---

## 2. 契约适配层（接口位）与逐字段校验

所有跨模块数据只经 `LastPixel.contracts` 进入视觉组件，字段名严格对齐 `docs/INTERFACES.md`（V0.1 基准模板），同时宽容兼容 camelCase 别名：

| 契约 | 适配方法 | 校验方法 | 关键字段（标准 snake_case → 组件内部） |
| :--- | :--- | :--- | :--- |
| `SessionInit` | `contracts.sessionInit(raw)` | `contracts.validate.sessionInit(raw)` | `session_id / budget_bytes / used_bytes / remaining_bytes / aspect_ratio / scene_type / control_mode`、`thumbnail.{format,data_base64,encoded_bytes,meta_bytes}`、`traditional_baseline_10kb.{format,data_base64,encoded_bytes}` |
| `VoiceTranscript` | `contracts.voiceTranscript(raw)` | `contracts.validate.voiceTranscript(raw)` | `text / raw_asr_text / confidence / hotword_corrected / audio_duration_ms / asr_latency_ms / user_edited / pointer_hint / is_final` |
| `RegionRequest` | `contracts.regionRequest(raw)` | `contracts.validate.regionRequest(raw)` | `round_index / requester / bbox_norm / max_bytes / quality_hint / visual_mode / reason / copilot_confirmed / progress_tts_short` |
| `RegionPacket` | `contracts.regionPacket(raw)` | `contracts.validate.regionPacket(raw, { budgetBytes })` | `bbox_norm`、`crop.{format,visual_mode,data_base64,encoded_bytes,meta_bytes}`、`accepted / reject_reason / cache_hit / round_index / used_bytes / remaining_bytes` |
| `FinalReveal` | `contracts.finalReveal(raw)` | `contracts.validate.finalReveal(raw, { budgetBytes })` | `status / answer_text / evidence_bbox_norm / confidence / abstained`、`speech_output.{spoken_script,audio_base64,ttfa_ms}`、`summary_metrics.{total_used_bytes,remaining_bytes,request_count,total_latency_ms}`、`ground_truth_image_base64` |
| 推荐框（UI 扩展） | `contracts.recommendation(raw)` | —（非契约） | `bbox_norm`、`max_bytes`（或 `estimatedBytes`）、`label` |

字段命名若三号位后续调整，**只改 `contracts` 一段**即可，组件内部不受影响。

### 2.1 逐字段校验 API（对齐 `docs/INTERFACES.md`）

```js
// 1) 单契约校验：返回 { type, ok, errors[], warnings[], fields[] }
var rep = LastPixel.contracts.validate.sessionInit(packet);
//    fields 逐字段给出 ok / warn / error，例如
//    [{ field: 'session_id', status: 'ok', message: 'sess_20261226_001' },
//     { field: '账本恒等式', status: 'ok', message: '1228 + 9012 = 10240' }, ...]

// 2) 按类型分发（大小写不敏感）
LastPixel.contracts.check('RegionPacket', pkt, { budgetBytes: 10240 });
LastPixel.contracts.check('FinalReveal', fr, { budgetBytes: 10240 });

// 3) 审计入口：校验 + 控制台告警 + 在元素上派发 lp:contract 事件（detail = 校验报告）
LastPixel.contracts.audit('SessionInit', pkt, { target: stageEl });
LastPixel.contracts.reports.SessionInit;   // 最近一次各类契约的校验报告
```

**入口自动校验（只报告、不抛错、不阻塞渲染）**：`PixelCanvas.setSessionInit` → `SessionInit`；`PixelCanvas.applyRegionPacket` → `RegionPacket`（带当前 `budgetBytes`）；`PixelCanvas.applyFinalReveal` / `RevealTriptych.render` → `FinalReveal`；`PixelCanvas` 手动框选产出 `RegionRequest` 时 → `RegionRequest`；`showRecommendation(RegionRequest)` → `RegionRequest`。有问题时控制台打印 `[LastPixel][契约] <类型> …`，同时可监听 `lp:contract` 事件把校验结果接到一号位的状态栏。

**校验规则摘要**

| 契约 | 硬错误（`ok=false`） | 告警（`warnings`，仍渲染） |
| :--- | :--- | :--- |
| `SessionInit` | `type` 不符；`session_id` 缺失；`budget_bytes / used_bytes / remaining_bytes` 非数字或负；`used + remaining ≠ budget`；`thumbnail` 缺失或 `data_base64` 为空、`encoded_bytes ≤ 0`、`meta_bytes` 缺失；`used_bytes < 缩略图 encoded_bytes + meta_bytes`（缩略图未入账）；`traditional_baseline_10kb.encoded_bytes > 10240`；**携带原图字段（原图零泄漏红线）** | 非 10KB 预算档位；缺 `traditional_baseline_10kb` / `scene_type` / `control_mode`；`aspect_ratio` 越界；使用 camelCase 别名或裸字符串缩略图 |
| `VoiceTranscript` | `session_id` 缺失；`is_final` 非布尔；`is_final=true` 但 `text` 为空；`confidence` 不在 0~1；时长/延迟为负；布尔字段非布尔；`pointer_hint` 不是 `null` 或 `[x, y]`（0~1） | 携带视觉预算字段（语音流量独立记账红线）；缺 `raw_asr_text / audio_duration_ms / asr_latency_ms / user_edited` 等 |
| `RegionRequest` | `session_id` 缺失；`round_index` 非 ≥1 整数；`bbox_norm` 非四元数组 / 坐标越界后不可用；`max_bytes` 非正整数；`copilot_confirmed` 非布尔 | `bbox_norm` 写反（已按 min/max 规整）；`max_bytes` 为 `null` 或 > 10240；缺 `quality_hint / visual_mode / reason / progress_tts_short` |
| `RegionPacket` | `accepted=false` 但 `reject_reason` 为空；`accepted=true` 但缺 `crop` / `crop.data_base64` 为空 / `encoded_bytes ≤ 0`；`cache_hit=true` 却 `encoded_bytes > 0`（缓存命中须 0 字节复用）；`used + remaining ≠ budget`；`used_bytes / remaining_bytes` 非法 | `accepted=true` 却带 `reject_reason`；`accepted=false` 却带 `crop`；缺 `cache_hit / crop.visual_mode`；使用扁平 `image / encodedBytes` 旧写法 |
| `FinalReveal` | `session_id` 缺失；未拒答时 `answer_text` 为空、缺 `evidence_bbox_norm`、缺 `ground_truth_image_base64`；`confidence` 不在 0~1；缺 `speech_output.spoken_script` 或 `summary_metrics` 任一字段；`total_used + remaining ≠ budget` | `status` 非常见值；`abstained` 与 `status` 不一致；`confidence` 为 `null`（未拒答时）；缺 `audio_base64 / ttfa_ms`；`abstained` 字段缺失 |

> `abstained = true`（`status = "abstained"`）时允许 `answer_text` 为拒答说明、`evidence_bbox_norm / confidence / ground_truth_image_base64` 为 `null`，不报错。

**测试**：`node tests/frontend-contracts.test.mjs`（零依赖，34 项断言：5 份 `docs/INTERFACES.md` 示例 0 错误 0 告警 + 归一化 + 红线/不变量负例 + 旧写法宽容 + `audit` 行为）。

### 手动框选产出的 `RegionRequest`

`PixelCanvas` 手动框选（`lp:select` 事件 / `onSelect(req, bbox, stage)` 回调）严格按标准字段产出（snake_case，无驼峰别名）：

```json
{
  "type": "RegionRequest",
  "session_id": "sess_...",
  "round_index": 1,
  "requester": "manual",
  "bbox_norm": [0.28, 0.34, 0.62, 0.62],
  "max_bytes": 2200,
  "quality_hint": null,
  "visual_mode": "color",
  "reason": "manual",
  "copilot_confirmed": true,
  "progress_tts_short": "正在放大手动选区"
}
```

`max_bytes` 取构造参数 `opts.targetBytes`（为 `null` 时校验会给出「由网关按剩余预算决定」告警）；`bbox_norm` 保留 4 位小数。

---

## 3. 组件 API 摘要

### 3.1 `PixelCanvas`（单侧舞台）

```js
var stage = new LastPixel.PixelCanvas('#stageHost', {
  role: 'active',            // 'active' 主动视觉 | 'traditional' 传统整图压缩
  aspect: 16 / 10,
  selectable: false,         // 手动框选开关（Manual / Copilot 接管）
  showSliceLabels: true,
  targetBytes: 2200,         // 手动选区 RegionRequest.max_bytes（不传则给 null 并触发校验告警）
  onSelect: function (req, bbox) {},     // 手动选区 → RegionRequest
  onBudget: function (b) {},             // { totalBytes, usedBytes, remainingBytes }
  onRegionApplied: function (slice) {}
});

stage.setSessionInit(sessionInitPacket);                 // 缩略图 + 预算入账（缩略图字节计入 10KB）；自动校验 SessionInit
stage.setTraditionalImage(src, { bytes, aspect });       // 左侧 Group A 10KB 糊图
stage.applyRegionPacket(regionPacket);                   // 雷达扫描 → 原地锐化（返回 Promise）；自动校验 RegionPacket
stage.showRecommendation({ bbox, estBytes, label });     // Copilot 推荐虚线框（传标准 RegionRequest 时顺带校验）
stage.showEvidence(bbox, label, { confidence });         // 证据高亮
stage.applyFinalReveal(finalRevealPacket);               // 终局：原图淡入 + 证据框（仅此阶段可见原图）；自动校验 FinalReveal
stage.renderAcquired({ width });                         // 导出「AI 实际看到的世界」dataURL
stage.renderEvidence({ bbox, width });                   // 导出「视觉证据」裁剪 dataURL
stage.reset(); stage.destroy();
```

- 事件：`lp:select`（RegionRequest）、`lp:region`（切片落位）、`lp:budget`（预算变化）、`lp:reject`（`RegionPacket.accepted === false` 网关硬拒绝）、`lp:contract`（契约校验报告，detail 同 `contracts.validate.*` 返回值，可在任意祖先元素监听）。
- `RegionPacket.accepted === false` 时**不扣费、不落位**，只抛 `lp:reject`，由一号位走追问 / 诚实拒答。

### 3.2 `BudgetBar` / `RevealTriptych`

```js
var bar = new LastPixel.BudgetBar('#budgetHost', { total: 10240, segments: [{ at: 1228, label: '缩略图' }] });
bar.set({ used: 6656, total: 10240 });      // 80% 起自动转 warn / danger

var reveal = new LastPixel.RevealTriptych('#revealHost');
reveal.render({ conclusion, confidence, narration, groundTruth, acquiredView, evidenceSrc, evidenceBbox, evidenceLabel, usedBytes, budgetBytes });
```

### 3.3 `VoiceWave`

```js
var wave = LastPixel.VoiceWave.mount('#waveHost', { variant: 'hero', state: 'idle' });
wave.setState('listening');   // 按住说话 / VAD 检测到语音
wave.setLevel(rms01);         // 可选：AnalyserNode 电平 0..1
wave.setState('thinking');    // ASR 完成，探索中
wave.setState('speaking');    // TTS 播报中
wave.setState('waiting');     // 主动澄清 / 等待回复
wave.pulse();                 // Barge-in 打断：红色爆闪 420ms 后回落 idle
```

### 3.4 `LastPixelCharts`

```js
var chart = LastPixelCharts.mount('#plotHost', 'accuracyBudget', data?);  // 不传 data 用 DEMO_DATA
chart.update(realData);       // 真实数据到位后热更新（重新触发入场动画）
chart.draw(); chart.destroy();

var mapped = LastPixelCharts.fromBenchmark(benchmarkJson);   // 接口位：benchmark JSON → 5 类数据结构
var dash = LastPixelCharts.renderDashboard('#chartsHost', mapped);  // 一次挂 5 张卡片
dash.update(mapped);
```

> `DEMO_DATA` 仅用于视觉联调，页面已标注「示例数据 · 非真实实验结果」；真实数据由二号位 `benchmark/` JSON 经 `fromBenchmark()` 注入。

---

## 4. 与一号位占位接口的兼容（drop-in）

`index.html` 目前只引了 `pixel-canvas.js` 与 `charts.js`，且 `app.js / voice-controller.js` 调用的是占位接口。本层已内置兼容门面，**一号位现有页面无需改动即可直接跑起来**：

| 旧占位接口 | 行为 |
| :--- | :--- |
| `window.PixelCanvas.initSession(pkt)` | 首次调用时把 `#canvas-lastpixel` / `#canvas-traditional` 原位替换为舞台容器，应用 `SessionInit`（含 `traditional_baseline_10kb` → 左侧对照） |
| `window.PixelCanvas.applyRegionPacket(pkt)` | 转发给主动侧舞台（雷达扫描 + 锐化） |
| `window.PixelCanvas.showCopilotProposal(bbox, estBytes, label?)` | 显示 Copilot 推荐虚线框 |
| `window.PixelCanvas.onBoxSelect(cb)` | 注册手动选区回调（传 `null` 关闭手动框选）；`cb(bboxNorm, req)` |
| `window.PixelCanvas.setSelectable(flag)` / `revealGroundTruth(src)` / `applyFinalReveal(pkt)` / `reset()` / `stages()` | 额外便捷方法；`stages()` 可取到内部 `{ active, traditional }` 两个 `PixelCanvas` 实例 |
| `window.VoiceWave.setState(mode, level)` | 首次调用时把 `#voice-wave-canvas` 换成 mini 声波容器，并同步 `#voice-state-text` 文案（就绪 / 聆听中 / 思考中 / 播报中 / 等待回复 / 已打断） |
| `window.BenchmarkCharts.renderAll(rootEl, benchmarkJson)` | 把 5 张图表卡片渲染进 `#benchmark-charts-root`（传 `null` 用示例数据；传 JSON 经 `fromBenchmark` 映射） |
| 预算同步 | 主动侧舞台预算变化时自动写入 `#used-bytes` / `#remaining-bytes` / `#budget-progress-bar` |

**建议的接入顺序（一号位）**：

1. `index.html` 在 `charts.js` 之前加一行 `<script src="./voice-wave.js"></script>`（不加也有 `charts.js` 内的极简兜底声波，但正式效果请引 `voice-wave.js`）。
2. 收到 `SessionInit` → `window.PixelCanvas.initSession(pkt)`（或直接 `new LastPixel.PixelCanvas(...)` 自行管理）。
3. 每轮回包 → `window.PixelCanvas.applyRegionPacket(pkt)`；`accepted === false` 时监听 `lp:reject`。
4. 进入 Manual / Copilot 模式 → `setSelectable(true)`，或 `onBoxSelect(cb)` 注册回调。
5. 终局 → `window.PixelCanvas.applyFinalReveal(pkt)` + `new LastPixel.RevealTriptych(host).render(...)`。
6. Benchmark 页 → `window.BenchmarkCharts.renderAll('#benchmark-charts-root', benchmarkJson)`。

---

## 5. 本地联调

```bash
cd frontend
python -m http.server 8000
# 浏览器打开 http://127.0.0.1:8000/visual-preview.html   （五号位联调台）

# 契约逐字段校验测试（零依赖，Node 18+）
node ../tests/frontend-contracts.test.mjs
```

联调台内置 3 个电表演示场景（单相电能表读数 / 电子四能表电能号 / 户外三表箱第三块表）、预算档位 1KB–50KB、手动框选、终局三图揭晓、6 态声波与 5 张图表，并在「接口位」段给出契约 → 入口对照表与接入伪代码。

**Mock 数据已全部改为 `docs/INTERFACES.md` 标准结构**：`SessionInit`（嵌套 `thumbnail` / `traditional_baseline_10kb`）、`VoiceTranscript`、`RegionRequest`、`RegionPacket`（嵌套 `crop`）、`FinalReveal`（嵌套 `speech_output` / `summary_metrics`）都由联调台按 snake_case 组装后再喂给组件，右侧「接口载荷预览」看到的就是三号位/四号位真实会下发的形状。10KB 演示全程校验 0 错误 0 告警；切到 1KB 档位时 `budget_bytes=1024` 会触发一条「非 10KB 标准档位」告警（预期行为，用于预算灵敏度实验）。

> 可选扩展字段：`image_width / image_height`（SessionInit）仅用于手动选区的像素尺寸标注；`FinalReveal` 可额外携带 `acquiredView / evidenceSrc / evidenceLabel / budgetBytes / originalBytes` 供三图揭晓使用。校验器忽略未知字段，不视为错误。

---

## 6. 红线遵守

- `10KB = 10,240 B` 精确账本：缩略图字节在 `SessionInit` 即入账，切片按 `encoded_bytes + meta_bytes` 扣减，超预算由网关硬拒绝并走诚实拒答。
- 原图仅 `FinalReveal` 阶段可见：`revealGroundTruth` / `applyFinalReveal` 之外任何方法都不会接触原图。
- 本地语音流量独立记账：`VoiceWave` 只做视觉，不采音、不发声、不计入 10KB。
- 不写入任何 API Key；`.env` 不入库。
