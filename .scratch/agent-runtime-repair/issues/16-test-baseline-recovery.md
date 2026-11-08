# 测试基线恢复：45441 全量套件与 11 个真实契约失败

Type: task
Status: open
Blocked by: 01, 02

## Question

在测试环境和工作区基线就绪后，恢复可重复的全量测试基线：

- 用 45441 fixture 重跑全量 Vitest，确认 141 个环境阻断是否清零；记录通过/失败/跳过/退出码。
- 处理 11 个真实失败：
  - `durable-collaboration-runtime`（4，handoff 白名单）
  - `lifecycle-positioning-delivery`（5，失败回复缺失）
  - `server-agent-model-read-tools`（1，`evaluate_jd` 契约）
  - `production-incident-eval-manifest`（1，测试标记漂移）
- 区分“代码回归”和“测试契约需要更新”；每个失败给出归属 ticket（15、18 或本票）。
- 建立发布门禁：全量 Vitest 0 failed、退出码 0；全量耗时与资源记录。
- 输出：`.scratch/agent-runtime-repair/research/test-baseline.md`。

## Answer

<!-- 完成时填写：全量数字、11 个失败归属、发布门禁命令 -->
