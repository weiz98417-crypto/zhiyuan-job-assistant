# 备用模型 Provider 调研：能力、成本与接入结论

- 关联 ticket：`04-research-provider-fallback`（本文件）、`06-provider-chain-policy`（消费方）
- 调研日期：2026-11-08（全部价格、限流、模型名以该日期各官网页面为准；此类数据变动快，超过 1–2 个月应复核）
- 方法：只采信官方文档 / 官方定价页；无法在官方页确认的，标注“未确认”，不补猜

---

## 0. 结论先行

1. **建议（默认，推荐给 ticket 06）：不引入第二 provider，删除 `switch_provider` 恢复动作**，把 provider 失败收敛为 `retry`（带退避）+ 熔断（ticket 08）。理由见 §5：当前 `switch_provider` 是 100% 空转；引入第二家的真实成本不在调用代码，而在工具调用协议、`reasoning_content` 回传、参数校验和回归测试，而这些正是本图要消除的失败面。
2. **仅当产品明确要求“DeepSeek 整体不可用时仍可答题”时，才加一条备用链**：智谱 `glm-5.3-flash`（`https://open.bigmodel.cn/api/paas/v4/chat/completions`），能力门控为“有视觉 + 有 tools + 非写操作”，并先跑通 §6 的兼容性契约测试再放量。阿里 `qwen3.8-flash` 作为备选，但端点/key 改为 workspace 维度后接入摩擦更大。

---

## 1. 仓库现状（决定“值不值得”的前提）

| 事实 | 位置 | 含义 |
|---|---|---|
| 默认链只有一条 `deepseek-flash` | `src/lib/ai/model-gateway.ts:21-25` | 没有第二候选 |
| `resolveChain()` 忽略 `request.chain`，`preferredModel` 也不读 | `src/lib/ai/model-gateway.ts:145-147`、`272-286` | 传链无效 |
| `attemptModel()` 用 `getDeepSeekApiKey()`，与 `entry.keyEnv` 无关 | `src/lib/ai/model-gateway.ts:117` | 加第二家必须改这里，否则会拿 DeepSeek key 打别家 |
| provider 错误 → `recoveryCapabilities=["retry","switch_provider"]`；上下文溢出 → `["compact_context","switch_provider"]` | `src/lib/agent/runtime/agent-worker.ts:330-336` | 每轮都会给 `switch_provider` 投票 |
| supervisor 每次 run 允许 `switch_provider` 1 次 | `src/lib/agent/runtime/recovery-supervisor.ts:156-166` | 单链下必然空转，只消耗一次恢复预算 |
| 历史：`qwen-long`（DashScope）与智谱视觉都曾作为回落，后被显式移除，并用测试锁死 | `src/__tests__/qwenlong-removal.test.ts`；`src/__tests__/fixtures/production-incident-eval-manifest.ts:1094-1096`（要求证据 `no zhipu fallback`）；`docs/SETUP.md:83,124` | 上一代 fallback 的失败模式是“静默换模型导致抽取/回答质量漂移”，团队当时的处置是**砍掉而不是修好** |

> 这张表就是 ticket 04 的核心内部证据：不是“还没接第二家”，而是“接过、删过、加了回归测试”。

---

## 2. 候选对比表

价格单位：人民币 / 百万 tokens（官方中国站价目；DeepSeek 为闲时/忙时双价）。★ = 官方文档明确支持；△ = 官方文档未确认；✗ = 不支持。

