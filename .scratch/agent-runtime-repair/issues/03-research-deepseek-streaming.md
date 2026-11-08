# 研究：DeepSeek 流式、超时与限流行为

Type: research
Status: resolved
Blocked by:

## Question

为模型流策略（ticket 05）和 provider 策略（ticket 06）提供外部事实：

- DeepSeek OpenAI-compatible SSE 的连接、首 token、空闲和总时长行为；客户端 `AbortSignal.timeout` 对正文流的影响。
- `max_tokens=16384`、`finish_reason=length`、长回答被截断时的实际表现。
- 429/503/网络断开的限流与重试语义；是否有并发/QPS 限制。
- 推荐客户端超时模型：连接超时、空闲超时、总时长上限分别取值；是否应在超时后保留部分回答。
- 输出：`.scratch/agent-runtime-repair/research/deepseek-streaming.md`，包含来源链接、结论、对 ticket 05 的具体建议。

## Answer

完整研究（来源、引文、不确定性、对 ticket 05 的逐项建议）：[research/deepseek-streaming.md](../research/deepseek-streaming.md)

结论摘要：

- DeepSeek 流是 HTTP POST + SSE，正常以 `data: [DONE]` 结束；推理开始前只发 `: keep-alive` 注释，官方允许“未开始推理”排队最长 10 分钟，未发布 TTFT/SLA。
- `AbortSignal.timeout(60s)` 是绝对计时器，且挂在 `fetch` 上会覆盖正文读取：到点错误化 body，`reader.read()` 以 `TimeoutError` 拒绝，长回答必然被砍；它不是 connect 超时。
- `deepseek-flash` 默认开启 thinking（effort=high），先流 `reasoning_content` 再流 `content`；当前流式路径无法关闭 thinking，且 `max_tokens=16384` 低于 thinking 默认 64K，长思考/长回答更容易 `finish_reason=length`。这是与 60s 并列的主要截断源。
- `finish_reason=length` 是“部分内容”返回而非 HTTP 错误；应保留文本并标记截断，不整段丢弃、不自动同参重跑。`insufficient_system_resource` / `aborted` / 无 `[DONE]` 的 EOF 同样按不完整处理。
- 429/500/503 官方建议短暂等待后重试；并发限额 2500（flash）/500（pro），按账号、从发出到响应完成占一个并发。未公布 QPS 数值，未承诺 `Retry-After`。
- 对 ticket 05 的建议：connect 10s、响应头 30s、首个语义 delta 120s、语义 idle 90s（keep-alive 不重置）、传输 idle 300s、单次尝试 backstop 900s；abort 时 `reader.cancel()`，保留已收正文、丢弃半截工具调用；首个 delta 之后不自动重试。
