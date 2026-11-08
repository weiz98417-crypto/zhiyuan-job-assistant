# DeepSeek OpenAI 兼容流式、超时与限流行为研究

- 关联 ticket：03（本文件）、05（模型流策略）、06（provider 链策略）
- 研究日期：2026-11-08（DeepSeek 文档当前为 V4/V4.1 版本，页面内容会随版本变化）
- 方法：只使用一手来源——DeepSeek 官方 API 文档、DeepSeek 官方 GitHub 仓库、WHATWG Fetch/HTML 规范、MDN、Node.js undici 文档、OpenAI 官方 SDK 文档、RFC。未调用真实 DeepSeek API（无凭据，也避免产生费用）；因此文中把“文档事实”和“工程推断/建议”分开标注。
- 结论只对 `model-gateway.ts` 当前使用的 `deepseek-flash` 负责；若以后切到 `deepseek-v4-pro`，接口语义相同，限额不同。

## 0. 结论摘要

1. **DeepSeek 的流就是普通 HTTP POST + SSE**：先返回 200 响应头，推理开始前可能只发 `: keep-alive` 注释；推理开始后按 `data: {...}` 发增量，最后以 `data: [DONE]` 结束。官方**没有发布 TTFT/SLA**，并明确说请求在“未开始推理”时最多可保持 10 分钟，然后由服务端断开。
2. **`AbortSignal.timeout(60_000)` 不是连接超时，而是从创建时起算的绝对计时器**，并且挂在 `fetch` 上会覆盖响应正文读取：60s 到点会直接错误化 body，`reader.read()` 以 `TimeoutError` 拒绝。长回答被 60s 砍断是规范层面的必然结果，不是偶发。
3. **当前流式路径没有显式关闭 thinking**，而 `deepseek-flash` 默认开启 thinking（默认 effort=high）：流里先出 `reasoning_content`，再出 `content`。同时 `max_tokens=16384` 低于 thinking 模式的官方默认 64K，长思考/长回答更容易触发 `finish_reason=length`。这可能是比 60s 更主要的截断来源。
4. **`finish_reason=length` 是正常的“部分内容”返回，不是 HTTP 错误**。官方明确说此时 `content` 可能被截断。客户端应保留已生成内容并标记截断，而不是整段丢弃或触发整轮恢复。
5. **429/500/503 官方建议短暂等待后重试**；官方并发限额为 `deepseek-flash` 2500、`deepseek-v4-pro` 500（按账号，从请求发出到响应完成占一个并发）。官方未公布 QPS 具体数值，也未说明是否返回 `Retry-After`。
6. **推荐超时模型**：connect 10s、响应头 30s、首个语义 delta 120s、语义 idle 90s、传输 idle 300s、单次尝试总 backstop 900s。超时/中断时保留已收到的正文，丢弃半截工具调用，标记 `incomplete`；**已经产生输出后不自动重放请求**。

## 1. 官方文档确认的事实

### 1.1 连接建立与 SSE 帧格式

DeepSeek Chat Completion 的 `stream=true` 定义（官方 API Reference）：

> “If set, partial message deltas will be sent. Tokens will be sent as data-only server-sent events (SSE) as they become available, with the stream terminated by a `data: [DONE]` message.”

来源：<https://api-docs.deepseek.com/api/create-chat-completion>

由此可确认：

- 是**单向 SSE**，不是 WebSocket；请求是普通 POST，不能依赖浏览器 `EventSource` 的自动重连（`EventSource` 只面向 GET，且 POST 流无法从断点续传）。
- 正常结束标志是 `data: [DONE]`；**EOF 本身不等于成功**。网络中断、服务端异常都可能让 body 直接结束而没有 `[DONE]`。
- 增量为 `choices[0].delta`，文本在 `delta.content`，思考内容在 `delta.reasoning_content`。官方 delta schema 同时定义了这两个字段。

工具调用分片规则（官方 API Reference）：

> “The first chunk of each tool call carries the `id`, `type` and `function` fields; subsequent chunks only carry the function arguments.”

来源：<https://api-docs.deepseek.com/api/create-chat-completion>

这意味着**工具调用参数必须跨多个 chunk 重组**，中途断流时拿到的 JSON 可能不完整。

### 1.2 首 token 之前的等待：keep-alive 与 10 分钟上限

