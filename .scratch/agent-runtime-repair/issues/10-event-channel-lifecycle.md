# 事件通道生命周期：SSE、轮询与 Watchdog

Type: grilling
Status: open
Blocked by: 05

## Question

决定前端观察 Agent Run 的事件通道契约，关闭 P0-10/P1-09/P1-10/P1-13：

- SSE 在 run 进入终态、`waiting_user`、`paused` 时是否关闭；`waiting_user` 是否继续占用连接，还是转为低频轮询/唤醒。
- 250ms DB 轮询是否改为 LISTEN/NOTIFY、1–2s 间隔或事件驱动；keep-alive 与游标回放如何实现。
- 客户端 `requestJson` 必须设置超时；EventSource 失败后是否重连并回到 SSE，而不是永久降级轮询。
- UI 是否需要 run 级 watchdog：多久无事件判定为“连接异常”，提供刷新/重连/取消，而不是无限转圈。
- 验收：终态后无空闲 SSE；等待中会话不拖垮连接池；断网恢复后 UI 能继续更新；卡死可被 UI 识别。

## Answer

<!-- 决议 + 通道状态机 + 超时/重连参数 -->
