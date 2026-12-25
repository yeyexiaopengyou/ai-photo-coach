# LastPixel 系统架构与零交叉依赖拓扑

## 一、五模块协作数据流与通信拓扑

所有跨角色调用均经由 **三号位** 维护的 `communication/` 主网关按 `docs/INTERFACES.md` 唯一契约中转，实现**零交叉依赖**与**物理隔离**。

```mermaid
flowchart LR
    subgraph FE["前端工作区 (frontend/)"]
        P1["一号位 · 主控与语音前端<br/>Live Demo / Explorer / Benchmark<br/>MediaRecorder + VAD + Barge-in<br/>三模式交互 · 回放卡 · 文本退化"]
        P5["五号位 · 画布视觉与动效<br/>pixel-canvas.js 局部锐化拼图<br/>声波纹动效 · 三图揭晓 · 5张图表"]
        P1 <-->|挂载渲染与画布回调| P5
    end

    subgraph P3["三号位 · 唯一契约与物理隔离边界"]
        GW["communication/ 主网关<br/>FastAPI + WebSocket · 状态与音频路由<br/>10KB = 10,240B 精确账本 · 超预算硬拒绝<br/>(语音流量独立记账 · API 降级兜底)"]
        SD["sender/ 原图物理隔离仓<br/>4K 原始高清图仅存于此 · 严禁接收端直读<br/>1.2KB 缩略图 · 定字节编码 · Group A 二分压图"]
        GW <-->|ROI 裁剪 / 缩略图| SD
    end

    subgraph RX["接收端智能区 (receiver/)"]
        P2["二号位 · 语音与评测体系<br/>receiver/speech/ ASR & 流式TTS<br/>工控热词表 · 数值口语规范化<br/>20图/60题 + audio_samples + RQ6"]
        P4["四号位 · 感知决策与记忆<br/>三类语音意图路由 · 主动澄清<br/>VLM/OCR 定位读数 · 诚实拒答<br/>多轮空间指代 · 视觉记忆缓存"]
    end

    P1 -->|音频 / 框选 / WS事件| GW
    GW -->|字幕 / 切片 / TTS流| P1
    GW <-->|音频转写 ASR / 文案合成 TTS| P2
    GW <-->|转写文本+切片 / ROI请求+文案| P4
```

---

## 二、核心负载均衡与红线设计

1. **数据与语音天然同源（二号位闭环）**：工控术语热词表（万用表、示波器、伏特、毫安等）和标准语音测试录音集 `datasets/audio_samples/` 与 `receiver/speech/` 同归二号位维护，一条龙测定 CER 与 TTFA 首包延迟。
2. **避免核心推理位过载（四号位聚焦）**：四号位只接收干净的转写文本（及可选空间点击提示），只输出结构化 ROI 决策和口语播报文案，聚焦于“10KB 内框准读对 + 连续问答视觉记忆复用”。
3. **三号位守死物理红线**：所有前端事件、音频流转发、`10,240 Bytes` 精确扣减与原始高清图隔离全部收敛在 `communication/` 与 `sender/`，从架构上杜绝“接收端偷看原图”或“超预算未拦截”两类硬伤。
4. **全链路答辩降级兜底**：
   - 无麦克风或赛场嘈杂时：一号位前端一键切换文本输入；
   - 云端 TTS 超时：自动回退浏览器原生 `SpeechSynthesis`；
   - 极端断网环境：一键切换三号位预置的 `datasets/sample-replays.json` 离线演示包。