官方 Rate Limit 文档的 “Request Keep-Alive Mechanism” 一节写得很明确：

> “Streaming requests: Continuously return SSE keep-alive comments (`: keep-alive`)”
>
> “If the request has not started inference after 10 minutes, the server will close the connection.”

来源：<https://api-docs.deepseek.com/quick_start/rate_limit#request-keep-alive-mechanism>

SSE 规范规定以 `:` 开头的行是注释、必须被忽略：

> “If the line starts with a U+003A COLON character (:), Ignore the line.”

来源：<https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation>

对客户端设计的两个直接含义：

- **收到字节 ≠ 模型在产出**。排队阶段只有 `: keep-alive`，它只能证明 TCP/代理连接还活着，不能证明推理已经开始。
- **不能用“任意字节间隔”做首 token 超时**，否则 keep-alive 会让一个实际卡在队列里的请求一直续命到 10 分钟。需要单独的“首个语义 delta”计时器，且 keep-alive 不重置它。
- 官方没有发布首 token 延迟（TTFT）分布或 SLA；10 分钟是服务端允许的最长“未开始推理”等待，不是推荐客户端等待时间。

### 1.3 `stream_options.include_usage` 的返回形态（与 OpenAI 不完全一样）

官方 API Reference：

> “the last chunk before the `data: [DONE]` message carries the token usage statistics for the entire request in its `usage` field. Note that no separate usage-only chunk is emitted: the statistics ride on the last content chunk, whose `choices` array always contains exactly one element that carries no new content and a non-null `finish_reason`.”

来源：<https://api-docs.deepseek.com/api/create-chat-completion>

这表示：**不要假设会有一个独立的 usage-only chunk**。当前 `parseToolCallStream` 在任意 chunk 上读取 `parsed.usage`，这点是兼容的；ticket 05 重写解析器时不能照搬“最后一个 chunk 一定是纯 usage”的 OpenAI 旧习惯。

### 1.4 thinking 默认开启，且先流 `reasoning_content`

Models & Pricing 表：

> `deepseek-flash` / `deepseek-v4-pro`: “Supports both non-thinking and thinking (default) modes”

来源：<https://api-docs.deepseek.com/quick_start/pricing>

API Reference 对 `thinking` 的说明：

> “When `thinking` is omitted or `null`, the mode follows `reasoning_effort`; if `reasoning_effort` is also omitted, thinking is enabled.”

来源：<https://api-docs.deepseek.com/api/create-chat-completion>

Thinking Mode 指南：

> “Thinking mode is enabled by default, with the default effort being `high`.”
>
> “In thinking mode, the chain-of-thought content is returned via the `reasoning_content` parameter, at the same level as `content`.”

来源：<https://api-docs.deepseek.com/guides/thinking_mode>

官方流式示例也是先累加 `delta.reasoning_content`，再累加 `delta.content`。

**对当前代码的影响（代码级证据）**：

- `model-gateway.ts` 的 `StreamingChatRequest` 根本没有 `thinking` 字段（第 63–78 行）。
- `buildBody` 只在非流式请求里传 `thinking`：`...(!request.stream && request.thinking ? { thinking: request.thinking } : {})`（第 161 行）。因此**流式调用无法关闭 thinking**。
- `parseToolCallStream` 只读取 `delta.content` 和 `delta.tool_calls`（第 195–210 行），`reasoning_content` 被完全丢弃。结果是：思考阶段耗时对上层不可见，也无法作为 idle 活动信号。
- 由于 thinking 默认开启，`temperature: 0.7` 实际上被忽略（官方文档明确 thinking 模式不支持 temperature）。

这不是文档行为问题，而是当前客户端把“思考 + 回答”的总时长和 token 预算混在了一起。

### 1.5 `max_tokens` 与 `finish_reason=length`

官方 API Reference 的 `max_tokens`：

> “The value must be between 1 and 384K (393216). When not set, the default is 8K in non-thinking mode, 64K in thinking mode (128K with `reasoning_effort` set to `max`).”

来源：<https://api-docs.deepseek.com/api/create-chat-completion>

官方 Models 表：两个模型 Context 1M、Max Output 384K。来源：<https://api-docs.deepseek.com/quick_start/pricing>

`finish_reason` 官方枚举（同一 API Reference）：

