# 取消语义与工具副作用一致性

Type: grilling
Status: resolved
Blocked by: 02, 05

## Question

决定 Agent Run / 模型流 / 工具执行在超时、用户取消、worker 重启时的取消契约，关闭 P0-06：

- `Promise.race([execution, aborted])` 之后是否必须等待/取消 `execution`；旧执行继续运行期间如何阻止它写 event/checkpoint/工具副作用。
- 工具层超时后调度槽是否应立即释放；已派发但结果未知的写工具如何标记 effectState，避免重试造成重复写。
- fencing token 在新旧执行交错时如何拒绝旧写入；reconciliation 在取消/超时路径上的触发时机。
- 是否区分“用户取消”（安全停止、保留已产生结果）与“deadline 中止”（进入恢复）与“进程退出”（下一个 worker 接管）。
- 验收：取消后不再出现旧执行的新事件/重复工具调用；写工具未知状态可对账；调度槽不再提前释放。

## Answer

决议（grilling 三轮，用户全部同意；锚定 2026-11-08 当前代码事实）。证据：[research/cancellation-current-state.md](../research/cancellation-current-state.md)（F1–F10 缺口，带 file:line，事实/推断分离）。

### 取消状态机（三类，Q2）
- **用户取消**：API requestCancel→cancel_requested；reason="user_cancel" 随 AbortSignal 传播；安全停止**保留已流式部分回答**（不清屏，配「已停止」状态）；reconcile unknown 写后→cancelled；不进恢复。
- **deadline 中止**：reason="deadline"；→recovering（恢复预算交票 08）。
- **进程退出/lease 丢失**：不强制写终态；lease 过期由下一 worker 接管（幂等重放）；runOnce 捕获 Stale 静默停止该 run，**不打崩整个 worker**（Q3/F7）。
- 用 `AbortSignal.reason` 携带取消类型让 worker 分流（不再靠心跳失败+消息正则事后猜）；激活当前死代码 `cancel_requested` observation category。

### 取消权威三层（Q1，defense-in-depth）
1. **协作层**：engine 每个持久化点（含 finalization 后处理段）前查 `signal.aborted`（Q9/F2）；abort→interrupted 保留部分结果，不持久化为 succeeded、不被重放为成功。
2. **worker 层**：race 拒绝后 **bounded drain** 旧 execution（await 带 grace ~5s）再做 recovery/transition，消除交错窗口（F1）。
3. **DB 兜底层**：event/checkpoint 围栏加 **run 状态拒写**（cancel_requested/cancelled/failed/succeeded）+ **execution epoch 代际拒写**（engine.execute 捕获代际、abort 递增，兜底 recovering 窗口不合作迟来写入）；waiting_user 分支补 workerId；conversation/guided-session/trace 写入走围栏路径（Q8/F9）。epoch 用独立列或 token bump 实现期定，契约要求代际拒写。

### 调度槽（Q5/F3）
槽持有到 handler 真正 settle；release 移出 race-finally 到 handler settle 之后；race/超时先 abort handler 再 bounded drain 后 release；handler 合作响应 abort（browser handler abort 关闭 stdio 会话）。不提前 release，恢复 browser/write limit-1 不变量；handler 挂死属 handler bug 另修，不提前放槽。

### 工具对账边界（Q4/Q6/Q7，F4/F5/F8/F10）
- registry 按 **handlerDispatched** 区分：排队 abort（从未派发）→not_dispatched（无需对账）；已派发结果未知→unknown（需对账）。只有 unknown 进 reconcile（Q4/F10）。
- observationFromError **透传真实 effectState**（来自 engine outcome/attempt，不硬编码 not_dispatched）；工具超时正确分类 reconcile-capable，激活 supervisor reconcile 分支（F4）。
- **cancel_requested→cancelled 与 terminal-fail 路径都先 reconcileOutstanding** 再落终态：unknown→verified/not_executed；无法解析→waiting_user/管理员队列（不留永久悬置）（F5）。
- **后台作业随 run 取消**（加 cancel writer：run cancel_requested→jobs cancel_requested）；handler 响应取消；重试/lease 接管由 job lease + handler 互斥防双份派发；effectState 按真实派发标记（job 已派发→unknown）（Q7/F8）。

