# 恢复预算、重试退避与熔断作用域

Type: grilling
Status: resolved
Blocked by: 05, 06, 07

## Question

决定 Agent Run 的恢复策略和熔断器边界，关闭 P0-05/P0-07：

- 哪些错误属于 provider retry、哪些属于 replan、哪些应立即 failed；`unknown` 是否还要 replan 2 次。
- retry/replan 的退避曲线、最大 attempts/cycles/wall time；180s attempt deadline 与模型流超时如何配合，避免 9–12 分钟“恢复中”。
- 熔断器 key 拆分维度（provider / provider+user / provider+model）；应用级错误、策略拒绝、契约未满足是否计入；半开探测并发。
- `switch_provider` 与熔断器的关系：provider 熔断后是否直接换链，而不是整轮重跑。
- 验收：一次失败不会放大成整轮多次重跑；一个用户的失败不影响其他用户；恢复日志能解释 attempt 与 action。

## Answer

决议（grilling 两轮，用户全部同意；锚定当前代码事实）。单 provider（票 06 已删 switch_provider）。

### Q1 错误分类→恢复动作
- provider/transport（429/503/网络/超时）→ retry（有界）。
- tool_validation → parameter_repair；tool_transient/database → safe_tool_replan（≤2）。
- contract_unmet → replan（≤2）→ fail。
- governance_denied → replan/request_user（不计 provider retry）。
- **unknown → 立即 terminal fail**（不再盲 replan 2×；未分类错误不做投机重规划，记日志诊断）。

### Q2 预算/退避/墙钟
- DEFAULT_RECOVERY_LIMITS：activeWallMs **30min→600s（10min）**；modelCycles **24→12**；modelAttempts 保持 3。
- attempt deadline **180s→960s**（对齐票 05 流 backstop 900s + 余量，不再砍长回答）；总时长由 activeWallMs 兜底。
- 恢复 requeue 加指数退避（wake_at = now + 1s/2s/4s… cap 30s），避免快速恢复循环（不再 9–12min）。

### Q3 熔断 key + 隔离
- key **provider+userId**（按用户隔离；现状全局 `provider:orchestrator` 跨用户污染）。
- **仅 provider/transport 错误计入熔断**；应用/策略拒绝/契约未满足/工具错误不计。
- 半开探测每 key 1 并发（保持）。

### Q4 熔断开→fail
- CircuitOpenError → 立即 terminal fail，不整轮重跑、不换链（单 provider）。半开探测失败→重新打开→fail。

### Q5 计入机制
- RuntimeCircuitBreaker.execute 增加 `countsAsFailure?(error): boolean` 谓词；engine 传分类器（复用 observationFromError 的 provider 正则：timeout/network/429/5xx/econnreset/socket）。非 provider 错误照常抛出但不计数。

### Q6 参数 + 日志
- threshold 3 / cooldown 30s / 半开 1 并发（保持）；恢复退避 1s→2s→4s cap 30s。
- run.recovery_decided 事件补全：observation.category + fingerprint、decision.action、budgets 快照（modelAttempts/modelCycles/activeWallMs）、modelUsed + 失败码。

### Q7 验收 + 边界 + 门禁
- 验收：一次失败不放大整轮重跑；一用户失败不影响他人；恢复日志解释 attempt+action。
- 测试：熔断按用户隔离；仅 provider 错误计数；熔断开→fail；unknown→立即 fail；activeWallMs 上限；恢复退避 wake_at。
- 边界：recovery-supervisor.ts（limits + unknown→fail）· runtime-circuit-breaker.ts（countsAsFailure）· durable-orchestrator-engine.ts（key=provider+user + 分类器）· agent-worker.ts（attempt deadline 960s + requeue 退避 + recovery 事件字段）。
- 门禁：tsc + 定向测试 + 无新增 lint（全量留阶段 5）。

### 移交
票 14：工具失败循环协议（承接 08 的 replan 预算）。

### 实现注记（2026-11-08）
- 退避 wakeAt 在 **Postgres claimNext（wake_at <= now）** 生效（生产延迟再 claim）；InMemory 测试双件不建模 wake_at 延迟（queued 始终可 claim，避免与测试受控时钟冲突），退避值仍写入 wakeAt 字段可测。恢复循环测试用 fake timers 推进时间。
- unknown→立即 fail、limits activeWallMs 600s/modelCycles 12、attempt deadline 960s、熔断 key=provider+userId + countsAsFailure（isProviderFailure 排除上下文溢出/应用/契约错误）落地。
- 全量验证：tsc 0 · eslint 0 errors · build:worker 0 · 全量 Vitest 回到 11 个已知确定性失败（票15/16），零新增回归。新增 recovery-circuit-policy 回归×7。
