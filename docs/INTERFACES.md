# LastPixel 五大唯一 JSON 接口契约与公平性硬边界

> **维护者**：三号位（高望舒）  
> **契约原则**：所有模块严格按本文档定义的 5 个核心 JSON 数据结构通信；修改任何字段前必须先更新本文档并通知相关模块负责人。

---

## 一、五大核心数据结构概览

| 核心数据结构 | 生产方 → 消费方 | 核心字段概要 | 计费 / 公平约束 |
| :--- | :--- | :--- | :--- |
| **`SessionInit`** | 三号位 → 一/四/五号位 | 会话 ID、`budget_bytes`（默认 `10240`）、全局低清缩略图（~1.2KB）、传统 10KB 整图基线（仅展示对照）、原图宽高比、场景类型、交互模式 | 缩略图字节立即计入 10KB 账本；**绝不包含原图路径** |
| **`VoiceTranscript`** | 二号位 → 三/四/一号位 | ASR 实时/终态转写文本、置信度、术语修正标记、音频时长、用户手工改写标志、可选画布点击提示坐标 `pointer_hint` | 本地用户与接收端语音流量独立记录，不占 10KB 图像预算 |
| **`RegionRequest`** | 四号位 / 一号位 → 三号位 | 归一化坐标 `[x1, y1, x2, y2]`、目标清晰度/字节上限、可选视觉表征模式 `visual_mode`、请求理由、当前轮次、Copilot 确认态 | 网关预估超预算时硬拒绝，触发追问或诚实拒答 |
| **`RegionPacket`** | 三号位 → 一/四/五号位 | 局部裁剪图像 Base64、实际编码字节数、元数据字节数、累计已用/剩余预算、缓存命中标记 | **精确到 1 字节扣费**；重复命中缓存按 `0` 字节复用 |
| **`FinalReveal`** | 四号位 + 三号位 → 一/五号位 | 最终结论、证据 `bbox`、置信度/拒答态、口语播报文案与 TTS 音频、`Ground Truth` 对照图（仅终局下发） | 真实原图仅在终局揭晓阶段展示给用户，全程不对推理可见 |

---

## 二、标准 JSON Schema 契约定义（V0.1 基准模板）

### 1. `SessionInit`
```json
{
  "type": "SessionInit",
  "session_id": "sess_20261226_001",
  "scene_type": "electronics_lab",
  "control_mode": "autonomous",
  "budget_bytes": 10240,
  "used_bytes": 1228,
  "remaining_bytes": 9012,
  "aspect_ratio": 1.7778,
  "thumbnail": {
    "format": "webp",
    "data_base64": "<base64_encoded_low_res_thumbnail>",
    "encoded_bytes": 1216,
    "meta_bytes": 12
  },
  "traditional_baseline_10kb": {
    "format": "jpeg",
    "data_base64": "<base64_encoded_10kb_full_image_for_left_panel_only>",
    "encoded_bytes": 10190
  }
}
```
> **注意**：`traditional_baseline_10kb` 仅供前端左侧对照画布渲染（或 Group A 评测），**严禁下发给四号位接收端决策/感知模块**。

### 2. `VoiceTranscript`
```json
{
  "type": "VoiceTranscript",
  "session_id": "sess_20261226_001",
  "is_final": true,
  "text": "右上角第三个仪表的电压是多少？",
  "raw_asr_text": "右上角第三个仪表的电压是多少",
  "confidence": 0.97,
  "hotword_corrected": true,
  "audio_duration_ms": 2840,
  "asr_latency_ms": 310,
  "user_edited": false,
  "pointer_hint": null
}
```
> 当用户在 Copilot 模式边说话边点击画布时，`pointer_hint` 可传入归一化坐标 `[x, y]`（范围 `0.0 ~ 1.0`）。

### 3. `RegionRequest`
```json
{
  "type": "RegionRequest",
  "session_id": "sess_20261226_001",
  "round_index": 1,
  "requester": "autonomous",
  "bbox_norm": [0.68, 0.08, 0.92, 0.34],
  "max_bytes": 2800,
  "quality_hint": 75,
  "visual_mode": "color",
  "reason": "定位右上角第三个仪表表盘区域",
  "copilot_confirmed": true,
  "progress_tts_short": "正在定位右上角仪表"
}
```

### 4. `RegionPacket`
```json
{
  "type": "RegionPacket",
  "session_id": "sess_20261226_001",
  "round_index": 1,
  "accepted": true,
  "reject_reason": null,
  "cache_hit": false,
  "bbox_norm": [0.68, 0.08, 0.92, 0.34],
  "crop": {
    "format": "webp",
    "visual_mode": "color",
    "data_base64": "<base64_encoded_roi_crop>",
    "encoded_bytes": 2640,
    "meta_bytes": 16
  },
  "used_bytes": 3884,
  "remaining_bytes": 6356
}
```

### 5. `FinalReveal`
```json
{
  "type": "FinalReveal",
  "session_id": "sess_20261226_001",
  "status": "answered",
  "answer_text": "右上角第三个仪表显示的电压为 12.36V，当前处于直流（DC）测量模式。",
  "evidence_bbox_norm": [0.72, 0.12, 0.88, 0.24],
  "confidence": 0.95,
  "abstained": false,
  "speech_output": {
    "spoken_script": "右上角第三个仪表显示的电压为十二点三六伏，直流模式，共用六点五千字节。",
    "audio_base64": "<base64_encoded_tts_audio_or_null>",
    "ttfa_ms": 420
  },
  "summary_metrics": {
    "total_used_bytes": 6656,
    "remaining_bytes": 3584,
    "request_count": 3,
    "total_latency_ms": 4120
  },
  "ground_truth_image_base64": "<only_populated_by_sender_gateway_at_final_reveal>"
}
```

---

## 三、公平性硬边界约定

1. **原图零泄漏**：接收端任何模块（`receiver/*`）绝对不允许 import `sender/*` 或读取原图磁盘路径。
2. **字节全计量**：`10KB = 10,240 Bytes`；初始缩略图、每轮局部图及请求/响应必要坐标元数据均计入视觉预算。
3. **评测解耦**：RQ1–RQ5 统一使用标准文本题跑 Group A/B/C/D，确保视觉算法横向可比；RQ6 专测 Group D-Text vs D-Voice；严禁在测试集图片上人工写死坐标调参。
