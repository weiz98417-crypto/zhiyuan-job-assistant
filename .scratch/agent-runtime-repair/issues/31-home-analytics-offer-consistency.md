# 首页与数据分析 Offer 口径不一致（F26）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：首页指标/THE JOURNEY 改为「Offer 记录」，当记录数包含未推进到「已获 Offer」的投递时，两处都给出差异说明；/analytics 当前阶段分布注明独立 Offer 记录不计入本表。回归 2 例；fixture（offers=1、applications 无 offer 阶段）浏览器实测两页口径说明可见。

## Question

首页「THE JOURNEY / 本周进展」显示 Offer 1；/analytics「当前阶段分布 / 收到 Offer」均为 0，用户会认为数据自相矛盾。

## 证据

首页数 `offers` 表记录，分析页按 `applications` 当前阶段统计；本次只建了 offer 记录、未把投递推进到「已获 Offer」。两页都没说明口径差异。findings.md F26。

## 影响

同屏口径不一致，数据可信度受损。

## 建议 / 验收

统一口径，或在首页标注「Offer 记录数（含未推进阶段）」；回归：同一环境下两页口径一致或差异有说明。
