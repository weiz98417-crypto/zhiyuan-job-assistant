# 票 07 调研：取消语义与工具副作用一致性 —— 当前代码事实

- 关联 ticket：`.scratch/agent-runtime-repair/issues/07-cancellation-side-effects.md`（grilling，关闭 P0-06）
- 方法：只读代码走查（未跑测试、未改代码、未碰 DB）。每条给 `file:line`；**[事实]** = 代码直接可见；**[推断]** = 由代码链条推出、未运行时验证。
- 路径均相对仓库根 `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered`。
- 生产 store 为 Postgres（`runtime-factory.ts:11-17` 强制 `DB_DRIVER=postgres`）；`durable-agent-run.ts` 内的 InMemoryAgentRunStore 仅测试用，但语义与 Postgres 基本一致，下文两者都给。

---

## A. 三类取消入口与 signal 传播路径

### A1. 用户取消（API → DB 状态 → 心跳失败 → abort）

1. **[事实]** UI 客户端 `requestDurableAgentRunCancelClient` POST `/api/agent/runs/{id}/cancel`（`src/lib/agent/runtime/durable-run-client.ts:188-197`）。
2. **[事实]** 路由只做一件事：`runtime.requestCancel(principal, id, requestId)` 返回 202（`src/app/api/agent/runs/[id]/cancel/route.ts:9-31`）。**没有任何进程内 signal/IPC 直达正在执行的 worker**。未找到 stop 路由；`pause`/`resume` 是相邻独立入口（`pause/route.ts:14`）。
3. **[事实]** Postgres `requestCancel`：状态改 `cancel_requested`、`wake_at=now()`，**不清 owner_id / lease / fencing_token**（`postgres-agent-run-store.ts:458-473`）；递归把子 run 置 cancel_requested（:482-501）；`pg_notify('agent_run_available')`（:513）只唤醒空闲 claim 循环（`src/worker/agent-worker.ts:135` 的 `waitForWork` 仅在无工作时使用）。
4. **[事实]** 运行中执行的感知路径**只有心跳失败**：worker 每 10s heartbeat、lease 30s（`agent-worker.ts:110-117`）；Postgres heartbeat 要求 `status IN ('running','recovering','verifying')`（`postgres-agent-run-store.ts:955`），cancel_requested → 0 行 → throw（:959）→ `.catch(() => controller.abort())`（`agent-worker.ts:116`，**abort 无 reason**）→ race 拒绝为 `"Agent execution aborted"`（:163-168）。InMemory 版同样把 cancel_requested 列为不可心跳（`durable-agent-run.ts:917`）。**[推断]** 感知延迟 ≤10s（心跳周期）。
5. **[事实]** worker 的取消收尾：claim 到 cancel_requested 直接 → cancelled（`agent-worker.ts:92-99`）；执行结束后查状态（:171-179）；catch 里查状态（:234-242）；engine 返回 outcome=cancelled → cancel_requested → cancelled（:191-196）。状态机 cancel_requested 只允许 → cancelled（`state-machine.ts:13`）。
6. **[事实]** 管理员取消同机制（`runtime-admin.ts:338-365`，递归 CTE）；父任务取消研究子任务带 parentFence（`research-delegation.ts:134-136`、`postgres-agent-run-store.ts:436-441`）。
7. **[事实]** 唯一主动轮询取消状态的是研究子引擎：每 50ms 查父/子状态与归属（`research-execution-engine.ts:20-31`）。**主引擎不轮询 run 状态**，只查 `input.signal.aborted`（`durable-orchestrator-engine.ts:815,852,1108,1119`）。

signal 传播链 **[事实]**：worker controller（`agent-worker.ts:104,162`）→ engine `input.signal` → orchestrate `signal`（`durable-orchestrator-engine.ts:783`）→ `orchestrateGen ctx.signal`（`orchestrator/index.ts:242,257`）→ `agentLoopServer signal / executionContext.signal`（`server-runner.ts:345,725`）→ governed tool `input.signal`（`governed-tool-runtime.ts:114`）→ registry 转发到工具级 controller（`registry.ts:170-174`）→ handler（:182）。模型层 abort 有效：fetch 用 `AbortSignal.any`（`model-gateway.ts:155`），abort 后不切换下一模型（:398），loop 在 abort 时 yield done 退出（`server-runner.ts:433-436,489-492`）。

