# 二号位 · 统计接口与实验复现

[剧本接口](../scenarios/README.md) · [团队契约](../../docs/唯一数据契约.md) · [本地联调记录](联调验收.md)

## 逐轮接入

三号位引擎已自动调用 `computeRoundMetrics(nodes, groundTruth)`。该函数只返回快照约定的三个数值，四舍五入至三位小数。输入节点须保留全部 8 个席位并按编号排序。

| 字段 | 计算方式 |
|---|---|
| infectedRatio | 当前投错任一选项的诚实节点数除以全网节点数。投第三个候选项也计错 |
| honestAccuracy | 当前正确的诚实节点数除以全部诚实节点数。前两项均使用当轮快照，包括被隔离的诚实节点 |
| beliefEntropy | 未隔离节点的投票分布香农熵，单位为比特。无人有投票权时按团队引擎返回数值 0 |

~~~js
const { getScoring } = require('./backend/scenarios');
const { computeRoundMetrics, scoreRun } = require('./backend/metrics');

function readRun(rounds) {
  const config = getScoring(rounds[0].scenarioId);
  const first = computeRoundMetrics(rounds[0].nodes, config.groundTruth);
  const { rounds: checked, final } = scoreRun(rounds, config);
  return { first, checked, final };
}
~~~

逐轮推送也可以为每一局单独调用 `createRunScorer(config)`。连续提交 1 至 4 轮，错误轮次可修正后重交。跨局评估只把唯一最高票为真值的局记为成功。平票和无人投票仍计入分母，分别标为 `tie` 和 `no_votes`。团队尚需统一不同界面的平票裁决。

## 本地复现

在团队仓库根目录使用 Node.js 22+ 执行，所有命令均不加载外部模型密钥。

~~~powershell
node --test
node backend/metrics/experiments/report.js --demo --check-plan
node backend/metrics/experiments/report.js --replays
node backend/metrics/experiments/report.js --demo --check-plan --json
~~~

- `--demo` 按 [plan.json](experiments/plan.json) 顺序调用团队图引擎，禁用 LLM。每对用同一剧本、初始连边、内鬼名单与段位，只切换防护模式。全连接 28 边、星型 7 边、小世界 17 边均按团队的拓扑函数校验。
- `--replays` 直接读取团队现有的 `data/sample-replays.json` 并逐轮复算，按剧本分组。回放不进入新增实验分母。
- `--example` 输出一对可导入的原始实验记录。把输入文件名放在第一个参数的位置，可直接核算该文件。原始记录、聚合结果和团队回放各自有独立包裹结构。
- `--json` 输出完整台账、分组和配对结果。模拟模式另含 P07 的图表数据。失败局、配对差异和计划不匹配会使进程以非零状态退出。完整报告可按需重算，不改动回放库。

## 对接实验引擎与工作台

~~~js
const { collectPlan, auditPlan } = require('./backend/metrics/experiments/collect');
const { aggregateExperiments, chartsForPair } = require('./backend/metrics');
const { getScoring } = require('./backend/scenarios');

async function evaluate(runExperiment, onRun) {
  const data = await collectPlan(runExperiment, { onRun });
  const report = aggregateExperiments(data.runs, getScoring(data.scenarioId));
  return { report, differences: auditPlan(report) };
}
~~~

- `runExperiment(config, task)` 的首参可直接传给 `runSimulation` 或 `POST /api/simulate`。第二个参数包含计划编号。可选的 `onRun` 逐局接收独立副本，以便保存输入。保存失败会停止批次。
- 在工作台中，`cfg.mode` 表示 live 或 replay。向后端发送请求时，传入 `mode: cfg.defenseMode`、`scenarioId`、`topologyType`、`sleeperIds` 和 `sleeperLevel`。后端防护模式必须是 `unprotected` 或 `aegis_immune`。
- 采集只读取主结果 `rounds`。响应中的 `baselineRounds` 有可能来自回放或模拟，不能登记成第二次实时推演。要做真实模型对照，分别请求两个防护模式，并随每次结果提供不含密钥的 `modelConfig` 标识。可另传 `degradedRounds` 记录部分降级。引擎 `usedLiveLlm` 及接口 `meta.mode` 只表明该局的来源，不能证明所有轮次都调用成功。
- 每局核对剧本、拓扑、防护模式、内鬼名单与段位，防止把降级到其他配置的结果计入计划。任务、版本和 runId 也通过 `auditPlan` 核对。技术失败单列，回放单列，实时与模拟分组独立。
- `chartsForPair(report, 'P07', 'simulation')` 生成可交给 `AegisCharts.update` 的对象。两条曲线取该对实验的原始快照值。容错柱取同一来源、模型、拓扑的完整配对中，单内鬼 Lv.2 和双内鬼 Lv.3 的末轮诚实准确率均值。缺少对应组时拒绝编造数值。`groups[].consensusAccuracy` 则是多局判对的局数占比，两者需要分别标注。
