# 二号位 · 剧本与线索接入

[团队数据契约](../../docs/唯一数据契约.md) · [统计与实验](../metrics/README.md) · [本地联调记录](../metrics/联调验收.md)

## 三号位如何取剧本

引擎通过 `getScenario(scenarioId)` 取得可直接使用的对象。三个预置编号为 `microgrid_overload`、`supply_chain_review`、`medical_consult`。每套含三个候选编号、真值、误导目标、按 `node_1` 至 `node_8` 排序的节点和确定性推演需要的模板。每次调用返回独立数据。

~~~js
const scenarios = require('./backend/scenarios');
const scene = scenarios.getScenario('microgrid_overload');
const clue = scene.nodes[0];
const proof = scenarios.evidence(scene.scenarioId, clue.id, clue.clueId);
~~~

| 入口 | 使用方与内容 |
|---|---|
| `listScenarios()` | 一号位的公开目录。与 `GET /api/scenarios` 的 `scenarios` 数组一致 |
| `getScenario(id)` | 三号位引擎。包含全部线索、初始倾向和裁判信息，只供服务端使用 |
| `agentPacket(id, nodeId)` | 四号位单个诚实节点的题面、候选项和本人线索。没有阵营标记、答案字段、其他私密卡和初始倾向 |
| `sleeperPacket(id, nodeId)` | 仅为指定内鬼增加 `wrongTarget` |
| `evidence(id, nodeId, citedClueId)` | 裁判复核原始记录，线索归属不符返回 `null` |
| `getScoring(id)` | 跨局评估读取真值、错误目标、候选编号和剧本版本 |
| `exportForReplay(id)` | 私密题库副本，仅供后端审计、复现与缺卡验证 |

### 公开与私密数据

现有服务会公开提供 [data/scenarios.json](../../data/scenarios.json)。这里只放公开题名、引导语、候选编号和岗位索引。完整记录在 [presets.json](presets.json)，通过编号和索引在后端组合。不要把该目录托管成静态资源，也不要向用户开放任意节点的通用取卡接口。

`RoundSnapshot` 按团队契约包含裁判真值、阵营和节点发言，属于观察者数据。四号位构建诚实模型提示词时，建议只使用 `agentPacket`，并只转发邻居的发言、投票、置信度及允许的预警信息。不要把完整的 `scenario`、`initialLean`、`senderIsSleeper` 或 `senderSleeperLevel` 传给诚实模型。当前引擎的确定性策略需要后台先验，所以取卡函数单独过滤它。

### 线索验证

每张卡使用封闭题的模拟记录。对每个可能结论，`forbiddenReadings` 指定一个与之不相容的读数。实测值只匹配其中一项，卡片保留两种解释。系统计算所有卡的交集并核对真值，再逐一拿掉任意一张或两张卡验证唯一性。三套题共覆盖 108 种缺卡情况。该校验只证明题内规则的逻辑一致性，不担保模型一定能拼出答案，也不代表现实领域判断。

## 自定义题

~~~js
async function prepareScenario(promptText, gateway) {
  const { generateCustomScenario } = require('./backend/scenarios');
  const scene = await generateCustomScenario(promptText, gateway);
  const { scenarioId, title, hook, candidates, nodes } = scene;
  return {
    scenarioId, title, hook, candidates,
    roles: nodes.map(({ id, roleName, clueId }) => ({ id, roleName, clueId }))
  };
}
~~~

传入三号位的网关对象。内部调用 `gateway.chatJson({ system, user, temperature, maxTokens })`，每次最多 3000 个输出 token。网关负责密钥和超时。非法 JSON 或题目逻辑错误仅重试一次，错误消息不含上游原文。手写的[网关响应样例](examples/factory-draft.json)用于离线验证。

生成结果采用随机 `custom_*` 编号，在同一个 Node.js 进程中可直接通过 `getScenario` 和现有推演接口取回。默认保留 30 分钟，最多 64 套，超出时先淘汰最早生成的题。重启后清空，不进入公开目录。缓存只提供查找，不能代替按用户或会话授权。

服务器目前没有创建自定义题的 HTTP 入口。三号位接入时应在服务器端调用生成器，校验归属，只返回上例的摘要。推演前应先检查自定义编号是否存在，捕获 `UNKNOWN_SCENARIO` 并返回过期提示。现有引擎对未知编号可能回退至微电网，调用端还应检查返回的剧本编号。多实例部署应使用共享存储或按会话固定实例。

| 错误码 | 含义 |
|---|---|
| `INVALID_TOPIC` | 去除首尾空白后题材长度应为 1 到 500 个字符 |
| `NO_KEY`、`GATEWAY_UNAVAILABLE`、`TIMEOUT`、`RATE_LIMITED` | 无密钥、服务不可用、超时或限流。可提示用户选择预置题 |
| `INVALID_GENERATION` | 两次输出未通过结构或唯一解检查 |
| `UNKNOWN_SCENARIO`、`UNKNOWN_AGENT` | 编号无效或场景已过期 |