> “Possible values: `stop`, `length`, `content_filter`, `tool_calls`, `insufficient_system_resource`, `aborted`”
>
> “`length` if the maximum number of tokens specified in the request was reached”
>
> “`content_filter` if content was omitted due to a flag from our content filters”
>
> “`tool_calls` if the model called a tool”
>
> “`insufficient_system_resource` if the request is interrupted due to insufficient resource of the inference system”
>
> “`aborted` if the generation was interrupted”

同一页面在 JSON mode 说明里补充：

> “the message content may be partially cut off if `finish_reason="length"`, which indicates the generation exceeded `max_tokens` or the conversation exceeded the max context length.”

由此确认：

- `length` 时**服务端会返回已经生成的内容**，不是报错、不是空响应；客户端应保留。
- `finish_reason` 除了 `stop/tool_calls` 之外还有 `content_filter`、`insufficient_system_resource`、`aborted`。后两者属于“被中断”，与网络超时一样应按不完整处理。
- `length` 也可能是**上下文长度**不够，不只是 `max_tokens` 小；ticket 13（上下文预算）会与之交叉。

关于“`max_tokens` 是否包含 `reasoning_content`”：

- DeepSeek 官方文档只说“maximum number of tokens that can be generated in the chat completion”，并给出 thinking 模式默认 64K；**没有逐字说明 reasoning 是否计入**。
- DeepSeek 官方 `deepseek-recipe` 仓库的 tokenizer 文档给出默认值解析：未指定时非 thinking 为 8192，thinking+max effort 为 131072，其他 thinking 为 65536。来源：<https://github.com/deepseek-ai/deepseek-recipe/blob/main/docs/tokenizer.md>
- 多个 DeepSeek 兼容厂商（阿里云、华为云、火山方舟）在其文档中明确写“`max_tokens` 控制模型回答和模型思维链内容长度”。这些是二手来源，但与官方默认值 64K 的设计一致。
- **结论（高置信推断，非官方逐字确认）**：在 thinking 模式下，`max_tokens=16384` 很可能同时约束 reasoning + content，长思考会先把预算吃掉，导致 content 被 `length` 截断甚至为空。ticket 05 不应继续保留“thinking 默认 + 16384”的组合。

### 1.6 429 / 500 / 503 / 网络失败语义

官方错误码页：

- `429 - Rate Limit Reached`：“You are sending requests too quickly, or have exceeded a concurrency or QPS limit.” 解决方案：“Please pace your requests reasonably.”
- `500 - Server Error`：“Our server encounters an issue.” 解决方案：“Please retry your request after a brief wait.”
- `503 - Server Overloaded`：“The server is overloaded due to high traffic.” 解决方案：“Please retry your request after a brief wait.”
- `402 - Insufficient Balance`：余额不足，不应重试。
- `400/401/422`：请求格式/鉴权/参数问题，不应重试。

来源：<https://api-docs.deepseek.com/quick_start/error_codes>

官方并发限额（按账号，不按 API Key）：

| 模型 | 并发上限 |
| --- | --- |
| `deepseek-flash` | 2500 |
| `deepseek-v4-pro` | 500 |

> “A request counts as one concurrent connection from the time it is sent until the model response is complete.”
>
> “when the concurrency limit is exceeded, you will receive an HTTP 429 error code”

来源：<https://api-docs.deepseek.com/quick_start/rate_limit>

补充事实：

- 官方**没有公布 QPS 的具体数值**，只说 429 也可能来自 QPS 限制。
- 官方**没有说明 429/503 一定返回 `Retry-After`**。HTTP 规范只规定 503 *MAY* 返回 `Retry-After`（RFC 9110 §15.6.4、§10.2.3），429 *MAY* 返回（RFC 6585 §4）。
- 网络断开不属于 HTTP 状态码，官方错误码页没有定义；客户端只能从 fetch/reader 异常判断。
- 一个被客户端放弃但仍挂着的流会继续占用并发名额，直到服务端感知连接结束。因此取消时必须真正 cancel/abort，不能只 `releaseLock()`。

RFC 来源：
- <https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.4>
- <https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3>
- <https://www.rfc-editor.org/rfc/rfc6585#section-4>

### 1.7 官方 SDK 的重试与超时基线（非 DeepSeek，但同协议、可对照）

