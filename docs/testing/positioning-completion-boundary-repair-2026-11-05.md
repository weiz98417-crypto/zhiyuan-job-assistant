# 职业定位生成与核验完成边界修复

日期：2026-11-05。接续全生命周期真实界面测试发现的生成截断风险；本报告记录代码级诊断与回归，不代替重建隔离 Worker 后的真实界面验收。

## 已复现问题

1. `verifyPositioningGrounding` 忽略核验模型的 `finishReason` 和工具调用，并使用自动修复截断 JSON 的共享解析器。仅返回 `{"status":"grounded","claims":[]`、`finishReason=length` 的响应被补全后当成 `grounded`。非空工具调用响应也可被当作通过。
2. `repairPositioningResponse` 只拒绝 `length` 和非空工具调用，正文中有任意问号即可满足问题条件。因此“你更愿意做访谈还是梳理流程？后续建议是”即使尾句未完，也能在事实核验通过后被返回；缺完成原因、`content_filter` 等也未被拒绝。
3. 初始 `callLLM` 从 `parseToolCallStream` 得到 `finishReason` 后将其丢弃。`length` 响应可以作为普通正文展示，截断工具调用也可进入执行分支；后续 durable 成功门槛无法再判断模型是否完整生成。

只读内存探针实际观察到以上结果，未写业务数据库。进一步构造的定向回归先运行再修复：helper 测试有 9 项精确失败；初始 runner 新回归的普通正文与工具调用 2 项失败，正常 `stop` 对照通过。

## 修复

- 核验模型必须以 `stop` 正常完成且无工具调用；否则返回 `unavailable/invalid_response`。
- 为共享 `parseLlmJsonObject`／`parseLlmJsonValue` 增加 `repairTruncated:false` 选项，核验路径使用该选项拒绝未闭合 JSON。其他调用者默认行为保持兼容。
- 修复生成必须 `stop`、无工具、无内部协议，且整段正文到达完整句义边界，再执行原有事实核验。不会因前面已有问号而放行后续半句。
- 初始 runner 在工具解析／展示前拒绝 `finish_reason=length`，复用现有 `AssistantOutputError` 路径，避免展示半句或执行截断参数。

没有修改 `durable-orchestrator-engine.ts`，没有覆盖历史测试证据，没有浏览器操作、业务库写入或外部模型调用。

## 验证

```text
npx vitest run src/__tests__/positioning-grounding.test.ts src/__tests__/llm-json-repair.test.ts src/__tests__/lifecycle-positioning-grounding.regression.test.ts src/__tests__/server-agent-loop-gate.test.ts src/__tests__/model-gateway-stream-usage.test.ts src/__tests__/model-gateway-usage.test.ts src/__tests__/server-agent-loop-recovery.test.ts --reporter=dot
```

7 文件、78 项通过。覆盖核验截断、未闭合 JSON、缺完成原因、内容过滤、异常工具调用、修复尾句、正常修复二次核验、初始正文／工具截断与正常结束对照、原 grounded 前缀和最终回执链路。

`git diff --check`、`npx tsc --noEmit --incremental false` 通过。修正导出投影类型字段后，另跑 3 个核心文件、56 项通过。

## 仍待验收

- 重建隔离 Worker 后，在真实界面重放定位输入，核对正常完成、纠错修复和失败恢复，确认没有半句成功状态。
- 初始流提前 EOF 且完全缺少 `finish_reason` 仍是独立边界；本次仅在初始 runner 拒绝明确 `length`，未扩大其历史流兼容策略。核验与修复的非流式路径已要求 `stop`。
- 事实核验不等于对话推进验证。用户已经回答的问题，修复模型仍可能换句式重复询问；“只分析，不再提问”等本轮目标也需单独的语义验收，不能仅靠有问号断言通过。
- 修复尾句检查采取保守拒绝；异常格式或无法确认完整边界的输出可能进入已有失败／恢复路径，而非发布不完整正文。