### A2. deadline 中止

- **[事实]** run 级 attempt deadline：默认 180s，env `AGENT_WORKER_ATTEMPT_DEADLINE_MS`（`agent-worker.ts:106-109`、`src/worker/agent-worker.ts:43`）→ `controller.abort(new Error("provider timeout: model attempt deadline exceeded"))`。
- **[事实]** 工具级 deadline：`capability.deadlineMs`（`registry.ts:175-177`）；派生值 read 30s / write 60s / background 5min（`tool-capability.ts:89`），浏览器 read 90s / write 120s（`mcp/browser-tool-policy.ts:83`）。
- **[事实]** 后台作业 deadline 默认 5min（`agent-background-job-worker.ts:44-47`、`src/worker/agent-worker.ts:51`）；研究子任务硬超时 15s（`research-execution-engine.ts:18`）。
- **[事实]** deadline 与用户取消**共用同一个 race/catch**；分类靠错误消息正则：`"timeout"` → category provider → retry → recovering → queued 重新排队（`agent-worker.ts:313-351`、`recovery-supervisor.ts:142-155`、`agent-worker.ts:283-294`）。

### A3. 进程退出 / lease 过期 → 下一个 worker 接管

- **[事实]** SIGTERM/SIGINT → `worker.drain()` + `backgroundWorker.drain()` + `shutdown.abort()`（`src/worker/agent-worker.ts:110-116`）。drain 只停新 claim（`agent-worker.ts:60-62,74-75`）；`runForever` 末尾 `Promise.allSettled(active)`（:84）等的是 **runOnce promise，不是被 race 抛下的 execution**。**shutdown.signal 没有接到 per-run controller**（controller 只由 deadline/heartbeat 触发）。
- **[事实]** pm2 `kill_timeout: 75000`、autorestart（`ecosystem.config.cjs` zhiyuan-agent-worker 段）。
- **[事实]** lease 接管：claim 默认 lease 30s（`postgres-agent-run-store.ts:159,243`）；`lease_expires_at <= now` 的 running/recovering/verifying/cancel_requested 可被再 claim（:193-195），`fencing_token = fencing_token + 1`（:241）。InMemory 同（`durable-agent-run.ts:506-513,530`）。
- **[事实]** 接管后的幂等恢复：engine 重放已存 modelCompletion（`durable-orchestrator-engine.ts:164-184` → `finalizeStoredCompletion:1326`）；工具 attempt 按幂等键重放（`governed-tool-attempt.ts:266-286`）；后台作业按 lease 过期再 claim（`postgres-background-job-store.ts:61`）。
- **[推断]** 旧进程若仍活着（drain 未等 execution、或 SIGKILL 前），其写入靠 token+1 / owner 释放被拒（见 C）；心跳失败 catch 路径在 run 已被抢走时会因 Stale throw 使 runOnce 拒绝 → `Promise.race(active)` 拒绝 → runForever 抛出 → 进程 exitCode=1（链条：`agent-worker.ts:77,253-294`、`src/worker/agent-worker.ts:143-146`），即**丢 lease 的竞争可能把整个 worker 进程打崩**（见 F7）。

---

## B. Promise.race 模式：race 输掉后 execution 的命运

全仓 `Promise.race` 共 5 处生产代码（grep 证据）：`agent-worker.ts:77,170`、`registry.ts:196`、`agent-background-job-worker.ts:66,108`；其余在 evaluate/cv-pdf/report-pdf 路由，与 run 取消无关。

