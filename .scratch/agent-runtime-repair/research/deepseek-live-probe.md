# 实测：DeepSeek `deepseek-flash` thinking / max_tokens / TTFT（ticket 05 硬证据）

- 实测时间：**2026-11-08 20:22:59 (GMT+0800)** / `2026-11-08T12:22:59.584Z`
- 关联 ticket：05（模型流策略，本文件为其外部事实输入）、03（`research/deepseek-streaming.md`，文档推断）、13（上下文/token 预算）
- 方法：**真实调用 DeepSeek API**，Node `v24.15.0` 内置 `fetch`，共 **3 次**调用，每次 `max_tokens=1500`、独立 `AbortSignal.timeout(60_000)`。全部 HTTP 200，无重试、无 4xx。
- 密钥处理：key 由脚本 `fs.readFileSync` 本地解析 `.env.local` 的 `DEEPSEEK_API_KEY` 行取得，仅用于 `Authorization` 头。**本文件、脚本 stdout/stderr、任何日志均不含 key**；所有输出字符串经 `redact()` 过滤，并已事后校验输出不含 key 的全文/头部/尾部片段（三项均为 false）。未做任何 git 提交，未改任何源码。

## 1. 使用的精确 model 与 URL（来自代码，非猜测）

| 项 | 值 | 代码出处 |
| --- | --- | --- |
| model | `deepseek-flash` | `src/lib/deepseek-provider.ts:3` → `DEEPSEEK_VISION_MODEL` |
| URL | `https://api.deepseek.com/chat/completions` | `src/lib/deepseek-provider.ts:1` → `DEEPSEEK_API_URL` |
| 链路 | `getDefaultModelChain()` 只返回这一条 | `src/lib/ai/model-gateway.ts:21-25` |

URL **不含 `/v1`**，直接是 `/chat/completions`。别名 `deepseek-flash` **被服务端接受**：三次响应体的 `model` 字段均回显 `deepseek-flash`，无 400/422，**未触发备选 model 尝试**。

> 全仓 `src/` 内不存在其它有效 DeepSeek model 字符串（`deepseek-chat` 仅出现在 `src/__tests__/cv-import-sectioning.test.ts:34` 的 `vi.stubEnv` 里）。历史实测记录 `docs/agent-stability-investigation-2026-09-23.md:5` 也已确认 `deepseek-v4.1-flash` 返回 400、可用模型为 `deepseek-flash` / `deepseek-v4-pro`。本次结果与之一致。

## 2. 请求构造

三次共用同一 prompt（117 字符，中文多步数学应用题，正确答案 14 小时）：

> 一个水池有甲乙丙三根水管。单开甲管12小时注满，单开乙管18小时注满，单开丙管24小时排空。先同时开甲乙两管3小时，然后关闭乙管并打开丙管（甲管保持开启）。问从关闭乙管那一刻起，还需多少小时水池才能注满？请分步推理，给出精确分数答案。

body 骨架刻意对齐 `model-gateway.ts:149-166` 的 `buildBody()`（`temperature: 0.7`、显式 `max_tokens`、无 system prompt）：

```jsonc
// 调用1：省略 thinking 字段 == 应用当前的隐式默认
{ "model": "deepseek-flash", "messages": [{"role":"user","content":"<上述 prompt>"}],
  "temperature": 0.7, "max_tokens": 1500, "stream": false }

// 调用2：显式关闭 thinking
{ ...同上, "thinking": { "type": "disabled" } }

// 调用3：关闭 thinking + 流式 + usage 帧
{ ...同上, "thinking": { "type": "disabled" }, "stream": true,
  "stream_options": { "include_usage": true } }
```

**与线上配置的差异（解读时必须记住）**：应用实际默认 `max_tokens = 16384`（`model-gateway.ts:159`），本次按成本上限压到 **1500**；且 `buildBody` 只在非流式时透传 `thinking`（`model-gateway.ts:161`），所以**调用3 的 body 是当前网关无法产出的**——它测的是 ticket 03 建议的「延迟优先」目标配置，不是现状。

## 3. 三次调用指标表

