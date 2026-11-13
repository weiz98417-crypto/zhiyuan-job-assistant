# 批准后失败无用户可见回执（F10）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：失败终态把用户可读摘要与 retryability 写进 `run_gate` 卡（引擎 finalize 落库 + `run.status_changed` 事件携带 + 客户端终态对账），卡片显示「已批准 · 执行失败」；`retry`/`replan` 给「重试」（原样重提最近用户输入），`never`/`wait_user` 只提示先核对。回归 4 例 + 浏览器实测两种状态（never 无按钮 / retry 有按钮，无「正在继续」残留）。

## Question

运行 `failed` 后，聊天列停在「已批准 · 正在继续」，没有失败说明或重试入口；失败摘要只在 `error_json`。

## 证据

findings.md F10（与 F17 同源但针对「审批通过后」的路径）。

## 影响

用户批准后失败看不到原因，卡在「正在继续」假象。

## 建议 / 验收

批准后失败时投影失败原因 + 重试入口；回归：gate 批准后失败可见可读回执。