| 维度 | DeepSeek（基线） | 智谱 GLM | 阿里 Qwen / DashScope | Kimi（Moonshot） | SiliconFlow（聚合） |
|---|---|---|---|---|---|
| OpenAI 兼容端点 | `https://api.deepseek.com/chat/completions` | `https://open.bigmodel.cn/api/paas/v4/chat/completions` | `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` | `https://api.moonshot.cn/v1` | `https://api.siliconflow.cn/v1` |
| 代表模型 | `deepseek-flash`（1M ctx） | `glm-5.3` / `glm-5.3-flash`（1M ctx / 128K 输出） | `qwen3.8-flash` / `qwen3.8-max`（1M ctx） | `kimi-k3`（1M ctx）/ `kimi-k2.7-code`（256K） | 转发 DeepSeek / GLM / Qwen |
| 流式 | ★ | ★ | ★ | ★ | ★ |
| 原生 tool calling | ★（`strict` 为 Beta，需 `/beta`） | ★（`tools`/`tool_choice`） | ★ | ★（不支持已废弃的 `functions`） | ★ |
| 流式 + 工具同请求 | ★（本项目已在用） | ★，但 `tool_stream` 默认 `false`：arguments 在单个 chunk 一次性返回 | ★，`tool_stream` 为非标准参数 | ★ | ★ |
| 图像输入 | ★（`deepseek-flash` 支持图片；`v4-pro` 不支持） | ★（`image_url`，URL 或 base64） | ★（`image_url`；`qwen3.8-flash` 为多模态，另有 `qwen3-vl-plus`） | ★（K3 多模态；官方页渲染不全，标 △ 偏 ★） | ★ |
| 结构化输出 | JSON mode | `response_format:{"type":"json_object"}` ★；`json_schema` △ | `json_object` 与 `json_schema`（含 `strict`）★ | JSON Mode + `response_format`/JSON Schema ★ | ★ |
| 价格（输入 / 输出） | 未命中 ¥1 / ¥2；命中 ¥0.02 / ¥0.15；输出 ¥4 / ¥8（闲时/忙时） | `glm-5.3` ¥8 / ¥28（缓存约 ¥2）；`glm-5.3-flash` ¥0.8 / ¥2.8；`glm-4.7-flash` 免费 | `qwen3.8-flash` 约 ¥0.8 / ¥2.7（缓存 ¥0.1）；`qwen3.8-max` ¥12 / ¥36；国际站 $0.15 / $0.47 | `kimi-k3` ¥2（命中）/ ¥20（未命中）/ ¥100；`kimi-k2.7-code` ¥1.3/¥6.5/¥27 | 跟随上游 + 平台加价/套餐 |
| 限流口径 | **并发**：`deepseek-flash` 2500、`v4-pro` 500（账户级），超限直接 429，**不排队** | **并发**：按模型 × 用户权益等级（V0–V3），未公开 RPM/TPM 数值 | **RPM/TPM**：动态档（按上月消费，如 `qwen3.8-flash` 5M TPM）+ 静态档（如 `qwen-plus-latest` 15k RPM / 1.2M TPM） | 按累计充值分层，RPM/TPM/TPD 只在控制台可见；响应头带 `X-RateLimit-*` | 按套餐，可申请提升 |
| 限流错误形态 | HTTP 429 | HTTP 429 + 业务码 `1302`（用户限流）/ `1305`（平台过载） | HTTP 429 `Throttling.ResourceExhausted` / 503 `ServiceUnavailable` | HTTP 429 | HTTP 429 |
| 与本项目最大的差异 | — | 错误码是数字业务码；并发按等级；`tool_stream` 默认关 | base URL 改为 workspace 维度，**key 与地域绑定**（跨区 401）；`max_tokens` 已标记为 deprecated，推荐 `max_completion_tokens`；`enable_thinking` 非标准参数 | `temperature` 取值 `[0,1]`（OpenAI 为 `[0,2]`）；K3 **始终推理**，多轮工具调用建议回传 `reasoning_content`（Preserved Thinking） | 多一层中间商限流与计费，故障归因变难 |

---

## 3. 对 agent loop 真正有影响的 6 个兼容点

1. **思考模式参数与 `reasoning_content`**
   DeepSeek：默认开启思考，`thinking:{"type":"enabled|disabled"}` 控制，思考模式会忽略 `temperature`/`presence_penalty`/`frequency_penalty`。
   GLM：同样使用 `thinking` 字段（本项目非流式请求已经在发）。
   Qwen：开关叫 `enable_thinking`（`extra_body` 传），顶层 `thinking` 不是标准字段。
   Kimi K3：始终推理，强度用顶层 `reasoning_effort`（`low/high/max`），并建议把历史 `reasoning_content` 回传。
   本项目 `GatewayMessage` 没有 `reasoning_content` 字段，`parseToolCallStream` 只取 `delta.content`。**换到 Kimi 会静默丢思考上下文**；换到 Qwen 时非流式请求里的 `thinking` 可能被忽略或 400。

2. **工具参数分片**：DeepSeek 流式会分片；GLM `tool_stream` 默认一次性给全量 arguments；两者都能被 `parseToolCallStream` 的“按 index 拼接”吃掉，但**如果把分片当完整 JSON 提前 parse，就会在 GLM 上偶发解析失败**（现有实现是拼接，暂无此问题）。

3. **usage 帧**：本项目流式固定发 `stream_options.include_usage`。DeepSeek、Qwen、Kimi 官方文档均确认；**GLM 未在可达文档中确认**（标 △），接 GLM 前要实测，否则 Spec 18 的成本观测会归零。

4. **token 上限参数**：本项目固定 `max_tokens=16384` + `temperature=0.7`。Qwen 新模型推荐 `max_completion_tokens`，`max_tokens` 行为按模型而异；Kimi `temperature` 上限 1.0（0.7 安全，但任何 >1 的调用会 400）。

5. **图片路径**：本项目把 `DEEPSEEK_VISION_MODEL`（`deepseek-flash`）同时当文本与视觉模型。GLM 与 Qwen 都有“视觉能力绑定在特定模型”的问题，**链上必须带能力门控**，否则纯文本备用模型会接走图片请求并 400。

