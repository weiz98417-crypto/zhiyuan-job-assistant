# 上下文压缩与 Token 预算策略

Type: grilling
Status: resolved
Blocked by: 05（已解除）

## Question

决定长会话的上下文裁剪策略，关闭 P1-03：

- token 估算是否改用 provider usage 或分词器；中文、英文、图片分别如何计入；图片 token 预算如何留出。
- 48k 字符（引擎）与 64k“tokens”（loop）两层阈值是否统一；是否按模型真实 context window 配置。
- 压缩粒度：按完整 Conversation Turn / assistant-tool 成对保留，还是当前按字符尾部截断；如何保留最新用户请求和任务契约。
- `ctx.slice(-15)` 是否删除；工具结果如何摘要而不丢关键证据。
- 验收：长会话不丢最新任务与工具对；不会因误估算过早压缩；图片/长工具结果有明确预算。

## Answer

2026-11-09 grilling 一轮，用户全部同意（Q1–Q5）。基于 [context-budget-current-state.md](../research/context-budget-current-state.md) 核实事实 + 2026-11 DeepSeek V4 窗口核实（1M tokens，多源一致）。

- **Q1 估算器统一**：单一 `estimateConversationTokens`——CJK 1.6 token/字、ASCII 0.3、图片固定预留 1500 token/张；provider usage 校准系数（prompt_tokens/估算值，clamp [0.5,3]）存 checkpoint 供下一轮；systemPrompt 与 ctx 同一口径。
- **Q2 预算公式**：`输入预算 = AGENT_CONTEXT_WINDOW_TOKENS(默认 1,000,000) − AGENT_MODEL_MAX_TOKENS(16384) − 安全余量(8000)`，再以 `AGENT_CONTEXT_MAX_TOKENS`（默认 200,000）封顶；engine/loop 共用；删除 48k 字符阈值、64k 常量、24k 硬压（compact_context 改为预算减半）。
- **Q3 压缩算法**：pin 永不省略——所有 system 消息（含 Durable Run Contract、digest、coach 提示词）、VERIFIED_TOOL_FACT、最新用户消息、最新工具对（call+结果）；其余按完整 turn 从最旧整组丢弃；digest 结构化、预算封顶；**锚点保留原 digest 正文（有界截断），禁止摘要链式叠加**。
- **Q4 slice(-15)**：删除——engine 与 interview coach 的盲切全部替换为同一 pin/turn 感知压缩函数。
- **Q5 usage 回流**：reasoningTokens 经 ModelUsageReport→trace observations（新增 reasoning_tokens 列 + ALTER）；`{factor, promptTokens, completionTokens, reasoningTokens, estimatedTokens, sampledAt}` 写入 after_model checkpoint context（before_model/intent_resolved/interrupted 携带），票 05→13 断点闭合。

## 验证（2026-11-09）

- 新增 7 回归全绿（估算系数/图片/校准 clamp/预算 env 推导/pin 契约与整 turn/最新消息与工具对/锚点不链式/usage 校准写 checkpoint）+ 适配 run-context 压缩测试（token 预算）。
- 受影响：engine/lifecycle/production-chain/loop/coach/trace/evidence/ticket12 共 114 测试绿；fix24+ticket09/12 真实 PG 17 测试绿。
- 门禁：tsc 0 错、eslint 0 error、build:worker + Next build 通过。