### B1. worker 级（核心）
- **[事实]** `execution = engine.execute({run, checkpoint, signal})` 与 `aborted`（signal abort 即 reject）race（`agent-worker.ts:162-170`）。**race 之后没有任何对 execution 的 await / cancel / 追踪**；finally 只清 deadline/heartbeat 定时器（:295-298）。唯一的"取消"是 signal 本身，是否停取决于 engine/工具合作。
- **[事实]** 旧执行继续写 event/checkpoint 的具体路径：
  - engine 收到 abort 后的事件即在 `:815` throw `"Agent execution cancelled"` → catch（`durable-orchestrator-engine.ts:1017-1043`）：`publishText("", true)` 写 run.ui_event 清空已流式文本（:1018,749-755）；`saveInterruptedOutput` 写 boundary=`model_interrupted` 的 checkpoint（:1019-1035,1295-1323，含 `interruptedModelOutput` :1313-1318）；写 `run.model_output_interrupted` 事件（:1036-1042）。**全部使用原 fencingToken，失败被 `.catch(()=>null/undefined)` 静默吞掉**。
  - **后处理段（stream 结束后）没有 abort 检查**（仅定位任务在 :1108,1119 有）：abort 落在 finalization 期间时，engine 会照常写 `after_model` checkpoint（:1244-1267）+ `run.model_output_complete`/文本事件（:1392-1416）并返回 outcome。
  - 这些写入**是否被接受取决于 run 当时的状态**：Postgres recordEvent/saveCheckpoint 的 WHERE 只验 `fencing_token` + `owner_id`（或 waiting_user+owner NULL 分支），**不验 run 状态**（`postgres-agent-run-store.ts:361-366,910-915`）。cancel_requested / recovering / running 期间 owner+token 未变 → **旧执行写入被接受**；直到 worker transitionRun 释放 owner（terminal/queued/waiting_user/paused → owner NULL，:286,294-295）或再 claim token+1 才被拒。
- **[推断]** deadline 路径窗口最大：worker catch 要做 recordEvent + saveCheckpoint + 2 次 transition（`agent-worker.ts:253-294`，recovering 期间 owner 保留），旧 engine 的 catch/finalization 写入可在此期间交错落库；checkpoint 按 snapshot_version 取最新（`postgres-agent-run-store.ts:420`），**旧执行的 model_interrupted/after_model checkpoint 可能盖掉 worker 刚写的 recovery_observed**（recovery 决策与 budgets 丢失；saveInterruptedOutput 的 budgets 取自旧 checkpoint，`durable-orchestrator-engine.ts:1321`）。
- **[事实]** engine 抛出后未调用 orchestrate 生成器的 `.return()`（try/catch `:785-1044` 无 finally）；生成器被悬挂丢弃。**[推断]** 其清理依赖 GC，非确定性。
- **[事实]** 工具业务写入另有应用层围栏：`assertLiveWorker` 要求 owner+token+status∈{running,recovering}+lease 有效（`agent-write-authorization.ts:167-173`），在写工具派发时（:94）与每次实际 durable mutation 时（`assertAgentWriteAllowed`:130）检查 → cancel_requested 后**新的业务写会被拒**。但这是 check-then-act，已开始的 DB 事务不被撤销；且无 ALS scope 时直接放行（:112）。

### B2. 工具级
- **[事实]** `Promise.race([execution, aborted])` 在 `scheduler.run` 的 operation 内（`registry.ts:179-197`）；aborted 来自工具 deadline 或转发的 run signal（:170-177）。输掉的 handler **不被 await、不被强停**，只收到 controller.signal（:182），合作式取消。槽释放见 D。
- **[事实]** race 拒绝后 registry 返回 `{success:false, errorCategory:"transient", recoverable:true, rawData:{dispatchState:"unknown"}}`（:203-210）；仅 AgentWriteAuthorizationError 分支按 `handlerDispatched` 区分 not_dispatched/unknown（:200-202）。

### B3. 后台作业级
- **[事实]** `Promise.race([execution, aborted])`（`agent-background-job-worker.ts:66`），输掉的 handler 同样不被等待；catch → failJob，`fencingToken < maxAttempts(3)` 时 5s 后重试（:73-87）。**[推断]** 重试/lease 接管（`postgres-background-job-store.ts:61`）重新派发 handler 时，上一个 handler 可能仍在跑 → 同一写作业可能双份执行（幂等仅靠 job id 不重复创建 :28 与工具自身 requestId 幂等，无运行时互斥）。

