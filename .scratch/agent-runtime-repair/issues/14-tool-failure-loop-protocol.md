# 工具失败、参数错误与策略拒绝的循环协议

Type: grilling
Status: resolved
Blocked by: 08（已解除）

## Question

决定 agent loop 在工具失败时如何继续，关闭 P1-02/P1-04/P1-01 的循环层：

- `JSON.parse(tc.arguments)` 失败是否立即把 validation error 作为 tool result 回灌，并附带参数 schema；禁止静默 `continue`。
- `policy_denied` 是否计入连续失败/无进展；策略拒绝达到上限时是向用户解释、请求补充授权，还是切换安全工具。
- `autoRetryCount`、`consecutiveFailures`、`maxIterations` 的关系；达到上限时生成用户安全的终态回复，而不是 `error` 触发整轮恢复。
- 工具结果 `readBackVerified`、`effectState` 与停止条件如何组合；部分成功如何保留。
- 验收：坏参数有明确回灌；策略拒绝不会空转 5 轮；工具失败不会静默变整轮重跑。

## Answer

2026-11-09 grilling 一轮，用户全部同意（Q1–Q4）。基于 [tool-failure-loop-current-state.md](../research/tool-failure-loop-current-state.md) 逐行核实事实。

- **Q1 坏参数回灌**：JSON.parse 失败不再静默 continue——yield tool_error(transient) + 向 ctx 回灌「校验错误 + 该工具参数 schema」（注册表取），consecutiveFailures++；连续 2 次走 Q3 安全终态。
- **Q2 策略拒绝计数**：新增 per-run policyDenialCount（上限 3）；三条早退拒绝路径（JD 阻塞/enforceToolPolicy/enforceToolGovernance）+ 结果分类 policy_denied 均计数；不计工具失败但计无进展；达上限→forceTextOnly 式安全解释 + 请求精确授权（LOOP_DENIAL_SAFE_REPLY），不整轮恢复。
- **Q3 上限安全终态**：consecutiveFailures>=2 / autoRetryCount>2 / maxIterations 达限不再 yield error，改 yield text（用户安全可操作文案）+ done(phase=responding)；内部诊断只进 intermediateSteps/admin。文案刻意区别于内部失败前缀（needs_input 受众，可落库、不被投影剥离）。engine 走正常 finalize，不触发整轮恢复。
- **Q4 停止条件**：维持 engine 现状（readBackVerified/effectState/已写不重跑/部分成功保留，票 07/08/11 已正确）；Q3 text+done 仍走 finalize 不绕过对账。接受。

## 验证（2026-11-09）

- 新增 3 回归全绿（坏参数回灌+schema+安全终态、拒绝 3 次授权请求、连续失败安全终态）；适配 failure-surface 3 个旧契约（error→安全 text）。
- 受影响：loop/engine/recovery/protocol/production-chain/lifecycle 共 139 测试绿；fix24 真实 PG 绿。
- 门禁：tsc 0 错、eslint 0 error、build:worker + Next build 通过。
