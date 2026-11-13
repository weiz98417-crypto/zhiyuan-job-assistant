# 面试自然语言「结束并复盘」不被识别，且被当作答案记入（F18）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：`requestsInterviewFinish` 按分句识别「结束/复盘」指令（同分句否定排除），接入 `classifyInterviewControl`（锚定短语之后、返回 undefined 之前）。回归 4 例：自然语言结束识别 / 锚定保留 / 否定不误判 / 答案内容里出现「复盘/结束」不误判（对照），red→green 带对照。

## Question

用户发「先不细算数字了……请直接结束本场模拟，给我一次完整复盘：评分、每题亮点与短板、以及转录原文。」→ 教练没有结束，反而继续出 `q_tech_0_2_followup_2`；这句话被写进 `answers[1].followups[0].answer`（DB 实证）。改发单词「复盘」才正常结束。

## 证据

- finish 判定是全串锚定的固定短语表（[engine.ts:17](file:///C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered/src/lib/agent/interview/engine.ts#L17)：`结束|复盘|总结|finish|recap|summary` 等），任何带上下文的自然语言都不匹配 → 落普通答案分支。findings.md F18。

## 影响

用户以为已结束、实际仍被追问；元请求污染答案语料（后续评分/故事册会当作回答证据）。

## 建议 / 验收

finish 意图改为「句内含结束/复盘语义且非否定」而非全串锚定；回归：自然语言结束句 → 正常结束且不记入答案。