### B4. runForever 的 race
- **[事实]** `Promise.race(active)`（`agent-worker.ts:77`、`agent-background-job-worker.ts:108`）只是并发调度，不是取消；drain 时 allSettled（:84/:111）。**[推断]** runOnce 在 race 拒绝后即返回并从 active 删除（:70），新 claim 可立即开始 → 实际在跑的 execution 数可超过 concurrency 上限。

---

## C. fencing token 校验

- **[事实]** token 仅在 claim 时 +1（`postgres-agent-run-store.ts:241`；`durable-agent-run.ts:530`）。
- **[事实]** 验 token 的写入：recordEvent（`postgres-agent-run-store.ts:905-918`）、saveCheckpoint（:352-371）、transitionRun（:281-283,299）、consumeInputs（:893-897）、heartbeat（:952-959）、openGate（:623-624,644）；工具 attempt：beginAttempt `FOR UPDATE` 验 owner+token（`postgres-tool-attempt-store.ts:165-182`）、markAttemptRunning（:99-100）、finishAttempt（:122-129）。0 行 → `"Stale Agent Run owner"`。**旧 token（被再 claim 超过）一律被拒 —— 这部分是健全的。**
- 漏洞/边界：
  1. **[事实]** event/checkpoint 围栏**不含 run 状态**：cancel_requested、recovering 期间持当前 token 的旧执行写入被接受（WHERE 子句 :361-366,910-915）。拒绝只发生在 owner 释放或 token 递增之后（见 B1 窗口）。
  2. **[事实]** `waiting_user + owner_id IS NULL` 分支**不校验 workerId**（:365,913-915；InMemory `durable-agent-run.ts:582-584,900-902` 同样只比 token）。设计意图是 gate-opener 收尾，但任何持有该 token 的调用者都能在 waiting_user 期间持续写；token 出现在 `run.claimed` 事件 payload（:256-260），对 run 所属用户可见。
  3. **[事实]** 旧执行中断路径把 Stale 错误静默吞掉（`durable-orchestrator-engine.ts:1035,1042`）——无审计痕迹。
  4. **[事实]** 非围栏旁路：`saveExecutionConversation` 本身无 run 校验（`execution-session-service.ts:88-108`；finalize 中的调用 :1396 之前有围栏 recordEvent 作间接门槛，但 `:373` 的模型前保存与 `:1386` 的失败路径保存无此门槛）；`savePositioningGuidedSession`（engine :511-516,949-950）、model trace（`orchestrator/index.ts:264-278`）同样无 run 围栏。
  5. **[事实]** 工具业务写围栏是应用层检查（`agent-write-authorization.ts:130,167-173`），不是 DB 事务级 fence；检查与写入之间 run 可被取消（TOCTOU）。

---

## D. 调度槽 acquire/release 时机

- **[事实]** `scheduler.run`：acquire → `try { return await operation() } finally { release() }`（`runtime-resource-scheduler.ts:39-50`）；release 幂等并把槽交给下一个 waiter（:71-83）。acquire 只在**排队等待**时响应 abort（:52-68），已 aborted 的 signal 直接拒绝（:53）。
- **[事实]** registry 把 `Promise.race([execution, aborted])` 放在 operation 里（`registry.ts:179-197`）→ **工具 deadline/取消时 race 一拒绝，finally 立即 release，而真实 handler 可能还在跑**。槽释放与 handler 终止完全脱钩（handler 只拿到 signal，:182）。
- **[事实]** 限额 model 2 / ocr 1 / write 1 / tool 4 / browser 1（:30-36）；资源映射：`browser_*`→browser、action+需验证/高危→write（`registry.ts:275-284`），注释明言浏览器共享一个 stdio 会话"跨 Run 不得交错"（:276）。生产代码只有 registry 使用 scheduler（grep 全仓仅 registry + 测试）。
- **[推断]** 提前释放直接破坏上述不变量：旧 browser handler 未停时下一个 browser 工具已经拿槽进入同一 stdio 会话；write 槽（limit 1）也不再保证"只有一个写 handler 在飞"。验收项"调度槽不再提前释放"**当前不成立**。
- **[事实]** worker 级无 scheduler 槽；并发靠 active set，runOnce 返回即腾位（`agent-worker.ts:69-77`），被抛下的 execution 不占位（见 B4）。