6. **限流语义**：DeepSeek 与 GLM 都是**并发**口径、超限即 429、不排队；Qwen 是 RPM/TPM 且分动态/静态档。现有 `RETRYABLE_STATUS = {429,503}` 对四家都成立，但 **GLM 的 1302 需要读 body 才能与 1305 区分**（用户限流该退避，平台过载该换链）。

---

## 4. 成本测算（本项目形态）

假设：单次问答 10k 输入 / 1k 输出；DeepSeek 忙时价；备用链只在 DeepSeek 429/5xx 时触发。

| 方案 | 单次成本（¥） | 若 1% 请求降级，月 10 万次的增量 |
|---|---|---|
| 仅 DeepSeek `deepseek-flash` | ≈ 0.018 | — |
| 备用 GLM-5.3-Flash | ≈ 0.011 | ≈ ¥11 |
| 备用 Qwen3.8-Flash | ≈ 0.011 | ≈ ¥11 |
| 备用 Kimi K3 | ≈ 0.22 | ≈ ¥220（且更慢、始终推理） |

结论：**成本不是决策变量**。备选 Flash 档与 DeepSeek 同价位；Kimi K3 贵一个数量级，不适合做默认兜底。

---

## 5. 接入成本与风险（代码级）

必须改：
- `attemptModel` 按 `entry.keyEnv` 取 key（现在硬编码 `getDeepSeekApiKey()`）。
- `resolveChain` 真正读 `request.chain` / `preferredModel`，并做能力过滤（视觉、tools）。
- `buildBody` 增加 provider 适配层：`thinking` vs `enable_thinking` vs `reasoning_effort`、`max_tokens` vs `max_completion_tokens`、`stream_options` 开关。
- 失败分类要按 provider 解析业务码（1302/1305、`Throttling.*`），否则“退避”和“换链”会选错。
- 回归面翻倍：工具调用多轮、图片问答、usage 统计、E2E 18 的业务质量门槛都要在两家上跑。
- 运维面：第二个 key 进 CI/部署密钥；日志要能看出 `modelUsed`（ticket 06 验收项）。

**判定**：纯代码约 1.5–3 人日；但“让第二家在工具调用与图片上不比 DeepSeek 差”的验证成本远高于此，且一旦降级，用户拿到的答案质量是静默变化的——这正是历史上 qwen-long 被删掉的原因。

---

## 6. 对 ticket 06 的具体建议

### 建议 A（推荐）：单 provider，删除 `switch_provider`
- `RecoveryAction` 移除 `switch_provider`；`agent-worker` 的 provider 分支改为 `["retry"]`，上下文溢出改为 `["compact_context"]`。
- `ModelChainEntry` / `chain` 类型可以保留为未来接缝，但 `streamChat`/`complete` 要么真正消费链，要么删掉未使用的 `chain`、`preferredModel` 字段，不留“看起来支持”的假接口。
- provider 失败统一走 `retry` + 熔断（ticket 08），日志记录 `modelUsed` 与失败码。
- 验收：单 provider 配置下不再产生 `switch_provider` 事件；429/503 只消耗 retry 预算；日志能解释“为什么没有换链”（链长 = 1）。

### 建议 B（仅当有可用性硬要求）：只加 GLM-5.3-Flash 一条
- 链：`[deepseek-flash(primary), glm-5.3-flash(fallback)]`；fallback 仅允许“只读问答 + 图片理解”，禁止写类工具与面试评分（质量口径未对齐前）。
- 门控：请求含 `image_url` 时只允许视觉条目；`tools` 非空时只允许 tool-capable 条目。
- 前置门槛（不通过就不合并）：① GLM 流式 `include_usage` 实测有 usage；② 多轮 tool_calls 回放 20 例与 DeepSeek 行为一致；③ 1302/1305 能分别映射到“退避/换链”；④ 降级率与答案质量进入 eval（ticket 18）。
- 不选 Qwen 作为第一条备用：workspace 维度 base URL + key 地域绑定 + `max_completion_tokens` 迁移，接入摩擦高于 GLM；其优势（`json_schema` strict、文档化 TPM）本项目的 agent 主链路暂时用不到。
- 不选 Kimi：价格高一个数量级、始终推理、需回传 `reasoning_content`。

---

## 7. 不确定项（必须实测或复核）

