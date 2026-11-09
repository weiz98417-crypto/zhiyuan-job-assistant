# 票 10 研究：事件通道生命周期现状（SSE / 轮询 / Watchdog）

日期：2026-11-09。研究代理盘点 + 主代理抽查核实（SSE 路由、客户端 observe、hook effect 均逐行确认）。

## 1. SSE 服务端（src/app/api/agent/runs/[id]/events/route.ts）

- 同一 GET 按 `Accept: text/event-stream` 分流（:27-29），否则 JSON 批 `?after=`（:30-32）。
- **纯 DB 轮询 250ms 硬编码**（:70）；不消费 LISTEN/NOTIFY（wake source 仅 worker 用）。
- keep-alive：无事件时每 250ms 发注释帧 `: cursor N`（:69），无独立心跳。
- **终态/waiting_user/paused 均不关流**：循环无 run 状态检查，只有客户端 abort/cancel 才停 → run 结束后每连接仍 4 次/秒空查 DB。
- 回放：帧带 `id: sequence`（:67），但只读 `?after=`（:18），**忽略 Last-Event-ID**。UserRunEventReader 游标回退重置、不前进抛错（run-event-projection.ts:30,58）。
- 读 DB 出错即 controller.error 终止（:71-74），无服务端重试。

## 2. 轮询路径

- JSON 模式即轮询端点；客户端 `pollDurableAgentRunEventsClient`（src/lib/agent/runtime/durable-run-client.ts:261-269）。
- 降级条件：EventSource 不存在或 SSE onerror（:323-343）。客户端轮询间隔默认 **1500ms**（:290）。
- 另有终态/waiting_user 后拉 transcript 的 8×250ms 重试（use-agent-conversation.tsx:554-566,611-629）。

## 3. 客户端通道（durable-run-client.ts:281-353）

- SSE onerror → close → **永久降级轮询，无重连无退避**（:339-343）。
- 轮询失败仅回调 onError（:310-315），而 hook **未传 onError**（use-agent-conversation.tsx:577-773）→ 错误静默。
- requestJson 超时可选（:355-363）：create/input/lookup 有 15s/15s/5s；**事件轮询与 cancel/pause/resume/gate 均无超时**（:188-269）。
- 游标闭包 + deliver 过滤排序去重（:292-300）；hook 另存 durableRunCursorsRef。
- **effect 依赖整个 activeRunNotice 对象**（use-agent-conversation.tsx:778）：status/artifacts 每次更新都拆流重建 EventSource。

## 4. UI watchdog

- **不存在**（全 src 无 watchdog/stall 逻辑）。卡死时 streaming=true 显示「纸鸢正在处理」+暂停/取消（AgentRunToolbar.tsx:60-104），无错误条/重连；worker 死掉 → 无限 spinner。handleResumeActiveRun 可手动拉快照（:841-870）但无自动触发。

## 5. waiting_user 语义

- SSE 不关流继续 250ms 空转；客户端 setStreaming(false) 但 observer 保持（waiting_user ∈ NON_TERMINAL，use-agent-conversation-helpers.ts:77-86）。
- 恢复：submitInput 置 queued + wake_at + `run.input_accepted` 事件 + pg_notify（postgres-agent-run-store.ts:813-832）——NOTIFY 只唤醒 worker；SSE 靠自身轮询看到新事件。
- 前端 setActiveRunNotice(submitted.run)（:1146）触发 effect 重建 observer，从 ref 游标续接；刷新/切会话从 listActiveDurableAgentRunsClient 恢复 notice + eventCursor（:494-527）。
- 注意：agent-terminal-run-toolbar.regression-1.test.ts 对 helpers 的 TERMINAL 集合做**源码文本断言**，改 helpers 需同步。

## 票 10 决策点

1. SSE 事件源：LISTEN/NOTIFY 进程级 fanout + 低频 backstop，还是保留 250ms 轮询（改间隔）；终态主动关流。
2. waiting_user/paused 挂流策略：关流+恢复重开（游标回放安全）vs 低频挂流。
3. 客户端重连状态机：退避重连 SSE、轮询兜底、终态/等待态不重连；补 onError。
4. requestJson 统一超时。
5. run 级 watchdog：服务端命名 ping 帧 + 客户端 N 秒无帧提示/重连。
6. observer effect 依赖收敛（runId + 粗粒度状态桶），Last-Event-ID 回放。