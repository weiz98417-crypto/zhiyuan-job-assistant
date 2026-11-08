# 研究：备用模型 Provider 能力、成本与接入方式

Type: research
Status: resolved
Blocked by:

## Question

为模型链/provider 策略（ticket 06）提供外部事实，避免 `switch_provider` 继续空转：

- 当前可用的 OpenAI-compatible 备用 provider/模型（如智谱 GLM、通义 Qwen、Kimi 等），是否支持流式、原生 tool calling、图像输入、JSON/结构化输出。
- 接入成本：API key、base URL、模型名、计费、速率限制、国内网络可达性。
- 与 DeepSeek 的兼容差异（消息格式、tool_call 字段、stop reason、usage）。
- 推荐 1–2 个候选，或明确建议“不引入第二 provider，删除 switch_provider 语义”；给出理由。
- 输出：`.scratch/agent-runtime-repair/research/provider-fallback.md`，包含来源链接和对 ticket 06 的具体建议。

## Answer

完整调研（来源链接、对比表、不确定项）：[`../research/provider-fallback.md`](../research/provider-fallback.md)（调研日期 2026-11-08）。

**结论**：不建议现在引入第二 provider，`switch_provider` 应删除。

- 四家候选（智谱 GLM、阿里 Qwen、Kimi、SiliconFlow 聚合）都是 OpenAI-compatible，流式 + 原生 tool_calls + 图片 + JSON 输出基本齐备；GLM-5.3-Flash（¥0.8/¥2.8 每百万 tokens）与 Qwen3.8-Flash（约 ¥0.8/¥2.7）与本项目现用的 `deepseek-flash` 同价位，Kimi K3 贵约一个数量级。
- 真正的成本不在调用，而在协议细节：`thinking` / `enable_thinking` / `reasoning_effort` 三套开关、Kimi K3 必须回传 `reasoning_content`、Qwen 的 workspace 维 base URL 与 key 地域绑定、`max_tokens` vs `max_completion_tokens`、GLM 的 `tool_stream` 默认一次性返回 arguments、GLM 流式 usage 未确认。任何一处漏改都会让降级变成静默质量漂移。
- 仓库现状支持“删”而不是“接”：`resolveChain()` 忽略 `request.chain`、`attemptModel()` 硬编码 `getDeepSeekApiKey()`（`src/lib/ai/model-gateway.ts:117,145`）；上一代 qwen-long / 智谱 fallback 已被显式移除并用 `src/__tests__/qwenlong-removal.test.ts` 与 incident manifest 的 `no zhipu fallback` 证据要求锁死。

**对 ticket 06 的建议**：
1. 默认方案：`RecoveryAction` 删除 `switch_provider`，provider 错误只走 `retry` + 熔断（ticket 08），上下文溢出只保留 `compact_context`；`ModelChainEntry` 可作为未来接缝保留，但必须真读链或删掉 `chain`/`preferredModel` 假接口，日志记录 `modelUsed`。
2. 仅当有“DeepSeek 整体不可用仍可答题”的硬要求时，加且只加 `glm-5.3-flash` 一条：只服务只读问答与图片理解，禁止写操作与面试评分；合并前必须验证流式 usage、20 例多轮 tool_calls 行为一致、1302/1305 能分别映射退避/换链。