### 验收（Q11）
取消后无旧执行新事件/重复工具调用；写工具 unknown 可对账（取消/终态不悬置）；调度槽不提前释放（browser/write limit-1 恢复）；用户取消保留部分回答；三类取消正确分流；丢 lease 不打崩 worker；后台作业随 run 取消。

### 测试（Q10）
单元：scheduler 槽持有到 settle；registry dispatch 态；observationFromError effectState。集成（InMemory store + mock + fake timers）：取消后旧执行写入被围栏拒（状态/epoch）；finalization abort 不持久化 succeeded；用户取消保留部分→cancelled；deadline→recovering；cancel/terminal reconcileOutstanding；run 取消→后台 job 取消/不双份；Stale 不打崩 worker。保留 qwenlong-removal 等现行锁。

### 改动边界
postgres-agent-run-store.ts（围栏状态/epoch/workerId）· agent-worker.ts（drain/Stale catch/取消 taxonomy/cancel reconcile）· durable-orchestrator-engine.ts（finalization 守卫/epoch/保留部分）· runtime-resource-scheduler.ts + registry.ts（槽释放/dispatch 态）· governed-tool-attempt.ts + governed-tool-runtime.ts（effectState/reconcile）· agent-background-job-worker.ts + postgres-background-job-store.ts + background-tool-handlers.ts（cancel writer/互斥）· recovery-supervisor.ts + observation.ts（分类/category）。

### 门禁
tsc + 定向测试 + 无新增 lint（全量留阶段 5）。

### 移交
票 08：deadline→recovering 的 run 级恢复预算/熔断（承接取消分类）；复核 activeWallMs 覆盖（来自 05 的 3×900s）。

### 实现注记（A 块，2026-11-08）
- **围栏机制修正**：实现期发现「run 状态白名单/黑名单拒写」会误杀合法审计写入（subagent.consumed/agent_switch 在 InMemory 终态仍带 owner 写入；InMemory transitionRun 终态不释放 owner，Postgres 释放）。改为 **epoch 代际拒写 + 既有 owner/token 围栏**：cancel_requested 由 worker bump epoch 后拒旧 engine 代际；终态由 Postgres owner 释放自然拒写。execution_epoch 列 + bumpExecutionEpoch（两 store + facade + 接口）已落地，命令 executionEpoch 可选（B/C 接线后激活）。6 个围栏回归绿。
- **顺手修复票 05 遗漏回归**：durable-collaboration-runtime 的 5 个研究/交接测试因票 05 toolCalls gating（要求 finish_reason=tool_calls）失败——mock 省略 finish_reason。已补 mock finish_reason="tool_calls"（真实 DeepSeek 行为），回到仅 4 个已知票 15 handoff 失败。
- **延后**：F9 waiting_user workerId 校验 + conversation/trace 旁路收编（见独立跟踪任务，C 块协作守卫后做）。
- **B–F 块**：worker bounded drain + Stale 隔离 + 取消 reason 分类（user_cancel/deadline/lease_lost）+ cancel/终态前 reconcile；engine finalization 守卫 + user_cancel 保留部分 + epoch 穿引；scheduler 槽持有到 handler settle + dispatch 态区分；observationFromError 对账分类 + reconcileBeforeTerminal；后台作业 drain 防双份 + cancelForRun/cancel + run 取消传播钩子（runtime-factory 接线）。
- **票 05 gating 精化**：全量测试发现「仅 finish_reason=tool_calls 才执行工具」过严，大量 mock 省略该字段致工具不派发。放宽为「流正常结束（sawDone/finish_reason）+ 参数可解析 + 非 length 截断」才执行——保留「绝不执行半截/截断工具调用」的安全意图，更稳健。同步更新 token-limited 测试契约（prose 保留部分、native_tool 截断不执行）与 recovery 测试（删 switch_provider 后恢复周期 4→3）。
- **全量验证**：tsc 0 · eslint 0 errors · build:worker 0 · 全量 Vitest 回到 11 个已知确定性失败（票15 handoff×4 + 票16 lifecycle×5/manifest×1/evaluate_jd×1），另 1 个负载超时（lifecycle-profile-tool-governance 单跑通过，属票16/E2E-011 抖动）。票 07 零新增确定性回归。新增回归：fence×6 / worker-cancellation×2 / tool-slot×3 / worker-reconcile×2 / background-job×3。
