# Decision Engine（四号位专属领地）

- **职责**：解析 ASR 转写文本（及可选空间点击提示），路由三类语音意图（视觉问答 / 空间指代与协同确认 / 系统控制）；在有限字节预算内决策 `Where to Look / How Clearly / When to Stop`；实现证据不足诚实拒答与预算耗尽时申请追加预算。
