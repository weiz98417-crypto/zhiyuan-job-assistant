# 测试基线恢复：45441 全量套件与 11 个真实契约失败

Type: task
Status: resolved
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

交付：[research/test-baseline.md](../research/test-baseline.md) + [vitest-baseline-ticket16.txt](../research/vitest-baseline-ticket16.txt) + [失败根因研究](../research/test-baseline-failures.md)。

- **全量基线（2026-11-09）**：1 失败文件 / 2 失败测试 / 2881 通过 / 333 跳过（437 文件 / 3216 测试），exit 1，146s。141 环境阻断票 01 已清零。
- **11 原始失败处置**：lifecycle×5（测试契约更新，适配票07 失败受众边界）✅；evaluate_jd×1（源码回归，evaluate-jd.ts 只读化改调 evaluateJobDescription）✅；manifest×1（2 漂移 testIds 更新）✅；handoff custom/default×2（票15）✅；handoff default_readonly/default_empty×2 → **票19**（受限-scope 引擎重放）。
- **额外修复 fix24 回归×2**：票15 最小权限交集暴露 OFFER_TOOL_NAMES 缺 get_application_context（合同必需）→ offer agent 声明该工具，fix24 全 13 通过。
- **净结果**：真实失败 11 → 2（仅余票19 handoff）。tsc/eslint/build:worker 干净。
- **发布门禁**：`npx vitest run` 目标 0 failed + exit 0；当前 exit 1 仅因票19 的 2 个 handoff，全绿待票19。333 跳过为 opt-in 门控（专用 DB/Redis/key）。
