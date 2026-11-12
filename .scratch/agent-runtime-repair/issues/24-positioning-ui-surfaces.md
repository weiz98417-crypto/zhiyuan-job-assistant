# 定位 UI 收尾：步骤4「保存画像」按钮 + 步骤9 触发入口 + 会话1浏览器验收

Type: task
Status: in_progress（UI 组件与接线完成 + 组件测试；仅剩浏览器实测/会话1验收，MCP 断开）
Blocked by: 浏览器 MCP 断开（组件测试已过，缺浏览器实测）

> **更新（2026-11-12）**：两处 UI 已实现并接入 agent 页，组件测试通过（17 例）；**唯一剩余是浏览器实测 + 会话1 验收**，因浏览器 MCP 断开无法执行。tsc 仅 2 既有错误、eslint 0 error。

## 背景

票22 的 9 个步骤，其**后端逻辑/服务/API/测试**均已落地并提交（见 [票22](22-positioning-write-governance-grilling.md)「实施进展」）。仅剩两块**纯前端可点击入口 + 浏览器验收**未做，因本会话浏览器 MCP 断开、无法按项目规则「UI 改动须浏览器实测后才算完成」，故未落地未验证 UI。

## 待办 1：步骤4 定位卡「保存画像」按钮（Q24 / Q27 / Q29）

- 现状：**已实现** `PositioningSaveBanner`（`AgentRunToolbar.tsx`），agent 页在最新 assistant 消息带 `toolResult.careerPositioningReview` 时显示「定位结果待保存 [保存画像]」，点击发「确认保存」走既有确认→交接；可关闭（`positioningSaveDismissed`）。组件测试 2 例。
- 剩余：浏览器实测（保存路径、forbidden 不写）。

## 待办 2：步骤9 前端触发入口 + 会话1浏览器验收（Q28）

- 现状：**已实现** `PositioningRecoverButton`（fetch `POST /api/profile/positioning/recover`），agent 页在定位/转型标题会话下渲染「恢复历史定位」；成功 reload 载入新场次。组件测试 2 例（成功回调/失败报错）。
- 剩余：**会话1 浏览器验收**（点恢复→建立边界→重放→确认→交接写入→读回）。

## 环境

web `127.0.0.1:3200`、worker（build/agent-worker.mjs）、fixture PG `127.0.0.1:45441/e2e_lifecycle`；浏览器 MCP 恢复后即可开工。

## 门禁

tsc 仅 2 既有错误、eslint 0 error、定向/组件测试红→绿带对照；UI 须浏览器实测后收口。