---

## E. effectState 生命周期 + reconcile + 幂等键

### 生命周期（写工具）
1. **[事实]** 枚举 `not_dispatched | not_executed | unknown | applied | verified | rolled_back`（`observation.ts:17-23`）。
2. **[事实]** beginAttempt：`intent_recorded + not_dispatched`（`postgres-tool-attempt-store.ts:59`；InMemory `governed-tool-attempt.ts:668-669`）。
3. **[事实]** 派发前 markAttemptRunning：`reconciliation !== "none"` → **unknown**，否则 not_dispatched（`governed-tool-attempt.ts:387-391`）。写工具 reconciliation 恒为 read_back/manual（`tool-capability.ts:92`；浏览器写 manual `browser-tool-policy.ts:86`）→ **写工具先标 unknown 再派发**。
4. **[事实]** 成功：finishAttempt `verification !== "none"` → verified，否则 not_executed（`governed-tool-attempt.ts:436-445`）；读回门在 registry 出口强制（`registry.ts:198` enforceReadBackSuccessGate）。
5. **[事实]** 工具超时/abort → registry 返回 transient+dispatchState unknown（`registry.ts:203-210`）→ governed 判 `uncertainWrite`（失败 + reconciliation≠none + transient，`governed-tool-attempt.ts:409-411`）→ attempt `reconciling + unknown`，observation `effectState unknown / recoveryCapabilities ["reconcile"]`，runDirective recover（:412-431）。
6. **[事实]** 重放保护：同幂等键 + 终态 → 直接返回存储结果不再派发（:266-286）；running/reconciling + unknown + reconciliation≠none → 走 reconcileAttempt 而非重新派发（:378-385）。
7. **[事实]** reconcileAttempt → registry.reconcile：已有 verifiedAction/readBackVerified → verified；rawData.dispatchState=not_dispatched → not_executed；否则 tool.reconcile 适配器，无适配器 → unknown（`registry.ts:230-262`）；结果写回 verified/not_executed/unknown（`governed-tool-attempt.ts:453-513`）。

### 幂等键
- **[事实]** `tool:v2:sha256(canonical{userId, runId, requestId, toolName, argsHash})`（`governed-tool-attempt.ts:176-179`）；requestId = 本轮 turn requestId 或 delegationId（`server-runner.ts:722`）→ 同一轮重试同键。`hashToolInput` = canonical JSON sha256（`tool-attempt-identity.ts:4-6,17-26`）；重放时身份断言（:8-15）；legacy 键回退（`postgres-tool-attempt-store.ts:34-45`）。结果回执绑定 attemptId/argsHash 校验（`tool-result-binding.ts:19-33`；engine 侧消费核对 `durable-orchestrator-engine.ts:803-814`）。

