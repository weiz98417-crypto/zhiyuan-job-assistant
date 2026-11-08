# 工具失败、参数错误与策略拒绝的循环协议

Type: grilling
Status: open
Blocked by: 08

## Question

决定 agent loop 在工具失败时如何继续，关闭 P1-02/P1-04/P1-01 的循环层：

- `JSON.parse(tc.arguments)` 失败是否立即把 validation error 作为 tool result 回灌，并附带参数 schema；禁止静默 `continue`。
- `policy_denied` 是否计入连续失败/无进展；策略拒绝达到上限时是向用户解释、请求补充授权，还是切换安全工具。
- `autoRetryCount`、`consecutiveFailures`、`maxIterations` 的关系；达到上限时生成用户安全的终态回复，而不是 `error` 触发整轮恢复。
- 工具结果 `readBackVerified`、`effectState` 与停止条件如何组合；部分成功如何保留。
- 验收：坏参数有明确回灌；策略拒绝不会空转 5 轮；工具失败不会静默变整轮重跑。

## Answer

<!-- 决议 + 错误回灌协议 + 停止条件 -->
