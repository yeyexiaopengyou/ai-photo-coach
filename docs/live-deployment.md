# AegisNet Live 接入与部署

## 个人电脑

使用 Node.js 22 或更新版本，在仓库根目录运行 `node backend/server.js`，访问 [本机沙盘](http://127.0.0.1:3000/app/)。保存配置后重启进程。

1. 在用户主目录下创建 `.aegisnet`，Windows 通常为 `%USERPROFILE%\.aegisnet`。把专用于 AegisNet 的网关密钥单独一行写入 `api-key.txt`，不加引号、变量名或 Bearer 前缀。该文件为本地明文，请勿放在共享盘或同步文件夹中。
2. 在同一目录创建 `live.env`，只填写非秘密设置。下例适用于本机运行的 [Magpie 网关](https://usemagpie.ai/docs/integrate)。模型 ID 从 Magpie 已启用的模型列表中选取。若改为托管服务，提供方填 `openai_compatible` 并使用该服务商的 HTTPS 地址、模型 ID 和配套密钥。
3. 启动 Magpie，确认专用密钥只允许需要的模型，限制调用和金额。避免使用登录凭证、Cookie、管理员密钥或个人会话令牌。请核实提供方是否允许对外提供服务。

```dotenv
LLM_PROVIDER=magpie
LLM_BASE_URL=http://127.0.0.1:3425/v1
LLM_MODEL=workbuddy-ai/deepseek-v4.1-flash
LLM_MAX_CONCURRENCY=5
LIVE_MAX_GAMES=2
LIVE_STARTS_PER_MINUTE=6
LLM_TIMEOUT_MS=20000
```

模型配置按整组选择。进程中的供应商配置优先，其次是主目录中的个人配置，最后才考虑旧版 `backend/.env` 或根目录 `.env`。不要混用多组配置。缺少地址、模型或密钥时保持免费图引擎。若使用官方厂商变量，可单独配置 `DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`DASHSCOPE_API_KEY` 或 `GEMINI_API_KEY`，同时移除通用配置组。

## 部署一个公网实例

使用仓库根目录的 Dockerfile 构建，或直接用 Node.js 22+ 运行 `node backend/server.js`。无需安装 npm 依赖。容器以普通用户运行。将公共 HTTPS 域名转发到平台分配的 `PORT`，默认端口 3000。前端和 API 使用同一域名，仅对外开放 HTTPS。不要直接公开个人电脑上的 Magpie 端口。

在云平台的**运行时环境变量或 Secrets 面板**逐项配置。公网模式忽略电脑和仓库内的密钥文件。请勿复制个人配置目录、将密钥放入镜像、构建参数或前端变量。

| 变量 | 配置建议 |
|---|---|
| `AEGIS_PUBLIC`、`HOST` | `1` 和 `0.0.0.0`，Dockerfile 已设置。保留平台提供的 `PORT` |
| `LLM_PROVIDER` | 第三方兼容网关使用 `openai_compatible` |
| `LLM_BASE_URL` | 云服务器可访问、获准用于公网项目的 HTTPS 网关地址，保留所需路径如 `/v1`，不带查询参数或 `/chat/completions`。云端的 127.0.0.1 指向服务器本身 |
| `LLM_MODEL` | 云端网关公布的准确模型 ID |
| `LLM_API_KEY` | **秘密变量**，只用该网关签发的受限密钥 |
| `LIVE_ACCESS_CODE` | **独立秘密变量**，使用密码管理器生成 32 个随机字母或数字。允许 16–128 个可打印非空格 ASCII 字符。只向访客发这份访问码，泄漏后立即轮换 |
| `CORS_ORIGINS` | 同源可留空。反向代理应保留原始 Host，或填完整公网来源如 `https://demo.example.com`，多个来源用英文逗号分隔 |
| `LLM_MAX_CONCURRENCY` | 模型请求并发 1–64，默认 16。平台限额 5 时请填 5，提升至 32 后可先试 16 |
| `LIVE_MAX_GAMES`、`LIVE_STARTS_PER_MINUTE` | 默认同时 2 局、滚动 60 秒内 6 次付费开局，达到任意一项返回 429 和 Retry-After |
| `LLM_TIMEOUT_MS`、`LLM_COOLDOWN_MS` | 建议 20000 和 30000。认证或限额错误触发冷却，失败节点会降级 |

限流按单进程计算，重启会重置。初期使用一个副本，扩容前在统一入口设置全局限流。公网入口还应限制每个来源的请求频率并避免记录 Authorization 请求头。实际费用由提供方计量，请在对应的云端网关单独设置每日硬限额和告警，其他平台的个人额度不会自动生效。

## 上线核对

- `GET /api/health` 不发送推理请求。检查 `llmConfigured` 和 `accessRequired`。公网缺少独立访问码时禁用付费调用，回放和确定性推演仍可使用。
- 在 `/app/` 选择 Live，输入项目访问码。访问码只用于浏览器到本项目后端的 Authorization 头。错误访问码返回 401，来源不允许返回 403，容量已满返回 429。回放不需要访问码。
- `POST /api/simulate` 默认一次返回四轮 JSON。网页使用 `Accept: application/x-ndjson`，按行接收四个 `round` 和一个 `complete`，忽略心跳空行。终局附带对比图表。关闭反向代理的响应缓冲及自动缓存，流式连接读超时建议至少 60 秒。中途断开会取消未完成请求，已经发送的调用仍可能计费。
- 只有本局 `meta.mode=live_llm` 才表示模型调用全部成功。若为 `mixed`，查看 `fallbackReason`。若为 `deterministic_fallback`，本局由图引擎完成。请同时检查浏览器页面和战报来源。
