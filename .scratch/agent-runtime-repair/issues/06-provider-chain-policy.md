# 模型链与 Provider 降级策略

Type: grilling
Status: resolved
Blocked by: 02, 04

## Question

决定 ModelGateway 的链式调用与 `switch_provider` 语义，关闭 P0-04：

- 是否引入第二 provider；如果引入，顺序、成本上限、哪些任务允许降级（只读问答 / 写操作 / 面试）。
- `streamChat` / `complete` 必须真正读取 `request.chain` 和 `preferredModel`；链为空、链过滤后无候选时如何报错，不能静默回退到默认 provider。
- `switch_provider` 恢复动作是切换 provider、切换模型，还是删除该动作并只保留 retry。
- 失败分类：429/503/网络/超时/工具协议错误分别是否触发降级；降级是否改变 token/质量策略。
- 验收：provider 失败后能按链切换；单 provider 配置下 `switch_provider` 不再空转；日志能看出实际使用的模型。

## Answer

决议（grilling 三轮，用户全部同意；基于 2026-11-08 当前代码 + 研究票 04 + 仓库现行回归锁，非过时理论）。证据：[research/provider-fallback.md](../research/provider-fallback.md)；现行锁 [qwenlong-removal.test.ts](../../../src/__tests__/qwenlong-removal.test.ts) + manifest「no zhipu fallback」。

### Q1=A 单 provider（根决策）
不引入第二 provider（无「DeepSeek 整体不可用仍要答题」硬要求）。理由：仓库上一代实测 fallback 致质量漂移已砍并用测试锁死；switch_provider 当前 100% 空转；成本非变量（备选 Flash 同价位），真实成本在兼容/回归。provider 失败收敛为 retry + 熔断（08）。

### Q3 删 switch_provider 全链路 + 恢复重映射
- loop/types.ts 删 ModelRecoveryPolicy.switchProvider。
- server-runner resolveLoopChain 去掉 switchProvider 空链过滤，只按 preferredModel 排序。
- durable-orchestrator-engine:260-261 删 action==="switch_provider"→{switchProvider:true} 映射。
- agent-worker:330-336 capabilities：provider→["retry"]、上下文溢出→["compact_context"]（去 switch_provider）；tool_validation 不变。
- recovery-supervisor:8 RecoveryAction 删 switch_provider；:156-166 删 switch 分支（provider/transport 预算内→retry/transport_reconnect，超→terminal）。
- 全删不留 no-op 假接口。

### Q4 chain/preferredModel 真消费 + keyEnv + 禁静默回退
- 保留字段作诚实单条目接缝。resolveChain(request)：request.chain ?? getDefaultModelChain()；undefined 用默认，显式空数组→抛 ModelGatewayError。
- preferredModel 链内排序/筛选；过滤无候选→抛错。
- attemptModel key 按 entry.keyEnv 取（process.env[entry.keyEnv]），不再硬编码 getDeepSeekApiKey()。
- streamChat/complete 遍历解析后的链，全失败抛 lastError，不静默回退默认。

### Q5 modelUsed + 失败码可观测
provider 失败路径把 modelUsed + 失败码（status/lastError）记入 run event/日志；单 provider 日志解释「未换链（链长=1）」。recovery observation 补 modelUsed。

### Q6 测试
改写 3 个现有测试断言新行为（engine:1553/1564→retry 无 switchProvider；supervisor:37/51/119/130→retry 永不 switch、预算尽 terminal；server-agent-loop-recovery:53 去 switchProvider）；qwenlong-removal.test 保留。新增：空链抛错/preferredModel 排序筛选/过滤无候选抛错/keyEnv 取 key/单 provider 无 switch 事件/provider 失败记 modelUsed。

### Q7 验收 + 边界 + 门禁
验收：单 provider 无 switch 空转；provider 失败→retry→预算尽 terminal；显式空链明确报错；日志含 modelUsed+失败码。边界：model-gateway.ts/loop/types.ts/server-runner.ts/durable-orchestrator-engine.ts/agent-worker.ts/recovery-supervisor.ts + 3 测试改写 + 新回归。门禁：tsc + 定向测试 + 无新增 lint（全量留阶段 5）。

### 移交
票 08：run 级 retry 预算/熔断（承接 provider 失败收敛）；复核 activeWallMs 覆盖 3×900s（来自 05）。
