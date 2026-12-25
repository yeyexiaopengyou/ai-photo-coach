# Communication Gateway（三号位专属领地）

- **职责**：FastAPI + WebSocket 主网关，负责精确到 1 字节的 `10KB = 10,240 Bytes` 扣费账本、超预算硬拒绝、视觉切片缓存、音频/状态路由，以及外部 VLM / ASR / TTS 环境变量密钥读取与超时降级兜底。
- **唯一契约**：所有跨模块数据交互严格遵守 `docs/INTERFACES.md`。