| 指标 | 调用1 thinking 默认（省略字段） | 调用2 thinking disabled | 调用3 disabled + stream |
| --- | --- | --- | --- |
| HTTP 状态 | 200 | 200 | 200 |
| 响应 `model` | `deepseek-flash` | `deepseek-flash` | `deepseek-flash` |
| `finish_reason` | **`stop`** | **`stop`** | **`stop`** |
| `content` 字符数 | **698** | **1076** | **1065** |
| `content` 是否为空 | 否 | 否 | 否 |
| `content` 是否被截断 | **否**（结尾完整给出 `\boxed{14}` 与「答案：还需14小时」） | 否（完整 `\boxed{14}`） | 否（完整 `\boxed{14}`） |
| `reasoning_content` 字符数 | **847**（存在） | 0（字段不存在） | 0（无 reasoning delta） |
| `message` 字段键 | `role, content, reasoning_content` | `role, content` | —（流式 delta） |
| `usage.prompt_tokens` | **115** | **89** | **89** |
| `usage.completion_tokens` | **614** | **568** | **576** |
| `usage.total_tokens` | 729 | 657 | 665 |
| `completion_tokens_details.reasoning_tokens` | **264** | **字段不存在** | **字段不存在** |
| 顶层 `usage.reasoning_tokens` | 不存在 | 不存在 | 不存在 |
| `prompt_tokens_details.cached_tokens` | 0 | 0 | 0 |
| 响应头到达 ms | 235 | 107 | **88** |
| 首字节到达 ms | —（非流式） | —（非流式） | **88** |
| 首个语义 delta ms | — | — | **861** |
| 首个 `reasoning_content` delta ms | — | — | **null（从未出现）** |
| **首个 `content` delta ms（TTFT）** | — | — | **861** |
| 总耗时 ms | **3885** | **3480** | **3514** |
| `: keep-alive` 注释行数 | — | — | **0** |
| SSE `data:` 行数 / 网络 chunk 数 | — | — | 578 / 195 |
| 收到 `data: [DONE]` | — | — | **是** |
| `Content-Type` | — | — | `text/event-stream; charset=utf-8` |
| 距 1500 上限的余量（tokens） | 886 | 932 | 924 |

调用1 的 `usage` 原始形状（无 key，可安全归档）：

```json
{ "prompt_tokens": 115, "completion_tokens": 614, "total_tokens": 729,
  "prompt_tokens_details": { "cached_tokens": 0 },
  "completion_tokens_details": { "reasoning_tokens": 264 },
  "prompt_cache_hit_tokens": 0, "prompt_cache_miss_tokens": 115 }
```

调用2/3 的 `usage` **没有 `completion_tokens_details` 这个键**（不是值为 0，是键缺失）。

## 4. 结论

### 4.1 thinking 默认 + 小 `max_tokens` 是否截断 / 清空 content？

**本次未复现截断，也未复现空 content。** 调用1 在 `max_tokens=1500` + thinking 隐式开启下 `finish_reason=stop`，content 698 字符且答案完整正确，reasoning 847 字符。三次全部 `stop`，无一 `length`。

原因是**这道题的思考链太短**：reasoning 只花 264 tokens，content 350 tokens，合计 614，距 1500 还有 886 余量。1500 的预算根本没被吃满，所以看不到截断。

**但截断的机制被证实了**（见 4.2）：reasoning 与 content **共用同一个 `completion_tokens` 预算**。因此 ticket 03 的推断链在机制层面成立——只要 reasoning 单独逼近 `max_tokens`，content 就会被挤到 `length` 截断甚至为空。**本次实测把「共用预算」从推断升级为硬证据，但没有把「一定会截断」升级为硬证据**；后者需要一个能诱发超长思考链的 prompt 或更小的 `max_tokens`，已超出本次 ≤3 次调用的成本授权，未执行。

对 ticket 05 的可执行含义：`max_tokens` 必须按 **reasoning + content 之和**来定预算，不能只按期望答案长度定。

### 4.2 reasoning 是否计入 `completion_tokens`？—— **是，计入（硬证据）**

三条独立证据互相印证：

1. **字段语义 + 算术**：调用1 `completion_tokens=614`，其 `completion_tokens_details.reasoning_tokens=264`，隐含 content tokens = `614-264=350`。且三次调用均严格满足 `total_tokens == prompt_tokens + completion_tokens`（729=115+614、657=89+568、665=89+576）。若 reasoning 是**额外附加**计费项，`total_tokens` 必然超出 `prompt+completion`；实测没有超出，说明 reasoning 已被包在 `completion_tokens` 内。
2. **字符/token 比率交叉验证**（同一种中文+LaTeX 文风，比率应接近）：

   | 解释假设 | 调用1 content 比率 | 调用2 | 调用3 |
   | --- | --- | --- | --- |
   | reasoning 是 completion 的**子集** | 698/350 = **1.994** 字符/token | 1076/568 = **1.894** | 1065/576 = **1.849** |
   | reasoning **附加**于 completion 之外 | 698/614 = **1.137** 字符/token | 1.894 | 1.849 |

   子集假设下三次比率高度一致（1.85–1.99）；附加假设下调用1 偏离到 1.137，与另两次同文风结果矛盾。**子集解释成立。**
