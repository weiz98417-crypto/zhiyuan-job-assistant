# 恢复预算、重试退避与熔断作用域

Type: grilling
Status: open
Blocked by: 05, 06, 07

## Question

决定 Agent Run 的恢复策略和熔断器边界，关闭 P0-05/P0-07：

- 哪些错误属于 provider retry、哪些属于 replan、哪些应立即 failed；`unknown` 是否还要 replan 2 次。
- retry/replan 的退避曲线、最大 attempts/cycles/wall time；180s attempt deadline 与模型流超时如何配合，避免 9–12 分钟“恢复中”。
- 熔断器 key 拆分维度（provider / provider+user / provider+model）；应用级错误、策略拒绝、契约未满足是否计入；半开探测并发。
- `switch_provider` 与熔断器的关系：provider 熔断后是否直接换链，而不是整轮重跑。
- 验收：一次失败不会放大成整轮多次重跑；一个用户的失败不影响其他用户；恢复日志能解释 attempt 与 action。

## Answer

<!-- 决议 + 错误分类表 + 预算/退避参数 + 熔断 key -->
