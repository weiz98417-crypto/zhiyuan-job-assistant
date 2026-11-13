# 定位 UI 收尾：步骤4「保存画像」按钮 + 步骤9 触发入口 + 会话1浏览器验收

Type: task
Status: resolved
Blocked by: 无（已浏览器实测）

> **更新（2026-11-13）**：两处 UI 已在浏览器实测通过（MCP 重连后）。
> - 步骤4：新会话跑定位→请求「保存前来源审阅」→**「保存画像」按钮出现**→点击→页面显示「定位假设已保存…原始来源已独立读回」；DB 核实 `profiles` history 1→2、新增 `positioningConfirmationHash`、`positioningSourceEvidence` 数组、`profile_signals(dingwei)` 1 条。
> - 步骤9：会话1（历史定位、无 scene）→**「恢复历史定位」按钮出现**→点击→DB 核实 `sessions[1].agent_state_json.careerPositioningScene` 建立于首个用户 turn（`startAfterContent=帮我做自我定位`）。handoff 写入由上面步骤4 的同一机制验证。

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
