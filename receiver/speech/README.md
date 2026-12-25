# Speech Engine（二号位专属领地）

- **职责**：封装后端 ASR（Paraformer / Faster-Whisper / 豆包等）与流式 TTS（Edge-TTS / 火山 / 阿里云 + 浏览器兜底）；维护电子实验室/设备铭牌/工业控制面板工控术语热词表；实现数值与型号口语规范化（如 `12.36V` → “十二点三六伏”、`STM32F103` 逐字朗读）。