DeepSeek 官方只建议用 OpenAI SDK 兼容方式调用，没有给出自己的超时/重试参数。OpenAI 官方 SDK 是最接近的同协议参照：

**openai-node**：

- 默认重试 2 次，覆盖连接错误、408、409、429、>=500。
- 默认 timeout 10 分钟。
- 关键一句：

> “Node.js fetch enforces independent response-header and body-inactivity timeouts, typically defaulting to five minutes, even when this timeout is longer.”

来源：<https://github.com/openai/openai-node#retries>、<https://github.com/openai/openai-node#timeouts>、`src/client.ts` 的 `timeout` 注释。

**openai-python**：

- 默认重试 2 次，覆盖连接错误、408、409、429、>=500。
- 默认 10 分钟；支持 `httpx2.Timeout(60.0, read=5.0, write=10.0, connect=2.0)` 这种分阶段超时。
- 流式读取超时抛 `APITimeoutError`：

> “When consuming a `Stream` or `AsyncStream`, read timeouts raise `APITimeoutError` and other HTTPX request failures raise `APIConnectionError`.”
>
> “Stream consumption is not automatically retried, because replaying a request could duplicate output already delivered to your application.”

来源：<https://github.com/openai/openai-python#timeouts>、<https://github.com/openai/openai-python#retries>

这两条对 ticket 05 很关键：**官方 SDK 把“连接/响应获取”和“流式读取”分开处理；流一旦开始消费，就不自动重试。**

**httpx 的超时定义**（openai-python 的底层模型）：

> “read timeout specifies the maximum duration to wait for a chunk of data to be received... If HTTPX is unable to receive data within this time frame, a ReadTimeout exception is raised.”

来源：<https://www.python-httpx.org/advanced/timeouts/>

即 `read timeout` 是**相邻 chunk 之间的空闲超时**，不是总时长。这正是 durable worker 需要的模型。

## 2. 客户端 AbortSignal/超时对正文流的实际影响

### 2.1 `AbortSignal.timeout()` 是绝对计时器

MDN：

> “The signal aborts with a `TimeoutError` `DOMException` on timeout.”

> “The timeout is based on active rather than elapsed time, and will effectively be paused if the code is running in a suspended worker, or while the document is in a back-forward cache...”

来源：<https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static>

关键点：**它只创建一次计时器，不会因为收到数据而重置**。在正常运行的 Node 进程里，它等价于从创建时刻起算的墙钟上限。

### 2.2  abort 会错误化 response body

MDN：

> “If the request is aborted after the `fetch()` call has been fulfilled but before the response body has been read, then attempting to read the response body will reject with an `AbortError` exception.”

来源：<https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal>

Fetch 标准（更权威）：

> “abort a `fetch()` call ... If `response`’s body is non-null and is readable, then error `response`’s body with `error`.”

来源：<https://fetch.spec.whatwg.org/#abort-fetch>

因此当前实现（`model-gateway.ts:129`）：

```ts
signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
```

在 60s 到点时，不只是“停止等待响应头”，而是**把已经建立好的 SSE body 直接错误化**。`parseToolCallStream` 里的 `reader.read()` 会以 `TimeoutError` 拒绝，整个 `callLLM` 抛出，已累积的 `fullText` 丢失。

### 2.3 Node/undici 的默认超时是“分阶段”的

undici `Client`/`Dispatcher` 选项：

- `connectTimeout`：建立 socket 连接，默认 **10s**。
- `headersTimeout`：等待完整响应头，默认 **300s**。
- `bodyTimeout`：**“Monitors the time between consecutive body chunks.”** 默认 **300s**，设为 0 可禁用。

来源：
- <https://github.com/nodejs/undici/blob/main/docs/docs/api/Client.md>
- <https://github.com/nodejs/undici/blob/main/docs/docs/api/Dispatcher.md>

这说明 Node 运行时本身已经提供了“连接超时 + 响应头超时 + 正文空闲超时”的分层模型，只是项目又额外套了一个 60s 的绝对 `AbortSignal.timeout`，把最外层的总时长压死了。

### 2.4 当前解析器在 abort 时的两个隐患

`parseToolCallStream`（`model-gateway.ts:169–219`）：

```ts
while (true) {
  if (signal?.aborted) break;
  const { done, value } = await reader.read();
  ...
} finally {
  reader.releaseLock();
}
```

