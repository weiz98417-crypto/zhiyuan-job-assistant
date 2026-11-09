# 前端投影边界：Transcript 与 Admin/Status 分离

Type: grilling
Status: resolved
Blocked by: 10（已解除）

## Question

决定“什么内容可以进入用户 transcript”，关闭 P1-01/P1-13 的用户可见面和 A4–A6 的后续边界：

- run 状态、snapshot、event cursor、恢复动作、暂停/取消回执、review 结果是否一律只进状态条/管理后台，不进入 assistant 消息。
- 内部失败（工具连续失败、达到迭代上限、模型截断、协议不完整、定位 grounding 失败）在 transcript、status、admin 三处的展示规则。
- 引入 audience 标记（user_transcript / admin_evidence / hidden）还是继续用字符串/工具名过滤；如何兼容旧消息。
- 失败 run 的用户安全提示：完全静默、状态条提示，还是一条通用 assistant 文案；如何避免“先闪现再清空”。
- 验收：转写里不出现 run id/快照/游标/内部诊断；真实最终答案和用户需要的卡片保留；旧消息重放不复活失败气泡。

## Answer

2026-11-09 grilling 一轮，用户全部同意（Q1–Q7）。基于 [transcript-boundary-current-state.md](../research/transcript-boundary-current-state.md) 核实事实。

- **Q1 强制架构**：audience 由存储位置表达——sessions.messages = user_transcript，agent_run_events/steps/reviews/traces = admin_evidence；不加消息字段、零迁移。双层强制：写时纪律（worker 只落最终业务答案 + finalizeStoredCompletion 内部文案过滤兜底）+ 读时投影 chokepoint。死代码（surfaceEvents()/buildRunRecoveryMessage）交票 17。
- **Q2 safeMessage 分家**：TaskContractRunOutcome 加 `safeMessageAudience`——waiting_user 引导=needs_input（可落 assistant），failed 文案=internal_failure（只进证据，生成时注册）；engine 路由拒绝 internal_failure 落 transcript。
- **Q3 文案注册制**：INTERNAL_FAILURE_NOTICE_PREFIXES 单一来源（跨进程共享，web 投影可见）+ registerInternalFailureNotice 生成源精确注册；server-runner/engine/task-contract 生成点全部接线；旧前缀语义保留兼容历史消息。
- **Q4 receipt 剥离**：UserRunReceipt 剥 snapshotVersion/ownerId/fencingToken/executionEpoch/heartbeatAt/leaseExpiresAt/wakeAt；保留 eventCursor（票 10 续接）与功能 ID。口径：run id 不许出现在渲染文本，动作 payload 功能 ID 不算泄漏。
- **Q5 失败回执**：run.response_failed 接线（SSE 类型补注册）→通用 transient toast「本轮未能完成，你的输入已保留，可直接重试」；不渲染 payload 诊断、不落库、重放不复活。
- **Q6 defer_switch**：逐出 transcript——删占位气泡 + toast 通道。
- **Q7 闪现再清空**：接受 partial 撤回（保留票 05 增量体验），撤回时 Q5 toast 解释；验证后才发布因延迟不可接受而否决。

## 验证（2026-11-09）

- 新增 9 回归全绿（注册覆盖/legacy 文案/audience 分类/receipt 剥离/hook 接线源码契约）。
- 受影响套件：contract/outcome/admission/routes/failure-audience/lifecycle/production-chain/client/ticket10 共 169+100 测试绿；loop/PG 写路径 74 绿，余 2 失败为票 19 已知遗留（default_readonly/default_empty），非本票回归。
- 门禁：tsc 0 错；eslint 无新增 error（hook 剩 1 基线已有）；build:worker + Next build 通过。
