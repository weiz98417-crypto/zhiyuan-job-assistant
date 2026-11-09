# 事件通道生命周期：SSE、轮询与 Watchdog

Type: grilling
Status: resolved
Blocked by: 05（已解除）

## Question

决定前端观察 Agent Run 的事件通道契约，关闭 P0-10/P1-09/P1-10/P1-13：

- SSE 在 run 进入终态、`waiting_user`、`paused` 时是否关闭；`waiting_user` 是否继续占用连接，还是转为低频轮询/唤醒。
- 250ms DB 轮询是否改为 LISTEN/NOTIFY、1–2s 间隔或事件驱动；keep-alive 与游标回放如何实现。
- 客户端 `requestJson` 必须设置超时；EventSource 失败后是否重连并回到 SSE，而不是永久降级轮询。
- UI 是否需要 run 级 watchdog：多久无事件判定为“连接异常”，提供刷新/重连/取消，而不是无限转圈。
- 验收：终态后无空闲 SSE；等待中会话不拖垮连接池；断网恢复后 UI 能继续更新；卡死可被 UI 识别。

## Answer

2026-11-09 grilling 一轮，用户全部同意（Q1–Q6）。基于 [event-channel-current-state.md](../research/event-channel-current-state.md) 逐行核实事实。

- **Q1 服务端事件源**：进程级共享 LISTEN/NOTIFY fanout（web 进程一个专用 LISTEN 客户端，非每连接一个）；事件追加发 `agent_run_event` 通知，SSE 流收到通知即按游标增量读；2s backstop 轮询兜底 NOTIFY 丢失；15s 命名 `ping` 帧替代注释帧；**终态事件送达后服务端主动关流**。支持 `Last-Event-ID` 头（与 `?after=` 取大）。
- **Q2 等待态**：waiting_user/paused 状态事件送达后同样关流；客户端 idle 不重连；submitInput/resume 现有路径重建 observer，带保存游标无损续接。等待会话零连接占用。
- **Q3 客户端重连状态机**：onerror 按最后已知状态分流——终态→停止；waiting_user/paused→idle；其余→退避重连 SSE（1s/2s/4s，3 次）→1.5s 轮询兜底 + 每 30s 探测 SSE（恢复自动回 SSE）。hook 补接 onError。
- **Q4 超时**：requestJson 未显式传超时默认 15s；事件轮询 10s；覆盖 cancel/pause/resume/gate。
- **Q5 watchdog**：客户端 45s 无任何帧（含 ping）→静默自动重连 + 非阻塞提示；再 45s 无帧→错误条带「刷新/取消」。承载面：工具条上方内联条（票 11 可精化）。ping 与业务事件独立，长思考不误报。
- **Q6 effect 收敛**：observer effect 依赖改 runId + 粗粒度状态桶（streaming/waiting/paused）+ sessionId，notice 细节走 ref；artifacts/载荷更新不再拆建 EventSource。

验收：终态后无空闲 SSE；等待会话零连接；断网恢复自动回 SSE；45s 卡死可被 UI 识别并提供刷新/取消。

## 验证（2026-11-09）

- 新增 12 回归全绿：SSE 路由 6（终态/等待关流、游标越过终态重连关流、活跃流保持、Last-Event-ID、ping 帧）+ 客户端/fanout 6（等待 idle 零连接、终态停止重连、等待关流不重连、watchdog 45s/90s/ping 恢复、共享 LISTEN fanout、断线重 listen）。
- 旧契约适配 2：durable-run-client 降级测试改为「3 次退避重连后轮询兜底」；waiting-user 源码断言标记更新到 ref 版 effect。
- 受影响套件：hook/UI/路由 11 文件 87 测试 + facade/waiting/readiness 26 测试 + 真实 PG 链路（fix24 + ticket09）14 测试全绿。
- 门禁：tsc 0 错；eslint 无新增 error（hook 文件剩 1 个基线已有 ref-render error，HEAD:943 已存在）；build:worker + Next build 通过。