- **没有 catch**：如果 abort 发生在 `reader.read()` 期间，异常会直接抛给 `callLLM`，部分文本丢失。
- **有竞态**：如果 abort 恰好在两次 read 之间被观察到，循环 `break` 后返回 `{ text: fullText, finishReason: "" }`，调用方会把**半截回答当成完整回答**（`server-runner.ts` 只在 `finishReason === "length"` 时报错）。
- **只 `releaseLock()`、没有 `reader.cancel()`**：body 没有被主动取消，底层连接/并发名额的释放依赖运行时和 GC；对 DeepSeek 的并发计数不友好。

## 3. 对 ticket 05 的具体建议

> 以下数值是**工程策略选择**，依据是上面“服务端允许 10 分钟排队 / keep-alive / undici 默认 10s+300s+300s / OpenAI SDK 10 分钟基线”，不是 DeepSeek 官方推荐的客户端参数（官方没有给）。

### 3.1 推荐超时模型

| 阶段 | 建议值 | 说明 |
| --- | --- | --- |
| TCP/TLS connect | **10s** | 与 undici `connectTimeout` 默认一致；失败立即换 provider/重试 |
| 响应头 | **30s** | SSE 必须先回 200 头；若实测排队时响应头也会延迟，可并入下一项 |
| 首个语义 delta | **120s** | 从请求发出/响应头到达起算；只认 `content` / `reasoning_content` / `tool_calls`，**`: keep-alive` 不重置** |
| 语义 idle（delta 间隔） | **90s** | 流中途卡死快速失败；这是 ticket 05 验收里的“模型卡顿快速失败” |
| 传输 idle（字节间隔） | **300s** | 兜底死连接；与 undici `bodyTimeout` 默认一致。有 keep-alive 时它不会触发，所以不能替代语义 idle |
| 单次尝试总 backstop | **900s（15min）** | 仅防永久挂起；16K 输出通常 600s 内足够。若 max_tokens 提到 64K，保留 900s 或按吞吐换算 |
| run 级总预算 | 由 ticket 05/06 另定 | 重试会成倍放大总时长，必须在 run 层再加一道预算 |

**不要**再使用 `AbortSignal.timeout(60_000)` 作为唯一超时。推荐实现方式：

1. 为每次尝试创建一个 `AbortController`，与调用方 signal 用 `AbortSignal.any` 合并。
2. 用一个**可重置**的 `setTimeout` 实现 connect/header/首个 delta/semantic idle 计时；每次收到语义 delta 时 `clearTimeout` 再重设。
3. 计时器到点时调用 `controller.abort(reason)`，并在本地记录 `timeoutPhase`（connect / first-delta / idle / total），不要靠异常 name 判断阶段——undici 可能把 abort reason 规整成 `AbortError`。
4. 不要给 `fetch` 传一个短命的 `AbortSignal.timeout`：这个 signal 会一直控制 body，直到流结束。

### 3.2 解析器：真正增量、可判定完整性

ticket 05 要把 `parseToolCallStream` 从“整条读完再返回”改成“边读边发 delta”，同时保留现有 `textMode: replace` 投影。建议契约：

- 每个 SSE event 解析后，立刻把**累积文本**（不是本次增量）交给投影层；`replace` 模式天然适配“发全量、覆盖显示”。
- 单独累计 `reasoning_content`，至少用于：
  - 语义 idle 计时（思考阶段也算活动）；
  - usage/观测（可选）；
  - 不要把 reasoning 拼进最终答案。
- 维护三个状态：`sawDone`、`finishReason`、`sawAnyDelta`。
- **只有 `sawDone === true` 或 `finishReason !== ""` 才算正常结束**；EOF 且两者都没有 → `incomplete`。
- 工具调用按 `index` 重组；只有 `finishReason === "tool_calls"` 且每个参数片段能 `JSON.parse` 成功时，才交给引擎执行。否则丢弃工具调用，保留文本并标记不完整。
- 忽略 `: keep-alive`，但把它作为“传输层还活着”的信号，不要当成模型进度。

### 3.3 `finish_reason=length`：保留内容，标记截断，不触发整轮恢复

建议：

