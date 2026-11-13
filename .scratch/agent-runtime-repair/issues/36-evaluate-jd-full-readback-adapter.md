# evaluate_jd_full 无读回适配器，中断即失败不可自愈（F9）

Type: task
Status: open
Blocked by: 无

## Question

`evaluate_jd_full` 工具中断时进入 `reconciling`，`userSafeSummary=没有可安全执行的自动读回适配器`；按既定「unknown→fail」策略只会失败，不能自愈。报告类写入本可读回核对（reports 表按 source_hash 查得到）。

## 证据

findings.md F9。

## 影响

JD 评估在中断后无法恢复，用户需重跑。

## 建议 / 验收

补 `evaluate_jd_full` 的读回适配器（按 `reports.source_hash` 查回）；回归：中断后能读回校验、恢复而非失败。