- GLM 流式 `stream_options.include_usage` 是否生效：可查文档中未确认（△）。
- GLM 是否支持 `response_format:{"type":"json_schema"}`：可达文档只写了 `json_object`。
- 智谱并发等级的具体数值：官方只给“按用户权益等级 × 模型”，具体数字需登录控制台看；免费模型（GLM-4.7-Flash）并发极低，不能当生产兜底。
- DashScope 旧域名 `dashscope.aliyuncs.com/compatible-mode/v1` 是否仍长期可用：官方已改为 `{WorkspaceId}.{region}.maas.aliyuncs.com` 并建议迁移，旧域名未给出下线日期。
- Kimi K3 的图片输入细节：官方 chat 文档页在抓取时渲染不全，能力以控制台/实测为准。
- 所有价格：2026-11-08 抓取，含闲时/忙时与缓存折扣差异，实际账单以控制台为准。

---

## 8. 来源

官方（主）
- DeepSeek 定价（模型、上下文、图片能力、单价）：https://api-docs.deepseek.com/zh-cn/quick_start/pricing
- DeepSeek 限流（并发 2500/500、429 不排队）：https://api-docs.deepseek.com/zh-cn/quick_start/rate_limit
- DeepSeek Tool Calls（含 `strict` Beta、思考模式工具调用）：https://api-docs.deepseek.com/zh-cn/guides/tool_calls/
- DeepSeek 思考模式参数行为（忽略 temperature 等，第三方整理官方原文，用作交叉核对）：https://omidsaffari.com/zh-cn/blog/deepseek-v4-zh-cn
- 智谱 快速开始 / 端点：https://docs.bigmodel.cn/cn/api/introduction ；https://docs.bigmodel.cn/cn/guide/develop/http/introduction
- 智谱 OpenAI 兼容说明：https://docs.bigmodel.cn/cn/guide/develop/openai/introduction
- 智谱 模型概览（上下文/输出/模态）：https://docs.bigmodel.cn/cn/guide/start/model-overview
- 智谱 定价：https://docs.bigmodel.cn/cn/guide/start/pricing
- 智谱 结构化输出（`json_object`）：https://docs.bigmodel.cn/cn/guide/capabilities/struct-output
- 智谱 视觉输入（`image_url`、base64）：https://docs.bigmodel.cn/cn/guide/capabilities/vision
- 智谱 Function Calling：https://docs.bigmodel.cn/cn/guide/capabilities/function-calling
- 智谱 速率限制（并发口径、1302/1305）：https://docs.bigmodel.cn/cn/api/rate-limit
- 阿里百炼 OpenAI Chat 兼容（工具+流式、`tool_stream`、`max_completion_tokens`、`response_format`、`include_usage`）：https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions
- 阿里百炼 兼容性说明（workspace 端点、参数差异）：https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
- 阿里百炼 限流（动态/静态 RPM/TPM、429/503 错误码）：https://help.aliyun.com/zh/model-studio/rate-limit
- 阿里百炼 模型价格：https://www.alibabacloud.com/help/zh/model-studio/model-pricing
- Kimi 对话 API（能力、模型）：https://platform.kimi.com/docs/api/chat
- Kimi 定价：https://platform.kimi.com/docs/pricing/chat ；https://platform.moonshot.cn/docs/pricing/chat
- Kimi 从 OpenAI 迁移（`temperature` 区间、usage 帧、`functions` 不支持）：https://platform.moonshot.cn/docs/guide/migrating-from-openai-to-kimi
- Kimi K3 定价与能力说明：https://platform.kimi.com/docs/pricing/chat-k3
- Kimi 流式输出（`include_usage`、思考模型 `reasoning_content` 回传）：https://platform.kimi.com/docs/guide/utilize-the-streaming-output-feature-of-kimi-api
- Kimi 速率限制（按累计充值分层、`X-RateLimit-*`）：https://www.kimi.com/help/kimi-api/api-rate-limits
- SiliconFlow OpenAI 兼容：https://docs.siliconflow.cn/cn/api-reference/chat-completions/chat-completions

二手（仅用于交叉核对，不单独作为依据）
- Qwen3.8 系列价格与多模态定位：https://developer.aliyun.com/article/1772330 ；https://api.koalaapi.com/blog/qwen3-8-max-flash-selection-api-guide
- GLM 并发等级与 1302 现象：https://m.blog.csdn.net/Topfogking/article/details/160262695
- Kimi 工具 schema `required` 必填的实测报告：https://blog.csdn.net/2601_95893112/article/details/162146564

仓库内证据
- `src/lib/ai/model-gateway.ts`（链解析、key 解析、body 组装、SSE 解析）
- `src/lib/agent/runtime/agent-worker.ts:318-350`（provider 分类与 `recoveryCapabilities`）
- `src/lib/agent/runtime/recovery-supervisor.ts:156-166`（`switch_provider` 预算）
- `src/__tests__/qwenlong-removal.test.ts`、`src/__tests__/fixtures/production-incident-eval-manifest.ts:1094-1096`、`docs/SETUP.md:83,124`（历史 fallback 移除与锁死）