- **保留** `parsed.text`，返回 `finishReason: "length"` + `truncated: true`。
- 不要像现在这样在 `server-runner.ts:313–315` 直接抛 `AssistantOutputError` 丢掉全文。
- 不要自动用相同参数重跑（同样的 `max_tokens` 大概率再次截断，且浪费一次完整调用）。
- 产品层可选择“显示已生成内容 + 提示被截断 + 允许继续生成/提高预算”；这是 ticket 05 的决策，不是外部事实。
- 若截断发生在工具调用上：**绝不执行**半截调用；按不完整处理。

### 3.4 超时/中断：保留部分正文，丢弃半截工具调用，不自动重放

建议：

- abort 时在 `finally` 里 `await reader.cancel()`（再 `releaseLock()`），主动释放连接和 DeepSeek 并发名额。
- 如果已经收到任何 `content`：保留，返回 `finishReason: "timeout" | "aborted"`，并写入 run event（前台可显示“回答未完成”）。
- 如果没有收到任何 `content` 且没有有效工具调用：按失败处理，允许重试/fallback。
- 如果已经产生输出：**不要自动重试**。OpenAI 官方文档明确说明流式消费不自动重试，因为重放会重复输出。
- `insufficient_system_resource` / `aborted` 与客户端 timeout 同等对待：保留文本、标记不完整、不执行工具调用。

### 3.5 token 预算与 thinking 配置（与 60s 同等重要）

- 在 `StreamingChatRequest` 增加 `thinking?: { type: "enabled" | "disabled" }`，并让 `buildBody` 对流式也生效。
- 两条可选路线，ticket 05 二选一：
  - **质量优先**：保持 thinking enabled，`max_tokens` 设为 **65536**（官方 thinking 默认），并把 reasoning delta 计入 idle 活动；UI 需要能承受更长的首答案时间。
  - **延迟/成本优先**：显式 `thinking: { type: "disabled" }`，`max_tokens` 保持 **16384**（已高于非 thinking 默认 8K）；首内容更快，也不再受 reasoning 挤占预算影响。
- **不要**保留“thinking 默认开启 + 16384”这个隐式组合；它是当前最可能的长回答截断源。
- `temperature` 在 thinking 模式下无效，如果保留 thinking，应删除或忽略该参数，避免误以为在调采样。

### 3.6 重试与限流策略（供 ticket 05/06 共用）

- 可重试：`429`、`500`、`503`、连接错误、响应头前的超时。当前 `RETRYABLE_STATUS` 只有 `[429, 503]`，**漏了 500**；网络错误当前直接 `break`，也建议重试。
- 不可重试：`400/401/402/422`。
- 建议最多 3 次尝试（2 次重试），指数退避 + 抖动（例如 1s、2s，cap 30s），若响应带 `Retry-After` 则优先遵循（官方未承诺一定带）。
- **首个语义 delta 之后不重试**；只做“保留部分输出 + 标记不完整”。
- 并发：`deepseek-flash` 2500 的限额对本项目通常不是瓶颈，429 更可能来自未公布的 QPS 或共享账号；不要因为“限额很高”就忽略 cancel，挂起的流会占名额。

### 3.7 与 ticket 05 验收项的对应

| ticket 05 验收 | 本研究的支撑结论 |
| --- | --- |
| 长回答不再被 60s 截断 | 60s `AbortSignal.timeout` 会错误化 body（Fetch 标准）；改为 connect/首 delta/idle + 900s backstop |
| 模型卡顿时按 idle timeout 快速失败 | 语义 idle 90s；keep-alive 不算进度，避免排队请求续命到 10 分钟 |
| 部分回答有明确截断状态 | `length` 保留 content 并标记；timeout/aborted/insufficient_system_resource 标记 incomplete；EOF 无 `[DONE]` 不算成功 |
| 不把半截工具调用当完整调用 | 只有 `finish_reason=tool_calls` + 参数可 JSON.parse 才执行 |

## 4. 不确定性与待验证

