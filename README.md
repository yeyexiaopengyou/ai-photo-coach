# LastPixel —— 如果整个世界只能传输 10KB

> **What Deserves to Be Seen?**  
> **neXus AI 竞赛 · Track 04 语音与多模态（Voice & Multimodal）**

当通信条件极度受限（例如一张 8MB 的 4K 高清图总共只允许传输 **10KB = 10,240 Bytes** 视觉数据）时，传统整图压缩会让所有文字、仪表读数与关键特征模糊不清。

**LastPixel** 将有限通信资源的分配权交给 AI 与人机语音协同闭环：通过 **自然语音提问（ASR）→ 口语意图路由 → 多轮受限主动视觉探索（Where to Look / How Clearly / When to Stop）→ 主动语音澄清与随时打断（Barge-in）→ 结构化语音播报（TTS）与可核验视觉证据**，实现任务驱动的声-视多模态主动感知。

---

## 核心特性

- **10KB 严格物理红线**：发送端（`sender/`）与接收端（`receiver/`）物理隔离，原始高清图严禁被接收端直读；主网关（`communication/`）精确到 **1 字节** 扣减 `10,240 Bytes` 账本，超预算硬拒绝。
- **全链路语音多模态交互**：支持麦克风采音、VAD 静音自动结束、工控专业术语热词转写、多目标歧义主动语音澄清、流式 TTS 口语规范化播报（如 `12.36V` → “十二点三六伏”）及 Barge-in 随时打断；支持无麦/嘈杂环境一键退化文本输入。
- **三种控制模式无缝切换**：
  - **Autonomous（AI 自主模式）**：语音提问后全自动多轮定位、高清局部请求与语音汇报。
  - **Copilot（人机协同模式）**：支持“语音 + 点击空间指代”、AI 推荐虚线框确认、随时语音/手动接管与归还控制权。
  - **Manual（人类手动模式）**：手动框选与编码质量调节，建立人类决策实验基准。
- **左右分屏实时对比 & 终局三图揭晓**：左侧展示传统 10KB 整图压缩基线，右侧动态渲染局部渐进锐化拼图画布（Foveated Canvas）；任务结束并排揭晓 `Ground Truth`、`Acquired View` 与 `Visual Evidence`。
- **严谨实验评测体系**：内置 Group A/B/C/D（RQ1–RQ5）及 Group D-Text vs D-Voice（RQ6）自动化评测脚本。

---

## 目录结构与五人专属代码领地

为实现**目录物理隔离、契约先行、并行零阻塞**，全仓严格按五人职责划分专属代码领地：

```text
LastPixel/
├── README.md
├── .env.example                     # 环境变量模板（严禁提交真实 .env 密钥）
├── requirements.txt
├── docs/
│   ├── PROJECT.md                   # 项目立项与开发说明（语音与多模态版）
│   ├── ARCHITECTURE.md              # 五模块零交叉依赖拓扑与双阶段架构
│   ├── INTERFACES.md                # 【三号位维护】五大唯一 JSON 接口契约与公平性硬边界
│   └── TASKS.md                     # 五人 1:1 分工领地、里程碑排期与 AI 编程防冲突护栏
├── sender/                          # 【三号位专属】原图物理隔离仓、缩略图与定字节 ROI 裁剪编码
├── communication/                   # 【三号位专属】FastAPI + WebSocket 主网关、10,240B 账本与路由
├── receiver/
│   ├── speech/                      # 【二号位专属】ASR / 流式 TTS、工控热词表、数值口语规范化
│   ├── perception/                  # 【四号位专属】VLM / OCR 视觉定位、局部读数与置信度评估
│   ├── decision/                    # 【四号位专属】三类语音意图路由、多轮预算决策与诚实拒答
│   └── memory/                      # 【四号位专属】多轮空间指代视觉记忆缓存与口语播报文案生成
├── frontend/
│   ├── index.html                   # 【一号位专属】Web 主工作台（Live Demo / Explorer / Benchmark）
│   ├── app.js                       # 【一号位专属】三模式交互状态机与网关通信控制
│   ├── voice-controller.js          # 【一号位专属】MediaRecorder 采音、VAD、TTS 播放与 Barge-in
│   ├── replay-card.js               # 【一号位专属】单局探索轨迹与语音对话回放归档卡
│   ├── styles.css                   # 【五号位专属】全站统一视觉设计规范
│   ├── pixel-canvas.js              # 【五号位专属】左右分屏画布与局部雷达锐化拼图动效
│   ├── charts.js                    # 【五号位专属】声波纹动效与 5 张实验评测曲线图表
│   └── assets/                      # 【五号位专属】静态视觉素材
├── benchmark/                       # 【二号位专属】RQ1–RQ6 自动化评测与统计脚本
├── datasets/
│   ├── sample-replays.json          # 【三号位专属】离线演示兜底数据包
│   ├── images/                      # 【二号位专属】实验室 / 设备铭牌 / 控制面板高清测试图集
│   └── audio_samples/               # 【二号位专属】标准语音提问录音集
├── tests/                           # 单元与契约校验测试
└── configs/                         # 公共运行配置
```

---

## 分支规划

| 分支名称 | 用途与主要负责人 |
| :--- | :--- |
| `main` | 稳定可演示版本（受保护，仅合并通过验收的版本） |
| `dev` | 团队日常集成与联调主分支 |
| `feature/pos1-workbench` | **一号位**：Web 主工作台、三模式交互流与前端语音控制器 |
| `feature/pos2-speech-bench` | **二号位**：ASR/TTS 语音引擎、多模态数据集与 RQ1–RQ6 自动评测 |
| `feature/pos3-gateway-sender` | **三号位**：Sender 图像编码、10KB 预算通信网关与唯一契约 |
| `feature/pos4-agent-core` | **四号位**：VLM/OCR 感知、多轮预算决策、语音意图路由与记忆 |
| `feature/pos5-canvas-visual` | **五号位**：全站视觉规范、高清渐进拼图画布、声波纹与实验图表 |

---

## 全员通用 AI 编程防冲突护栏（开工前必贴）

每次使用 AI 编程工具（Antigravity / Codex / Claude Code）编写代码前，**必须先粘贴以下约束**：

> “请严格按照 `docs/INTERFACES.md` 定义的 JSON 结构读写数据，本次任务只允许修改我负责的 `[填写你的专属目录或文件]`，严禁改动其他队友目录；接收端代码严禁读取 `sender/` 下的原始高清图路径或像素；所有 VLM / ASR / TTS API Key 仅通过后端 `.env` 环境变量读取，绝不写进前端代码或提交至 Git 仓库。”
