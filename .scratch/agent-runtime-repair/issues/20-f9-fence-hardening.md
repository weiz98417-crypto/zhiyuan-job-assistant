# F9 围栏硬化：waiting_user workerId 校验与旁路写入收编

Type: task
Status: resolved
Blocked by: 07（resolved）

## Question

落地票 07 A 块延后项（HANDOFF 剩余工作 #1），契约已在票 07 Q8/F9 批准：

1. waiting_user 围栏分支补 workerId 校验（需 last-worker 参考列）。
2. conversation/guided-session/trace 旁路写入收编进 run 围栏（显式硬化；C 块 engine 协作守卫已间接保护）。

验收：waiting_user 期间非开 gate worker 的写入被拒；旁路写入前显式断言 run 围栏；既有 gate-opener finalization 合法路径不破坏；门禁 tsc + 定向测试 + 无新增 lint error。

## 现状证据（2026-11-09 核实，f34eb0c）

- Postgres 围栏：`postgres-agent-run-store.ts:395-401`（saveCheckpoint）、`:945-951`（recordEvent）——`OR (status='waiting_user' AND owner_id IS NULL)` 只匹配 fencing_token，workerId/epoch 被忽略。InMemory 双件同构（`durable-agent-run.ts:645-651,965-971`，`gateOpenerFinishing`）。
- 合法用途：`governed-tool-attempt.ts:289` openGate 释放 owner→waiting_user 后，开 gate 执行继续 finalization（事件/checkpoint/conversation）。
- 风险：fencing_token 非秘密（`run.claimed` 事件 payload 含 workerId+fencingToken，postgres-agent-run-store.ts:252-262）；waiting_user 期间持 token 即可注入写入，僵尸写入无法区分。
- 旁路写入：conversation ×3（engine :409 best-effort/:1469/:1480，saveExecutionConversation 只验 session userId）；guided-session ×3（engine :548/:551/:996，savePositioningGuidedSession 有 lastRunStartedAt/lastRunId 单调守卫但无 run 围栏）；trace ×1（orchestrator/index.ts:269 recordModelGeneration fire-and-forget，ctx 持有 workerId/fencingToken 未消费）。outbox 投影 span/step 已被事件围栏间接保护，不动。
- Schema 机制：postgres-schema.sql 幂等 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`（execution_epoch 同路径，:368）。
- 测试基础：run-fence-cancellation.regression.test.ts（6 条 InMemory 围栏回归）；helpers/postgres-fixture.ts 默认强制 45441。

## 决议（2026-11-09，用户批准推荐方案）

- **A. last_worker_id 列**（TEXT nullable）：transitionRun 释放 owner（waiting_user/queued/paused/terminal）与 openGate 释放 owner 时记录当前 owner。waiting_user 分支改为 `status='waiting_user' AND owner_id IS NULL AND last_worker_id = workerId` + epoch 提供时匹配。InMemory 用内部 Map 镜像，不进公共 snapshot 类型。
- **B. assertWriteFence**（AgentRunStore 接口 + 双 store + facade，与 recordEvent 同谓词）：engine 6 处旁路写入前显式断言（conversation :409 保持 best-effort 吞错，其余传播）；trace 穿引 executionEpoch 至 OrchestratorContext，orchestrator 经 runtime-factory 断言（仅 Postgres 模式；同 agent-write-authorization 既有模式），失败跳过+日志。
- **取舍**：先断言后写（显式硬化、最小改动），不做同事务耦合（需重构 session-memory adapter 连接穿引）；残留微秒级窗口由 C 块协作守卫 + worker bounded drain 兜底。
- **C. 测试**：InMemory 围栏回归扩展（错 worker 拒/gate opener 允许/reclaim 失效/assertWriteFence 语义）+ PG 集成（真实 last_worker_id）+ engine 旁路围栏回归。
- **门禁**：tsc + 定向 + 0 新增 lint；全量 Vitest 收尾跑一次（发布基线）。

## Answer

落地（2026-11-09，用户批准推荐方案；锚定 f34eb0c 现状）。

### A. waiting_user workerId 绑定
- `postgres-schema.sql`：`ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS last_worker_id TEXT`（execution_epoch 同路径）。
- Postgres：`transitionRun` 释放 owner（waiting_user/queued/paused/terminal）与 `openGate` 释放 owner 时记录 `last_worker_id`；围栏谓词提取为 `runWriteFenceSql(epochParam)` 单一来源（saveCheckpoint/recordEvent/assertWriteFence 三处消费），waiting_user 分支改 `owner_id IS NULL AND last_worker_id = workerId`，epoch 提供时两分支统一匹配。
- InMemory：内部 `lastWorkerByRun` Map 镜像（不进公共 snapshot 类型）；`assertRunWriteFence` 私有 helper 统一 saveCheckpoint/recordEvent/assertWriteFence 谓词，gateOpenerFinishing 补 lastWorkerId + epoch 匹配。
- 接口 `AgentRunStore` + facade `DurableAgentRunService` 增 `assertWriteFence`。

### B. 旁路写入收编（先断言后写）
- engine `assertWriteFence(run)` helper：conversation ×3（before_model best-effort 保持吞错；contract-failed 与 finalization 主保存传播）+ guided-session ×3（cancel/switch、start/continue、completed）前显式断言。
- trace：`executionEpoch` 穿引 Orchestrate 类型 → engine 调用点 → defaultOrchestrate → `OrchestratorContext`；orchestrator `onModelUsage` 在 recordModelGeneration 前经 runtime-factory `assertWriteFence`（仅 Postgres 模式，同 agent-write-authorization 既有模式；legacy/无 fence 字段路径不变），失败 loud 日志跳过。outbox 投影 span/step 不动（已被事件围栏间接保护）。

### 测试（12 新回归）
- `run-fence-cancellation.regression.test.ts` +5：waiting_user 错 worker 事件/checkpoint 拒；openGate opener 绑定；reclaim 后旧 opener 失效；assertWriteFence owner/token/epoch 语义；waiting_user opener 允许/他人拒。
- `ticket20-f9-fence.postgres.test.ts` +4（真实 45441）：transition/openGate 记录 last_worker_id 列值 + 错 worker 拒 + reclaim 失效 + assertWriteFence running 分支。
- `ticket20-f9-bypass-fence.test.ts` +3：stale 断言阻断 conversation 保存（saveConversation 零调用）；健康路径放行；gate-opener waiting_user finalization 放行。
- 既有 `agent-gate-resume.regression-1`（gate-opener 合法路径端到端）保持绿。

### 门禁
- tsc 0 错；eslint 0 error（2 警告为基线未用导入，未新增）；build:worker + Next build 通过。
- 全量 Vitest：**2946 通过 / 333 跳过 / 1 失败**——失败为 `lifecycle-profile-tool-governance` 10s 负载超时（交接已登记的既有 flake），单跑 2/2 通过（4.9s）。干净口径 0 确定性失败。

### 残留边界（有意接受）
- 先断言后写残留微秒级 check-then-act 窗口：由 C 块 engine 协作守卫（持久化点查 abort）+ worker bounded drain + epoch 代际拒写兜底；同事务耦合需重构 session-memory adapter 连接穿引，超出「显式硬化」定调，不做。
- `agent-write-authorization` 业务写 check-then-act（原 F9 研究条目）不在本次延后项范围（HANDOFF 仅列 waiting_user + 旁路收编）；其 attempt-row 精确凭证校验 + assertLiveWorker 维持现状。