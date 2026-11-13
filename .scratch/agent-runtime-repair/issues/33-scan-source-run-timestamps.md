# 扫描来源运行 started_at == finished_at，超时耗时不可审计（F11）

Type: task
Status: open
Blocked by: 无

## Question

`scan_source_runs.started_at` 与 `finished_at` 相同，来源超时的实际耗时无法审计/统计。

## 证据

findings.md F11（/discover 实测：company_portal 14 failed 来源超时 20000ms、job_board 180000ms，但两时间戳相等）。

## 影响

失败来源的耗时/超时无法核对，排障与阈值调优缺数据。

## 建议 / 验收

完成时正确写入 `finished_at`（或单独记录耗时）；回归：超时来源可读到非零耗时。