3. **开关对照**：关闭 thinking 后 `completion_tokens_details` 键直接消失、`reasoning_content` 字段消失、`reasoningChars=0`，而 content 反而更长（1076 > 698）。说明 thinking 开启时那 264 tokens 确实是思维链开销，且被算进了同一个 completion 计数。

**附带发现**：同一 prompt、同一 messages，thinking 开启时 `prompt_tokens=115`，关闭时 `89`——**thinking 模式给 prompt 侧带来 +26 tokens 的隐式开销**（推测为服务端注入的思考脚手架）。ticket 13 做上下文预算时不能假设 prompt_tokens 与 thinking 开关无关。

### 4.3 真实首字延迟（TTFT）

调用3（thinking disabled + stream）：

- **响应头 / 首字节：88 ms**
- **首个真正 `content` delta：861 ms ← 这才是用户可见的 TTFT**
- 首个语义 delta 与首个 content delta **同为 861 ms**（disabled 模式下没有 reasoning 阶段，`firstReasoningDeltaMs` 全程为 null）
- 流总时长 3514 ms，正常 `[DONE]` 收尾

**关键警示：首字节 ≠ 首字。** 88 ms 时到达的第一个 chunk 已经是真实 `data:` 帧（不是 `: keep-alive`），但它**不含任何语义增量**——首个语义 delta 直到 861 ms 才出现，中间有 **773 ms 的空窗**。ticket 05 的「首个语义 delta」计时器**绝不能被 role-only / 空 delta 帧满足**，否则会把 773 ms 的空窗误判为「模型已开始输出」。这与 ticket 03 §3.1 只认 `content`/`reasoning_content`/`tool_calls` 的建议一致，本次给了它一个实测的非零间隔样本。

本次 `: keep-alive` 注释行数为 **0**——因为推理立即开始，没有出现「未开始推理」的排队态。这**不否证** ticket 03 关于 keep-alive 的文档结论，只说明该现象在低延迟路径上不出现，无法用本次样本测量。

**流式 vs 非流式的收益量化**：同配置下非流式（调用2）要等 **3480 ms** 才拿到全文，流式（调用3）**861 ms** 就出首字——**感知延迟降低约 4.0×**，而总耗时几乎相同（3480 vs 3514 ms）。这是 ticket 05「改真正增量流」最直接的收益证据。

**thinking 开关对延迟的影响在本样本中很小**：非流式 3885 ms（默认）vs 3480 ms（disabled），仅差 405 ms，因为 reasoning 只有 264 tokens。**不能据此断言 thinking 总是只贵 400 ms**——长思考链下差距会按 reasoning token 数放大。

### 4.4 与 ticket 03 推断的一致性核对

| ticket 03 的论断 | 本次实测 | 判定 |
| --- | --- | --- |
| `deepseek-flash` 默认开启 thinking，返回 `reasoning_content`（§1.4） | 省略 `thinking` 时 `message` 含 `reasoning_content`（847 字符），`reasoning_tokens=264` | **证实** |
| 关闭 thinking 后不再有 reasoning | `thinking:{type:"disabled"}` → 字段消失、流式无 reasoning delta | **证实** |
| thinking 模式下 `temperature` 被忽略而非报错（§1.4） | 三次均带 `temperature:0.7`，thinking 开启那次仍 200，无 400 | **证实（不报错；是否真忽略无法从外部判定）** |
| `max_tokens` 很可能同时约束 reasoning + content（§1.5，标注为「高置信推断，非官方逐字确认」） | `reasoning_tokens ⊂ completion_tokens`，且 `total = prompt + completion` | **机制证实**（预算共用）；但**未复现**因此导致的 content 截断/为空 |
| `finish_reason=length` 是部分内容返回而非 HTTP 错误（§1.5） | 本次三次都是 `stop`，**未取得 `length` 样本** | **未验证**（仍只有文档依据） |
| 流式 usage 帧可能挂在普通 chunk 上，不能假设独立 usage-only chunk（§1.3） | `stream_options:{include_usage:true}` 确实拿到 usage（576/89/665），流正常 `[DONE]` | **证实 usage 可观测**；本次未逐帧定位 usage 落点，故「是否独立 chunk」仍未验证 |
| 推理开始前只发 `: keep-alive`，官方无 TTFT/SLA（§0.1） | 本次 keep-alive 行数 0；实测 TTFT 861 ms、首字节 88 ms | **不矛盾**，但排队态未被触发，无法据此推断排队上限 |
| `AbortSignal.timeout(60s)` 是覆盖正文读取的绝对计时器（§0.2） | 本次最长调用 3.9 s，远未触及 60 s | **未验证**（需长回答样本，属 ticket 05 实现期测试） |

