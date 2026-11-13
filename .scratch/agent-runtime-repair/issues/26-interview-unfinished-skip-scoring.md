# 追问中途结束：当前题及追问全部不评分，复盘均分失真（F19）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：`buildInterviewSummary` 计算 `unscored = answers - scored`，未评分题 >0 时显式披露「其中 N 道未评分（中途结束或评分服务不可用），未计入平均分」。回归 2 例（中途结束披露 / 全评分对照）red→green。

## Question

中途结束面试时，当前未答完的题（及其追问）全部不评分，但复盘仍把它们计入轮次并给出平均分，用户无从知道有题没被评分。

## 证据

- `answers[0]` 有 score/feedback/rubric；`answers[1]`（中途结束）score=null、feedback=null、无 rubric，其 2 条 followups 的 score 也全 null（DB 实证）。
- 根因：finish/cancel 分支 [interview-analysis-service.ts:631-641](file:///C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered/src/lib/server/interview-analysis-service.ts#L631) 直接 `session.answers.push({...})`，不调用 `scoreSessionAnswer`；正常作答分支（同文件 879-894）才评分。findings.md F19。

## 影响

复盘「平均分」只基于已评分题；页面显示「4 轮 / 扎实 · 3/4」与实际不符，失真且误导。

## 建议 / 验收

finish 分支复用同一评分入口，或在 summary 显式标注「第 N 题未评分（中途结束）」；回归：中途结束 → 未答完题标注未评分，均分口径一致。