### reconcile 触发条件
1. **[事实]** **每次 claim 后、执行前**：`reconcileOutstanding`（`agent-worker.ts:131-161`；接线 `src/worker/agent-worker.ts:44` → `governed-tool-runtime.ts:120-129`）→ listUncertainAttempts（status running/reconciling 且 effect_state unknown，`postgres-tool-attempt-store.ts:145-162`）逐个对账；unresolved>0 → recovering → waiting_user（:148-161）。
2. **[事实]** 同键重放时（`governed-tool-attempt.ts:378-385`）。
3. **[事实]** RecoverySupervisor：`observation.effectState === "unknown"` → action reconcile（一次），再失败 → request_user（`recovery-supervisor.ts:84-99`）。**但** worker 的 `observationFromError` 硬编码 `effectState:"not_dispatched", stage:"model_attempt"`（`agent-worker.ts:339-341`）；工具超时经 engine 抛出的中文消息 `"工具执行结果尚未确认，需要先对账"`（engine :1011-1013,1094-1101）不匹配任何正则 → category unknown → **safe_tool_replan 而非 reconcile**（`agent-worker.ts:313-329`、`recovery-supervisor.ts:157-170`）。supervisor 的 reconcile 分支实际只能由 engine 返回的 failed+effectState unknown 触发（目前仅 `persisted_effect_verification`，engine :1147-1154、:1581-1593）。**[推断]** 工具超时的对账实际全靠触发点 1（下一次 claim），supervisor 决策与 attempt 真实状态脱节。
4. **[事实]** 管理员人工对账 `resolve_reconciliation`（`runtime-admin.ts:380-413`）。
- **[事实]** **取消路径不触发 reconcile**：claim 时 cancel_requested → 直接 cancelled（`agent-worker.ts:92-99`）；catch 中 cancel_requested → cancelled（:234-242）。terminal fail 也不 reconcile（:273-282）。**[推断]** cancelled/failed run 上的 unknown attempt 永久悬置（listUncertainAttempts 只在非终态 run 的 claim 时被调用），只能靠管理员人工。
- **[事实]** 后台工具：executeBackground 先把 attempt 标 `not_dispatched`（`governed-tool-attempt.ts:533-537`）再建 job；handler 侧用**当前 run owner/token** 重标 unknown（`background-tool-handlers.ts:23-29`）；run signal abort 时 polling 退出，返回 observation `effectState not_dispatched`（:555-567,791-802）**尽管 job 已派发**。run 取消**不取消后台 job**：`agent_background_jobs` 全仓只有 claim/complete/fail/heartbeat 四条 UPDATE（grep 证据），无任何写入 cancel_requested 的代码；job 完成仅在 run queued 时 wake（`postgres-background-job-store.ts:172-179`）。
- **[事实]** registry 通用 catch 对"从未派发"（如排队时 abort，acquire 拒绝）也标 dispatchState unknown（`registry.ts:203-210`，handlerDispatched 只用于 :200-202 分支）→ 未派发的写也被送进 reconcile/request_user（保守但制造人工等待）。

---

## F. 缺口清单（grilling 决策输入）

> 验收对照（ticket 07）："取消后不再出现旧执行的新事件/重复工具调用；写工具未知状态可对账；调度槽不再提前释放。"