### 4.5 对 ticket 05 的直接影响（代码级）

1. **`toChatUsage()` 丢掉了 reasoning 计费信息**（`src/lib/ai/model-gateway.ts:222-234`）：它只读 `prompt_tokens` / `completion_tokens` / `total_tokens`，**完全不读 `completion_tokens_details.reasoning_tokens`**。既然已证实 reasoning 计入 completion，ticket 05/13 要把这个字段透出，否则无法区分「预算被思考吃掉」与「答案本身很长」，也无法对截断做正确归因。注意该键在 thinking 关闭时**缺失**，解析必须容忍 undefined。
2. **`complete()` 的 reasoning 兜底是个潜在泄漏点**（`src/lib/ai/model-gateway.ts:249`）：`const text = (msg?.content || msg?.reasoning_content || "").trim()`。本次 content 非空所以未触发；但一旦 4.1 的机制在长思考链下把 content 挤成空串，这行会**把思维链原文当作最终答案返回给用户**。ticket 05 决定「`length`/空 content 如何处置」时必须一并处理这个兜底，不能让它把 CoT 提升为正式输出。
3. **流式路径无法关 thinking**（`model-gateway.ts:63-78` 的 `StreamingChatRequest` 无 `thinking` 字段；`:161` 只在 `!request.stream` 时透传）。调用3 证明「disabled + stream」组合服务端完全接受、TTFT 861 ms、usage 可观测。ticket 03 §3.5 的「延迟/成本优先」路线**在 API 侧已验证可行**，剩下的是纯客户端改动。
4. **超时计时器要区分三层**：本次实测首字节 88 ms、首个语义 delta 861 ms、总时长 3514 ms，三者相差近 10×–40×。ticket 03 建议的分层超时（connect / 响应头 / 首个语义 delta / 语义 idle / 总 backstop）有了实测量级支撑；单一 60 s 绝对计时器无法表达这三层。
5. **增量流的收益已量化**：861 ms vs 3480 ms（≈4×）。这可以作为 ticket 05 决议里「为什么要改真增量流」的验收基线数字。

## 5. 本次实测的边界（未证明的事）

- **未取得 `finish_reason=length` 样本**，因此「截断时服务端返回部分内容而非报错」仍只有文档依据。
- **未复现 content 为空**；4.1 的截断结论是「机制成立、症状未触发」，不要写成「已实测截断」。
- **未触发排队 / keep-alive 态**，无法验证 10 分钟排队上限。
- **未触及 60 s 超时**，`AbortSignal.timeout` 砍正文的行为仍属规范推断。
- 样本量 n=1/配置，且 prompt 简单、reasoning 仅 264 tokens；**所有 ms 数字都是单次观测，不是 P50/P95，不能当 SLA 用**。
- `max_tokens=1500` 是成本上限，**不等于**线上默认的 16384；结论迁移到 16384 时截断风险会更低，但预算共用的机制不变。

## 6. 复现方式

脚本置于 OS 临时目录（未写入仓库，避免污染工作树）：`C:\Users\Admin\AppData\Local\Temp\deepseek-live-probe-05.mjs`；原始指标 JSON：同目录 `deepseek-live-probe-05.out.json`（已校验不含 key）。脚本从仓库根 `.env.local` 解析 key，硬编码上限 `MAX_CALLS=3` / `MAX_TOKENS=1500` / `TIMEOUT_MS=60000`，遇任何非 2xx 立即停止且不重试（仅 model 别名被 400/422 拒绝时允许一次备选 model 尝试，本次未触发）。上文第 2 节已给出完整 body 与 prompt，可据此独立复现。