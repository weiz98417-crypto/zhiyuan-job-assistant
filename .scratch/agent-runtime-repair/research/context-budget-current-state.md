# 票 13 研究：上下文压缩与 Token 预算现状

日期：2026-11-09。研究代理盘点 + 主代理抽查核实（estimateTokens、slice(-15)、compactExecutionConversation、engine 阈值、getLLMContext 均逐行确认）。

## 1. Token 估算

- 唯一实现 `estimateTokens`（server-runner.ts:323-327）：CJK→"aa" 后取 length → **中文 2/字、非中文 1/字**；英文高估约 4 倍、中文相对偏低、图片按零成本；无 usage 校准。
- 调用点两套口径：415 含 systemPrompt；449/547/568/587/971/983/1026 只算 ctx——不一致。

## 2. 两层阈值

- engine：`AGENT_CONTEXT_MAX_CHARS` 默认 48000（字符），force compact 时 24000（engine:327-331）；触发源仅 provider 溢出（agent-worker.ts:393-414、supervisor:73-77，限 1 次）。
- loop：`MAX_CONTEXT_TOKENS=64000`（server-runner.ts:321），唯一使用点 447-450。
- **单位冲突**：纯中文 48k 字符≈96k 估算 tokens>64000 → engine 刚到上限，loop 第一轮就切 15 条；中文超 32k 字符即触发。
- deepseek-flash 窗口：仓库无声明。2026-11 官方 DeepSeek V4（deepseek-v4-flash/pro）为 **1M tokens 上下文**（多源一致：火山方舟/腾讯云/公开对比）。输出 max_tokens 项目内默认 16384（票 05，thinking 关闭）。
- 压到 24k 字符后仅保留尾部 72%≈17.3k 字符+digest。

## 3. 压缩算法（execution-session-service.ts:12-41）

- 纯字符预算、整条消息从尾向前保留；retainedBudget=budget×0.72；至少留最后 1 条；被省略消息每条 240 字摘要、`.slice(-digestBudget)` 从尾部截断（最早省略项先丢）作为首条 system。
- **无角色/语义保护**：任务契约是 messages[0]，最易被 omit；最新用户输入在尾部保得住；plan/factRefs 不在消息里。
- 工具结果无特殊处理；**无保留最新工具对保证**。
- digest 链式叠加（摘要的摘要）。

## 4. ctx.slice(-15)

- server-runner.ts:447-450 每轮模型调用前，超 64k 直接切 15 条：丢 messages[0] 契约、压缩 digest、早期验证事实；切后估算不含 systemPrompt。interview coach 独立路径同形代码（app/api/interview/coach/stream/route.ts:104）。

## 5. 工具结果入上下文

- getLLMContext（server-runner.ts:36-46）：llmSummary/formatResult，按 toolCtxCap 截断，默认 800；各工具 30000/12000/8000/900 等分散配置。
- 以 role=user + `<!-- tool:NAME result -->` 入 ctx；assistant tool_calls 从不写 ctx；modelMessages 把 tool 改写为 user。
- JD/简历正文：附件 contextMessages 截 16k 字符；简历全文靠 read_file。
- server-runner 不 import compactExecutionConversation（仅 engine 用）；loop 内只有 slice(-15)。

## 6. usage 回流

- gateway 已解析 prompt/completion/reasoning（model-gateway.ts:334-353）；server-runner:297-303 只转 prompt/completion/latency，reasoningTokens 丢弃。
- 仅落 agent_observations（trace），不进 events/checkpoint，不校准预算；checkpoint 的 compacted/omittedCount 无人读。

## 票 13 决策点

1. 估算器统一：CJK/ASCII 系数 + 图片预留 + usage 校准。
2. 预算公式：窗口−max_tokens−安全余量，engine/loop 单一预算；48k chars、64k 常量去留。
3. 压缩：pin 契约/最新输入/最新工具对 + 整 turn 丢弃 + digest 有界防链式叠加。
4. slice(-15) 去留。
5. usage/reasoning 回流与 checkpoint 校准。