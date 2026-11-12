# 定位 UI 收尾：步骤4「保存画像」按钮 + 步骤9 触发入口 + 会话1浏览器验收

Type: task
Status: open
Blocked by: 浏览器 MCP 断开（本轮无法做 UI 实测）

## 背景

票22 的 9 个步骤，其**后端逻辑/服务/API/测试**均已落地并提交（见 [票22](22-positioning-write-governance-grilling.md)「实施进展」）。仅剩两块**纯前端可点击入口 + 浏览器验收**未做，因本会话浏览器 MCP 断开、无法按项目规则「UI 改动须浏览器实测后才算完成」，故未落地未验证 UI。

## 待办 1：步骤4 定位卡「保存画像」按钮（Q24 / Q27 / Q29）

- 现状：确认只走文本（`isCareerPositioningConfirmation`，步骤6 已放宽）；定位审阅存于 assistant 消息的 `toolResult.careerPositioningReview`，前端无卡片渲染。
- 目标：在 agent 消息渲染层，为带 `careerPositioningReview` 的 assistant 消息渲染「保存画像」按钮，点击即发确认（如 `onSend("确认保存")`），走既有确认→profile_update 交接→写入+读回。**不开第二道审批门**（Q29）。
- 落点：`assistant-ui/AgentToolCards.tsx` 分发器 + 一个新卡片组件；或 `AgentThreadMessages` 对 assistant 消息 toolResult 做条件渲染。需处理「已保存后不再显示」。
- 验收：浏览器实测——定位产出审阅卡→点「保存画像」→画像写入并读回展示；`forbidden`/`noProfileWrite` 下按钮不写。

## 待办 2：步骤9 前端触发入口 + 会话1浏览器验收（Q28）

- 现状：`POST /api/profile/positioning/recover`（body `{conversationId, boundaryTurnId?}`）已就绪并有 HTTP 测试；`establishHistoricalPositioningScene` 已实现（建立场次边界+重放，受边界约束、幂等）。
- 目标：在 /profile 或 agent 加一个「恢复历史定位」按钮调用该 API；随后正常确认→交接写入。
- **会话1 验收**：本库会话1（title「帮我做自我定位」，当前无 `careerPositioningScene`、含历史定位消息）→ 点恢复 → 建立边界 → 重放定位消息 → 确认 → 交接写入画像 → 读回。重放不得带入面试语料。

## 环境

web `127.0.0.1:3200`、worker（build/agent-worker.mjs）、fixture PG `127.0.0.1:45441/e2e_lifecycle`；浏览器 MCP 恢复后即可开工。

## 门禁

tsc 仅 2 既有错误、eslint 0 error、定向/组件测试红→绿带对照；UI 须浏览器实测后收口。