1. **`max_tokens` 是否严格包含 `reasoning_content`**：官方 API Reference 未逐字说明；官方 recipe 的默认值（thinking 64K）和多家兼容厂商文档都指向“包含”，但缺少 DeepSeek 官方一句话确认。建议 ticket 05 用一次真实长思考请求验证：设小 `max_tokens`，看 `finish_reason=length` 时 `content` 是否为空、usage 里 `completion_tokens` 与 `reasoning_tokens` 的关系。
2. **TTFT 分布**：官方未发布。120s 首 delta 是策略值，不是观测值；若线上发现正常排队经常超过 120s，应调大或改为“排队超时后异步通知”，而不是回到 60s 总超时。
3. **429/503 是否带 `Retry-After`**：文档未说明。实现应“有则用、无则指数退避”。
4. **QPS 具体限额**：官方只说可能因 QPS 触发 429，没有数字。
5. **客户端 abort 后服务端多久释放并发名额**：无文档；只能通过 cancel + 监控验证。
6. **`finish_reason=aborted` / `insufficient_system_resource` 在真实网络故障中的出现频率**：无法从文档判断；客户端仍应以 `[DONE]`/EOF 自行判定。
7. **模型别名漂移**：`deepseek-flash` 当前指向 V4.1-Flash-1017，官方保留随时切换底层版本的权利；默认 thinking、默认 max_tokens 都可能随版本变化。ticket 05 应显式传 `thinking` 和 `max_tokens`，不要依赖默认值。
8. **未做真实 API 实测**：本研究的“60s 会截断”是规范 + 代码推导，不是复现实验；ticket 05 落地后应加一个可控的慢流 mock（SSE 每 2s 一帧、总时长 > 60s）做回归。

## 5. 来源清单

DeepSeek 官方：

- Chat Completion API Reference：<https://api-docs.deepseek.com/api/create-chat-completion>
- Rate Limit & Isolation（并发、keep-alive、10 分钟）：<https://api-docs.deepseek.com/quick_start/rate_limit>
- Error Codes：<https://api-docs.deepseek.com/quick_start/error_codes>
- Models & Pricing：<https://api-docs.deepseek.com/quick_start/pricing>
- Thinking Mode：<https://api-docs.deepseek.com/guides/thinking_mode>
- Change Log：<https://api-docs.deepseek.com/updates>
- 官方 recipe（tokenizer / max_tokens 默认值）：<https://github.com/deepseek-ai/deepseek-recipe/blob/main/docs/tokenizer.md>
- 官方 recipe（streaming / StreamProcessor）：<https://github.com/deepseek-ai/deepseek-recipe/blob/main/docs/streaming.md>

规范与运行时：

- Fetch Standard, abort a fetch：<https://fetch.spec.whatwg.org/#abort-fetch>
- WHATWG HTML, Server-sent events：<https://html.spec.whatwg.org/multipage/server-sent-events.html>
- MDN `AbortSignal.timeout()`：<https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static>
- MDN `AbortSignal`（abort 后读 body 的行为）：<https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal>
- undici `Client` 选项（connectTimeout/headersTimeout/bodyTimeout）：<https://github.com/nodejs/undici/blob/main/docs/docs/api/Client.md>
- undici `Dispatcher` 选项：<https://github.com/nodejs/undici/blob/main/docs/docs/api/Dispatcher.md>

同协议 SDK 基线：

- openai-node README（retries/timeouts）：<https://github.com/openai/openai-node#retries>
- openai-node `src/client.ts`（Node fetch 的 header/body inactivity 说明）：<https://github.com/openai/openai-node/blob/master/src/client.ts>
- openai-python README（timeouts/retries/stream 不自动重试）：<https://github.com/openai/openai-python#timeouts>
- httpx timeouts（read timeout 的定义）：<https://www.python-httpx.org/advanced/timeouts/>

HTTP 语义：

- RFC 9110 §15.6.4（503）与 §10.2.3（Retry-After）：<https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.4>
- RFC 6585 §4（429）：<https://www.rfc-editor.org/rfc/rfc6585#section-4>

本仓库代码对照（未修改）：

- `src/lib/ai/model-gateway.ts:63-78`（`StreamingChatRequest` 无 thinking 字段）
- `src/lib/ai/model-gateway.ts:129`（60s 绝对 signal 挂在 fetch 上）
- `src/lib/ai/model-gateway.ts:159`（`max_tokens` 默认 16384）
- `src/lib/ai/model-gateway.ts:161`（thinking 只在非流式传入）
- `src/lib/ai/model-gateway.ts:169-219`（整条读完再返回；无 catch；仅 releaseLock）
- `src/lib/agent/loop/server-runner.ts:304-315`（length 直接抛错，丢弃全文）
