# 模型流策略：超时、增量输出与截断回答

Type: grilling
Status: resolved
Blocked by: 02, 03

## Question

决定 Agent 模型调用的流式契约，关闭 P0-01/P0-02/P0-03：

- 连接超时、空闲超时、总时长上限分别如何设置；`AbortSignal.timeout` 是否只覆盖连接，正文读取如何避免 60s 绝对截断。
- 是否改为真正的增量流：`parseToolCallStream` 边读边向引擎/前端发 text delta，而不是整条读完再返回；如何保持现有 `textMode: replace` 投影和工具调用重组。
- `finish_reason=length` 时保留已生成内容还是整段丢弃；如何标记截断并避免触发整轮恢复。
- 超时/中断时是否 `reader.cancel()`，以及如何避免把半截工具调用当完整调用执行。
- 验收：长回答不再被 60s 截断；模型卡顿时按 idle timeout 快速失败；部分回答有明确截断状态。

## Answer

决议（grilling 两轮 + 2026-11-08 真实 API 实测校准，用户全部同意）。证据：[research/deepseek-streaming.md](../research/deepseek-streaming.md)（文档/规范）+ [research/deepseek-live-probe.md](../research/deepseek-live-probe.md)（3 次真实调用硬证据）。

### 核心立场
- **Q1=B 延迟/成本优先**：流式默认 `thinking:{type:"disabled"}`，`max_tokens` 保持 16384。理由：求职助手多为工具调度/抽取/短问答，thinking 收益低却拉高首答案延迟与截断风险；实测证实 `reasoning_tokens ⊂ completion_tokens` 共用预算，长思考会挤空 content。为混合路线(C)留字段与钩子，05 默认 disabled。
- **Q2=B 模块边界**：05 只修模型流读取侧契约；真增量发射（边读边发 delta 到前台）留票 10/11。实测增量收益≈4×（861ms vs 3480ms）作为 10/11 验收基线。

### 超时架构（Q3/Q7）
- 移除 `model-gateway.ts:129` 的 `AbortSignal.timeout(60s)` 绝对计时器（Fetch 标准会错误化正文）。
- 分层可重置计时器（应用层，每尝试一个 AbortController + `AbortSignal.any` 合并调用方 signal）：connect **10s** / 响应头 **30s** / 首语义 delta **120s** / 语义 idle **90s** / 传输 idle **300s** / 单次 backstop **900s**。
- 语义 delta 只认带 payload 的 content/reasoning_content/tool_calls；role-only/空 delta 帧与 `:keep-alive` 不重置首 delta/idle（实测 773ms 空窗样本）。
- 到点 abort 并记录 `timeoutPhase`（connect/header/first-delta/idle/total），不靠异常 name 判阶段。120s 首 delta 是排队容忍 ceiling（实测 TTFT 861ms）。

### 完整性/截断数据契约（Q4/Q8/Q12）
- `parseToolCallStream` 返回扩展：`{ text, toolCalls, finishReason, usage, truncated, incomplete, timeoutPhase? }`。
  - `truncated = finishReason==="length"`
  - `incomplete = (EOF 无 [DONE] 且 finishReason==="") 或 timeoutPhase 有值 或 finishReason∈{aborted,insufficient_system_resource}`
  - 三态 `sawDone/finishReason/sawAnyDelta` 判定；EOF≠成功。
  - `toolCalls` 仅 `finishReason==="tool_calls"` 且每参数片段可 `JSON.parse` 才填充/可执行；否则丢弃工具调用、保留文本、标 incomplete。
- server-runner：**删除 :313 length 抛错**；truncated→保留 text+标记（不抛错/不自动同参重跑/不触发整轮恢复）；incomplete 有 text→保留+标记；incomplete 无 text 且无有效工具→失败可重试。
- **Q12**：删除 `complete():249` 的 `|| reasoning_content` 兜底（content 空就是空，绝不让 CoT 变答案）；`toChatUsage` 透出 `completion_tokens_details.reasoning_tokens`（容忍键缺失），供观测/票13归因。
- 截断/不完整状态的前台承载面交票 10/11；05 只产出数据。

### 中断/取消（Q5）
- abort/超时 finally `await reader.cancel()` 再 releaseLock（释放 DeepSeek 并发名额）。
- 已收到 content→保留+标 incomplete；无 content 且无有效工具→失败可重试。
- **首语义 delta 后不自动重放**（避免重复输出，OpenAI SDK 基线一致）。

### 重试/限流（Q6）
- 可重试 {429,500,503,连接错误,响应头前超时}（补 500+网络错误）；不可重试 {400,401,402,422}。
- 最多 3 次尝试（2 重试），指数退避+抖动（1s/2s cap30s），有 Retry-After 优先；首 delta 后不重试。
- 边界：05 单 provider 单尝试内重试；跨 provider 切换→票06；run 级恢复预算/熔断→票08。

### thinking/temperature 接线（Q9）
- `StreamingChatRequest` 加 `thinking?:{type:"enabled"|"disabled"}`；`buildBody` 对流式也透传；流式默认 disabled。
- temperature：disabled 时 0.7 有效（保留）；enabled 时 provider 忽略（注明）。显式传 thinking/max_tokens，不依赖随版本漂移的默认值。

### run 级预算 handoff（Q11）
- 05 只管单尝试 backstop 900s；3 尝试最坏 ~2700s+退避。run 级总墙钟/重试放大/熔断交票08（复核 RecoverySupervisor activeWallMs=30min 是否覆盖 3×900s）。

### 改动边界
- `src/lib/ai/model-gateway.ts`：StreamingChatRequest.thinking；buildBody 流式 thinking；attemptModel 超时架构+重试集+退避；parseToolCallStream 完整性三态+cancel+reasoning 累计；complete() 删 CoT 兜底；toChatUsage 透出 reasoning_tokens。
- `src/lib/agent/loop/server-runner.ts`：删 :313 length 抛错，改消费 truncated/incomplete 标记。
- 新增 5 个 mock 回归（Q10）。

### 验收（Q10）
- 5 个确定性 SSE mock + fake timers：慢流>60s 不砍 / 语义 idle 快速失败 / length 保留 / 半截工具不执行 / EOF 无 DONE 不完整。
- tsc 通过 + 无新增 lint error；真实长回答 smoke（用 key，可选）佐证。

### 移交
- 票10/11：真增量发射 + 截断/状态前台承载面（基线 861ms vs 3480ms）。
- 票13：thinking prompt 侧 +26 tokens；reasoning_tokens 归因；max_tokens 按 reasoning+content 之和定预算。
- 票08：run 级总预算复核（3×900s）。
- 票06：provider 链/switch_provider（研究建议默认删 switch_provider）。