| # | 缺口 | 证据 | 风险 | 性质 |
|---|---|---|---|---|
| F1 | **race 输掉的 execution 不被 await/强停，取消后仍能写 event/checkpoint**，直到 owner 释放/token 递增；cancel_requested、recovering 期间写入被 DB 接受 | `agent-worker.ts:162-170,295-298`；engine `:1017-1043,1244-1267,1392-1416`；`postgres-agent-run-store.ts:361-366,910-915`（WHERE 不含状态） | 旧执行与 worker 恢复写入交错；model_interrupted/after_model checkpoint 可盖掉 recovery_observed（budgets/决策丢失，engine :1321 vs worker :260-272）；验收"取消后无旧执行新事件"不成立 | 写入接受=事实；交错后果=推断（高置信） |
| F2 | **engine 后处理段无 abort 检查**（仅定位任务 :1108,1119 有）；abort 落在 finalization 时仍持久化完整 modelCompletion，下次 claim 重放为 succeeded | engine `:1045-1268` 无 signal 检查；重放 `:164-184` | deadline/取消语义泄漏成成功；重复交付事件 | 事实 |
| F3 | **工具超时/取消时调度槽立即释放**，handler 未停（race 在 operation 内，finally release） | `registry.ts:179-197` + `runtime-resource-scheduler.ts:44-49`；browser 串行注释 `registry.ts:276` | browser 共享会话跨 run 交错、write 槽 limit 1 失效；验收"槽不提前释放"不成立 | 释放时机=事实；资源交错=推断 |
| F4 | **run 级 observation 丢失工具 effectState**：observationFromError 硬编码 not_dispatched；中文 recover 消息 → category unknown → safe_tool_replan；supervisor reconcile 分支对工具超时基本死代码；预算 terminal → failed 时 unknown attempt 永不对账 | `agent-worker.ts:339-341,313-329,273-282`；`recovery-supervisor.ts:84-99,157-170`；engine :1011-1013 | 未知写状态在终态路径无人对账；恢复决策与 attempt 真实状态脱节 | 事实 |
| F5 | **取消路径完全不 reconcile**：cancel_requested → cancelled 直达；cancelled run 的 unknown attempt 永久悬置 | `agent-worker.ts:92-99,234-242`；listUncertainAttempts 仅 claim 时调用 :131-147 | 已应用但未验证的写无审计闭环，只能管理员人工（runtime-admin.ts:380） | 事实 |
| F6 | **三类取消未区分**：用户取消仅以"心跳失败无 reason abort"到达执行层；deadline/lease 丢失/用户取消共用 race+catch，靠 getRun 状态与消息正则事后分类；`cancel_requested` observation category 已声明但**全仓从未产生**（grep 无匹配） | `agent-worker.ts:116,163-168,234-242,313-351`；`observation.ts:13` | 取消意图无法随 signal 传递；recovering/queued 竞态下取消可能被误判为恢复重试；"安全停止保留结果"无专门契约（engine catch 反而 publishText("") 清空已流式文本 :1018，部分结果仅存 checkpoint :1313-1318） | 事实 |
| F7 | **丢 lease/心跳失败可打崩整个 worker**：catch 内用旧 token 写 recovery → Stale throw → runOnce 拒绝 → runForever 的 Promise.race 拒绝 → exitCode 1 | `agent-worker.ts:77,253-294`；`src/worker/agent-worker.ts:143-146`；pause 同链（requestPause 清 owner，`postgres-agent-run-store.ts:586-587`，catch 只认 cancel_requested） | 单 run 竞态重启整个进程，波及并行 run | 推断（高置信，代码链条完整） |
| F8 | **后台作业不随 run 取消**；attempt 标 not_dispatched 时 job 已派发；failJob 重试/lease 接管不等上一个 handler 结束 | `governed-tool-attempt.ts:533-537,566-567,791-802`；`agent-background-job-worker.ts:66,73-87`；`postgres-background-job-store.ts:61`（无 cancel UPDATE，grep 全仓仅 4 条） | 取消后后台写继续执行；重试可双份派发写作业（幂等仅 job id + 工具 requestId） | 无 cancel  writer=事实；双份执行=推断 |
| F9 | **fencing 边界漏洞**：waiting_user 分支不验 workerId；event/checkpoint 不验 run 状态；conversation/guided-session/trace 写入无 run 围栏；业务写围栏为 check-then-act | `postgres-agent-run-store.ts:365,913-915`；`execution-session-service.ts:88-108`；engine :511-516,949-950；`agent-write-authorization.ts:112,130,167-173` | 旧执行在 owner 释放后仍可改会话（经 finalize 间接门槛部分缓解）；waiting_user 期间持 token 即可写 | 事实 |
| F10 | **未派发的写也被标 unknown**（registry 通用 catch 不看 handlerDispatched）→ 保守送 reconcile/request_user | `registry.ts:200-210`（handlerDispatched 仅用于 write-auth 分支） | 排队中取消的写制造不必要的人工对账等待 | 事实 |

### 未找到（明确声明）
- 未找到任何"race 后等待/强制终止 execution"的机制（worker/工具/后台作业三处 race 均无）。
- 未找到用户取消 API 到 worker  controller 的直接通知通道（只有 DB 状态 + 心跳失败间接路径；pg_notify 只唤醒 claim）。
- 未找到后台作业取消的写入方（cancel_requested/cancelled 状态存在于枚举与 claim/heartbeat 读取，但无代码写入）。
- 未找到取消/终态路径上的自动 reconcile 触发。
- 未找到主引擎对 run 状态的轮询（仅研究子引擎有 50ms 轮询）。