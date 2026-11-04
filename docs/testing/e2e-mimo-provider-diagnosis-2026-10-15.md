# MiMo E2E Provider 诊断与合成 Probe — 2026-10-15

本次仅使用虚构的 `Demo status / Status: Ready` 短文本，模型保持 `mimo-v2.6-flash`，未发送真实页面、用户数据、生产来源材料。Key 仅由进程 stdin 传入，没有写入代码或证据。原 corrected14 报告、业务代码及正在运行的 `e2e.config.ts` 均未修改。

## 已证实与未证实

当前原报告中的两条 `Failed to process successful response` 不能归为 JSON schema 不兼容：本地模拟 HTTP200 的响应流读取 TypeError 可以精确复现该文案，而 HTTP200 完整无效 JSON 得到的是 `Invalid JSON response`。真实 MiMo 小样没有重现原响应体错误，因此实际 cause 仍未知，应保留网络/响应体读取问题候选，不能宣称已修复。

MiMo 官方兼容文档明确 thinking 默认为 enabled；真实响应也包含 reasoning tokens。通过 `transformRequestBody` 加 `thinking:{type:'disabled'}` 后样本 reasoning tokens 都为0。部分样本更快，但关闭 thinking 的一个样本仍花30.5秒，其中响应头8.1秒、响应体读完30.5秒，说明延迟存在其他因素。

`supportsStructuredOutputs:true` 发 `json_schema`，首轮实际 MiMo 返回HTTP200、合法闭合agent-judgment-2、4.1秒且无schema warning。后续三次验证均遇429，尚未证明稳定性。`json_object` 样本出现protocolVersion漂移，关闭thinking单独不能解决格式稳定；严格客户端validator能够拒绝该错误，未放宽判定。

## 版本与源码证据

- AI SDK `7.0.140`，`@ai-sdk/openai-compatible` `3.0.0`，provider-utils `5.0.0`，Node `24.15.0`。
- `node_modules/@ai-sdk/provider-utils/src/post-to-api.ts:141` 调用成功响应handler；其catch只将非Abort/非APICallError错误包装为 `Failed to process successful response`，保留cause。
- `node_modules/@ai-sdk/provider-utils/src/response-handler.ts:106` 首先await response.text；JSON/schema失败在115附近产生 `Invalid JSON response`。
- `node_modules/@ai-sdk/openai-compatible/dist/index.js:457` 默认supportsStructuredOutputs=false；579附近选择json_schema或json_object；482附近应用transformRequestBody。
- `node_modules/e2e/dist/agent/model/sdk.js:93` 使用Output.object并做客户端validator；两种provider配置都保留此检查。
- `node_modules/e2e/dist/agent/invocation.js:20` judge maxOutputTokens=8192；207附近传入assert剩余deadline。原配置judgmentTimeout=60000包含观察耗时，不仅是模型生成。
- `node_modules/e2e/dist/internal/errors.js:28` 对最终报告提取摘要message，原2条报告没有展开底层cause，不能逆推出实际连接错误。

官方文档：[MiMo OpenAI Chat Completions compatibility](https://mimo.mi.com/docs/en-US/api/chat/openai-api)。文档确认thinking默认与disabled枚举；json_schema在此项的验证依据是实际HTTP200小样，不能凭文档页面折叠内容推断支持全部JSON Schema。

## 实际 Probe 结果

第一轮5次真实请求只保存在执行工具输出中，发生于加 `--output` 参数之前；下表单独列出，不能冒充后续JSONL原始证据。其schema包装未传自定义validator，故同时记录outputValid；之后第二轮补入与E2E同等的闭合对象validator。

| 第一轮配置 | 耗时 | HTTP | reasoning tokens | outputValid | 观察 |
| --- | ---: | ---: | ---: | --- | --- |
| json_object / thinking省略 1 | 44.868s | 200 | 16 | true | headers8.238s，body44.835s |
| json_object / disabled 1 | 5.934s | 200 | 0 | false | protocolVersion变为1.0 |
| json_object / thinking省略 2 | 7.740s | 200 | 21 | false | protocolVersion变为agent-judgment-2/v1 |
| json_object / disabled 2 | 1.408s | 200 | 0 | true | 合法对象 |
| json_schema / disabled 1 | 4.070s | 200 | 0 | true | 合法对象，无schema warning |

持久证据是 `.private/production-rerun-20261015/evidence/mimo-provider-synthetic-probe.jsonl`，含2次本地模拟与7次真实请求。日志仅记录合成输出、耗时、usage、状态和去敏cause；不记录认证头。

| 第二轮配置 | 耗时 | HTTP | 结果 |
| --- | ---: | ---: | --- |
| 本地HTTP200损坏响应流 | 0.032s | 200 | AI_APICallError: Failed to process successful response，cause为合成TypeError |
| 本地HTTP200无效JSON | 0.002s | 200 | AI_APICallError: Invalid JSON response，cause为JSON解析失败 |
| json_object / thinking省略 1 | 5.947s | 200 | 合法对象；20 reasoning tokens |
| json_object / disabled 1 | 4.630s | 200 | validator拒绝protocolVersion=agent-judgment-2-v1；AI_NoObjectGeneratedError |
| json_object / thinking省略 2 | 6.972s | 200 | 合法对象；8 reasoning tokens |
| json_object / disabled 2 | 30.532s | 200 | 合法对象；0 reasoning tokens，body传输耗时显著 |
| json_schema / disabled 1 | 0.149s | 429 | 限流，未取得模型输出 |
| json_schema / disabled 2 | 0.178s | 429 | 限流，未取得模型输出 |
| json_schema / disabled 3 | 0.303s | 429 | 限流，未取得模型输出 |

三个429为这轮原始事实，没有重试掩盖。Probe现已加首个429立即停止，后续先等主流程空闲再以单case运行。此次没有观察到原4条60s超时，也没有复现原2条provider响应体错误，不能关闭这些技术失败。

## 独立候选配置

新增 `.private/production-rerun-suite/e2e.mimo-structured-candidate.config.ts`：继承当前base配置，保持acting model、站内模型、60秒judgmentTimeout和全部断言，只替换E2E judge为同一mimo-v2.6-flash的 `json_schema + thinking disabled` 实例。尚未用于生产验收，也不标记为已稳定修复。

新增 `mimo-provider-probe.mjs` 支持无密钥本地模拟、stdin传key、--case=单独选择、--output=去敏JSONL，以及严格输出validator。脚本syntax检查通过；候选配置文件定向TypeScript检查0诊断。继承的base自身credential环境变量存在原有类型不匹配，候选通过E2EConfig类型声明继承；未改base处理。

下一个可验证动作：主流程MiMo请求空闲后，单次 `--case=schema-disabled-2` 和 `--case=schema-disabled-3` 完成稳定性小样；随后用候选judge重新执行原6个技术失败，生成独立报告，保留原attempt。语义问题仍按实际回答独立判定，不能靠provider改善消除原业务遗漏。
