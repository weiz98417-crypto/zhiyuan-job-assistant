# 测试基线失败根因研究：lifecycle×5 / evaluate_jd×1 / manifest×1（票 16）

- 关联 ticket：`16-test-baseline-recovery`（本研究只做调查，不改源码、不做 git 写、不读 `.env*`、不碰 5432）
- 日期：2026-11-08（Asia/Shanghai）
- 分支：`fix/agent-runtime-reliability`（HEAD `a2e21ec`）
- 范围：3 组共 7 个确定性失败。handoff×2（票 19）不在本次范围。
- 方法：定向 vitest 复现 + 源码/测试/git 历史只读考证 + 一次性 .scratch 复现脚本 dump 真实事件序列（脚本已删除，dump 结果摘录于下文）。

## 0. 结论速览

| 组 | 失败数 | 分类 | 修哪里 |
|---|---|---|---|
| A lifecycle-positioning-delivery | 5 | **测试契约更新**（5/5） | 改 `src/__tests__/lifecycle-positioning-delivery.test.ts` 的失败路径断言，适配 ea19f3a 确立的「失败诊断只进 admin 证据通道」边界 |
| B server-agent-model-read-tools | 1 | **源码回归**（源码未跟上已定的只读契约） | 改 `src/lib/agent/tools/action/evaluate-jd.ts:30-49`，从 `runDurableJDEvaluation` 改为只读 `evaluateJobDescription` |
| C production-incident-eval-manifest | 1（内含 2 个漂移标记） | **测试契约更新**（fixture 标记漂移） | 改 `src/__tests__/fixtures/production-incident-eval-manifest.ts:1183,1200` 两个 testIds 指向改名后的现存用例 |

关键历史事实：commit `ea19f3a`（"fix(runtime): terminal failure audience and projection"，即票 05/07 期间的有意变更）一次性做了三件事：
1. engine 终态分支改为 `assistantText=""` + `publishText("",true)` + `run.response_failed` 事件 + 泛化 `userSafeSummary`；
2. **更新了** `server-agent-model-read-tools.test.ts` 的契约为「evaluate_jd 只读」，**但没有改** `evaluate-jd.ts` 源码（`git show ea19f3a -- src/lib/agent/tools/action/evaluate-jd.ts` 为空）→ B 组是源码掉队；
3. 把 `agent-production-chain-regressions.eval.test.ts:144` 的用例改名，**但没有同步** manifest fixture 的两个 testIds → C 组漂移；同时它只更新了 lifecycle-positioning-delivery 的第 1 个用例，其余 5 个失败路径用例的旧断言被遗留 → A 组漂移。

---

## A. lifecycle-positioning-delivery.test.ts ×5 —— 测试契约更新

### A.1 复现

```bash
npx vitest run src/__tests__/lifecycle-positioning-delivery.test.ts
# 9 tests | 5 failed | 4 passed（无需 PG；InMemoryAgentRunStore + mock）
```

### A.2 逐用例：期望 vs 实际

测试 harness：`execute()` 用 mock `saveConversation` 捕获落库消息（test:34-35），`exhausted=true` 注入 `budgets.actionAttempts.safe_tool_replan: 2`（test:32-33）触发恢复耗尽。grounding 被 mock 为恒 `grounded`（test:11），因此 5 例全部走 **contractFailureExhausted → response_delivery** 分支，而非 grounding 分支。

| # | 用例（test 行号） | 旧断言期望 | 实际（复现 dump 证实） |
|---|---|---|---|
| 1-3 | it.each「does not mark a summary successful…」×3 个请求（test:62-73） | :71 saved assistant `.not.toContain("收束成阶段结果")`；:72 最后一个事件 `payload.event.content` 含「未能生成有效」 | saved 只有 `["user","user"]`（prior 用户轮 + 本轮用户轮），**无任何 assistant** → `findLast(...)?.content === undefined`，`.not.toContain(undefined, string)` 直接抛 "invalid combination"。最后事件是 `run.model_output_complete`（payload 只有 completionId/charCount/toolResultCount，**无 `.event`**）→ :72 也必挂。流式文本序列为 `["我先把这轮自我定位收束成阶段结果。建议找个目标JD核验。", ""]`（先闪现后清空）；「未能生成有效」诊断现在只在 `run.response_failed.payload.message` 里 |
| 4 | 「does not turn repeated generic completion…」（test:90-101） | :98 saved assistant 含「未能生成有效」；:100 存在 text 型 `run.ui_event` | saved assistant 是 **prior 历史里的旧消息**「你过去做过哪些工作？」（本轮未追加任何 assistant）。`textContents === []`：「操作完成。」被 :850 `isGenericCareerPositioningCompletion` 拦截从未发布，终态 `publishText("",true)` 因 `content===streamedText===""` 是 no-op（engine:750）→ **一个 text 事件都没有**，:100 也必挂。:95 outcome=failed、:96 checkpoint contractEvaluation 均通过 |
| 5 | 「rejects an unsupported personal skill claim…」（test:103-108） | :107 saved assistant `.not.toContain("你精通React")` | saved 只有 `["user","user"]`，assistant 为 undefined → 同 #1 的 invalid-combination 抛错。「你精通React…」被 :852 `hasUnsupportedPositioningClaims` 拦截从未流式发布（:106 通过）；`textContents === []` |

5 例共同点：`outcome==="failed"` 全部成立；`run.response_failed` 事件全部存在且 payload 为
`{ toolName: "response_delivery", category: "permanent", recoverable: false, message: "本轮未能生成有效且符合任务要求的回答，已停止自动恢复。原始输入仍保留，请重试本轮。" }`；
`run.contract_evaluated` 为 `{ canClaimSuccess:false, outcome:"failed", unmetCriteria:["next question or guidance response generated"] }`。

### A.3 源码路径（现行有意行为，file:line）

`src/lib/agent/runtime/durable-orchestrator-engine.ts`：
- :1162-1163 `contractRecoveryExhausted = safe_tool_replan >= 2`；`contractFailureExhausted`。
- :1176-1179 耗尽 → `terminalToolFailure = { toolName:"response_delivery", message:"本轮未能生成有效…" }`，`assistantText = ""`。
- :1130-1136 grounding 失败分支同样 `assistantText=""`（本组未触发，但行为一致，由 grounding 回归测试锁定）。
- :1185-1187 任何 terminalToolFailure → `assistantText=""; publishText("",true)`（清空已流式文本）。
- :749-757 `publishText`：`content===streamedText` 时 no-op（解释 #4/#5 零 text 事件）。
- :1202-1211 只有 `assistantText.trim()` 非空才投影 assistant 消息 → 失败轮**不落 assistant**。
- :1341-1352 `finalizeStoredCompletion` 主动过滤失败 completion 的 assistant 文本；:1358 `completion.assistantText = undefined`（失败时）。
- :1365-1373 失败诊断写入 **`run.response_failed` 事件**（admin 证据通道）。
- :1408 `saveConversation` 仍被调用——**用户轮保留**，只少 assistant。
- :1409 终态 text 补发仅限 `succeeded/waiting_user/cancelled`。
- :1594-1605 `permanentToolObservation` → 泛化 `userSafeSummary:"这次操作未能完成。"`（run 结果/observation 通道，非 transcript）。

用户侧投影边界（证明「静默 transcript」是系统一致行为，不是 engine 单点丢失）：
- `src/lib/agent/run-recovery-message.ts:4-6` `isInternalFailureNotice` 正则明确包含「本轮未能生成有效…」；:55-64 `ensureTerminalRunFeedback` 在终态把此类消息从 transcript 清除。
- `src/lib/agent/runtime/run-event-projection.ts:65-75` `run.response_failed` 对用户投影为 `{}`；:191-197 text 中的内部失败文案投影为 `""`。
- `src/components/agent/use-agent-conversation.tsx:517,602,617` 终态调用 `ensureTerminalRunFeedback`；:636 客户端只消费 `run.ui_event`/`run.status_changed`，`response_failed` 不进 transcript。
- 用户可见的失败信号 = run 状态（`src/components/agent/AgentRunToolbar.tsx:27` `failed:"失败"`）。

新契约已被 4 套同期回归测试**明确锁定**（它们都通过）：
- `src/__tests__/durable-orchestrator-engine.test.ts:953-966`：失败轮 `savedConversation.filter(assistant) === []`、所有 text 事件内容为空、诊断只在 `run.response_failed`。
- `src/__tests__/lifecycle-positioning-grounding.regression.test.ts:187-194,230-236`：`contents.at(-1)===""`、`response_failed.payload` 含诊断、`JSON.stringify(saved)` 不含诊断。
- `src/__tests__/agent-production-chain-regressions.eval.test.ts:144-184`：改名后的用例断言「不注入 assistant notice」。
- `src/__tests__/agent-runtime-protocol-regressions.test.ts:264-276`：失败气泡不进用户 items API。

### A.4 判定与修法

**分类：5/5 测试契约更新。** 失败路径**不再**向用户 transcript 交付任何失败文案（无论内部诊断还是安全提示）；「未能生成有效」降级为 `run.response_failed` 的 admin 证据。这不是「该交付的用户安全提示丢了」：用户轮保留、流式文本清空、run 状态 failed、observation 通道有泛化 userSafeSummary，且与 4 套绿测试一致。

建议新断言（保持原测试意图：不伪造成功、不展示编造内容、失败可诊断）：
- it.each（test:71-72）改为：
  - `expect(result.saved.filter(m => m.role === "assistant")).toEqual([])`（prior 无 assistant）；
  - 最后一个 **text 型 ui_event** 的 content `=== ""`（收束文案被撤回，不是最后事件——最后事件是 model_output_complete）；
  - `expect(result.events.find(e => e.type === "run.response_failed")?.payload).toMatchObject({ toolName: "response_delivery", message: expect.stringContaining("未能生成有效") })`。
- generic-completion（test:97-100）改为：
  - saved 的 assistant 集合等于 prior 的 assistant（`["你过去做过哪些工作？"]`，即未追加新 assistant）；
  - 「未能生成有效」断言移到 `run.response_failed.payload.message`；
  - :100 改为「从未发布非空 text」：text 型 ui_event 为空数组（或 every content 为空）。
- skill-claim（test:107）改为：`expect(result.saved.filter(m => m.role === "assistant")).toEqual([])`；:106 保留；可加 response_failed 存在性断言。

**留给主代理的边界决策（不在本票擅自定）**：失败 run 是否应有一条通用用户安全 assistant 文案/状态条提示，是票 `11-transcript-projection-boundary`（open）的保留问题（其 Question 明确列了「完全静默、状态条提示、还是一条通用 assistant 文案」）。若主代理决定补对外失败告知，那是票 11 的源码变更，本组测试届时改断言为该安全文案；**按当前已决议边界，票 16 应更新测试而非改 engine**。

---

## B. server-agent-model-read-tools.test.ts ×1 —— 源码回归（只读契约已定，源码未跟上）

### B.1 复现

```bash
npx vitest run src/__tests__/server-agent-model-read-tools.test.ts
# 2 tests | 1 failed | 1 passed（纯 mock，无需 PG）
```

失败：`never dispatches the read-only JD tool through the durable persistence pipeline`
- 断言（test:53）：`runDurableJDEvaluation` **不被调用** → 实际被调 1 次（参数 principal + {jdText,…} + {signal}）。
- 断言（test:54-56）：`evaluateJobDescription` 被以 `objectContaining({ jdText: any String })` 调用 → 实际 0 次。
- test:52 `result.success===true` 与 :57 无 fetch 均通过。

### B.2 证据链

- 源码：`src/lib/agent/tools/action/evaluate-jd.ts:30-49` server 分支仍 `await runDurableJDEvaluation(context.principal, {...}, { signal })`（:32）。
- 只读分类早已定案：`src/lib/agent/tools/action-tool-risk.ts:87-93` `evaluate_jd` = `risk:"read-only"`, `targets:[]`, summary 明文 "**Legacy JD evaluator returns assessment data without durable persistence**", `requiresVerifiedWrite:false`（commit `0d6e2bd` 引入，早于 ea19f3a）。对照 `evaluate_jd_full` :94-100 才是 high-risk-write 持久化路径。
- `runDurableJDEvaluation` 确有写副作用：`src/lib/server/durable-jd-evaluation.ts:97`（写简历匹配偏好 setResumeMatchingPreference）、:140-153（persistJDEvaluation 落报告/JD + 读回校验）。只读工具走它 = 声明 read-only 却执行持久化写入，契约矛盾真实存在。
- 测试契约在 `ea19f3a` 被**有意**从「uses durable JD evaluation for the legacy evaluation alias」改为现名（git show 可证），同 commit 未触碰 evaluate-jd.ts。票 02 基线文档早已登记：「evaluate-jd.ts:32 源码未跟上，联动 18」（`.scratch/agent-runtime-repair/issues/02-worktree-baseline.md:25`）。

**分类：源码回归**（测试是正确的新契约；源码掉队）。修源码，不改测试。

### B.3 只读化改法（签名/返回对齐）

目标 service：`src/lib/server/jd-evaluation-service.ts:69-72`
```ts
evaluateJobDescription(input: JDEvaluationInput, options?: { completion?: JDEvaluationCompletionAdapter }): Promise<JDEvaluationResult>
```
- `JDEvaluationInput`（:18-30）：`jdText: string` **必填**；`language?`；`cvText?`/`cvSource?`；**`signal?` 在 input 内**（不是第二参数）；无 principal、无持久化。
- 返回 `JDEvaluationResult`（:32-59）：company/role/archetype/overallScore/legitimacy/blocks/scores/keywords/fullMarkdown…（无 reportNum；handler 直接 `data: result` 透传即可满足测试 mock）。

现成参照实现：`src/app/api/evaluate/route.ts:27-37`（同为只读路径）——`loadJDResumeEvidence(principal, cvVersion)` 只读取简历证据 → `evaluateJobDescription({ jdText, language, cvText, cvSource, signal })` → 返回 `{ reportNum: 0, ...result }`，不落库。

建议 evaluate-jd.ts server 分支改法：
1. 文本输入（hasText）：`const result = await evaluateJobDescription({ jdText, language, signal: context.signal })`；如需保留 cvVersion 语义，先 `loadJDResumeEvidence(context.principal, cvVersion)` 只读加载 cvText/cvSource（照抄 route.ts:27-33）。
2. 图片/URL 输入（测试未覆盖，保持只读）：图片用 `inspectDocumentImages(images, { preferredDocumentType:"jd", signal })`（`src/lib/server-image-intake.ts:478`，durable 管线同款只读 OCR）；URL 用 `fetchJDTextFromUrl(url, signal)`（`src/lib/server/durable-jd-evaluation.ts:265` 导出的纯读取函数）。提取后再走第 1 步。注意：测试对 durable-jd-evaluation 的 vi.mock 只提供 runDurableJDEvaluation/DurableJDEvaluationInputError，若从该模块新增 import，未被测试路径调用即可（vitest factory mock 缺名导出为 undefined，调用才炸）；更稳妥是把 URL/图片提取放到独立只读模块或接受 need_user_input 降级。
3. 错误映射：`evaluateJobDescription` 对短文本抛普通 Error（jd-evaluation-service.ts:73-75「JD 文本太短…」），不再抛 `DurableJDEvaluationInputError`；catch 里按 message 前缀映射 `need_user_input`，其余 `transient`（handler :22 已有 ≥50 前置校验兜底）。
4. 删除对 `runDurableJDEvaluation` 的 import/调用；`context` 缺省的浏览器 legacy 分支（:52-114）不动。

---

## C. production-incident-eval-manifest.eval.test.ts ×1 —— 测试契约更新（fixture 标记漂移）

### C.1 复现

```bash
npx vitest run src/__tests__/production-incident-eval-manifest.eval.test.ts
# 7 tests | 1 failed | 6 passed（纯 fs 读 fixture，无需 PG）
```

失败：`binds every declared test marker to executable local evidence`（test:74-82）——把每个 manifest 条目的 `testIds` 逐个在其 `testFiles` 源码拼接文本里做 `toContain`。首个报错 `PE2E-RUNTIME-001: safe failure`。**全量扫描证实漂移标记恰好 2 个**（用一次性脚本遍历全部条目，其余 testIds 全部命中）：

| 漂移标记（fixture 行号） | 所属条目 | 原指向 | 现状 |
|---|---|---|---|
| `"safe failure"`（fixtures/production-incident-eval-manifest.ts:1183） | PE2E-RUNTIME-001（:1170-1185，testFiles:1182 = agent-runtime-protocol-regressions + agent-production-chain-regressions） | 旧用例标题「persists the user turn and a **safe failure** message before a permanent tool failure closes the Run」的子串 | 该用例在 ea19f3a 被改名，子串消失 |
| `"persists the user turn and a safe failure"`（同文件:1200） | PE2E-RUNTIME-002（:1187-1202，testFiles:1199 = agent-production-chain-regressions + durable-orchestrator-engine） | 同上旧标题的前缀子串 | 同上 |

两个标记指向**同一个**被改名的用例：
- 旧标题：`git show ea19f3a^:src/__tests__/agent-production-chain-regressions.eval.test.ts` :144。
- 现存标题：`src/__tests__/agent-production-chain-regressions.eval.test.ts:144`
  **「preserves the user turn and records a permanent tool failure without injecting an assistant notice」**（ea19f3a 改名并改断言：不再落 assistant 失败消息，改断言 `run.response_failed` + 空 text 事件，:170-184）。

未漂移的同组标记（无需动）：
- `"bounded assistant text"` → `src/__tests__/agent-runtime-protocol-regressions.test.ts:132`「projects bounded assistant text without exposing internal event fields」。
- `"non-recoverable tool failure"` → `src/__tests__/durable-orchestrator-engine.test.ts:1214`「preserves a non-recoverable tool failure without streaming diagnostics for %s」。

### C.2 判定与修法

**分类：测试契约更新**（fixture 标记漂移；改名是 ea19f3a 的有意变更，用例本身存在且通过）。

建议映射（marker → 现存用例名子串）：
- `:1183` `"safe failure"` → `"preserves the user turn and records a permanent tool failure without injecting an assistant notice"`（或短子串 `"without injecting an assistant notice"`）。更贴合 PE2E-RUNTIME-001 语义（内部失败不重复暴露）的可选项：追加/替换为 `"does not project terminal or tool failure bubbles into the user items API"`（`agent-runtime-protocol-regressions.test.ts:264`，该文件已在条目 testFiles 内）。
- `:1200` `"persists the user turn and a safe failure"` → `"preserves the user turn and records a permanent tool failure"`（新标题前缀子串）。
- 连带文案（建议但非断言必需）：PE2E-RUNTIME-002 的 `expected`（:1193「user Turn 和单条安全失败消息落库…」）与 `requiredProductionEvidence` 中 `"single safe message"`（:1201）仍是旧受众边界 wording，宜同步为「user Turn 落库；失败诊断只进 run.response_failed；无 assistant 失败气泡」。`status:"covered"` 可保留。

---

## D. 复现与环境备注

- 三组复现命令见各组 §1；均为 mock/内存/fs 测试，**不依赖 PG**（仓库 PG fixture 默认 `postgresql://fix01_fixture@127.0.0.1:45441/postgres`，`src/__tests__/helpers/postgres-fixture.ts:12-15`；本次未触发任何 PG 连接，未触碰 5432）。
- 复现数字：A `5 failed | 4 passed (9)`；B `1 failed | 1 passed (2)`；C `1 failed | 6 passed (7)`。与票 01 基线（`.scratch/agent-runtime-repair/research/test-env-baseline.md`）登记的 11 个确定性失败中本票 7 个完全吻合。
- 研究用的临时 dump 脚本（.scratch 下 tmp-repro-lifecycle.*）已删除；事件序列证据摘录于 A.2。
- 未做任何源码修改、git 写操作；未读 `.env*`。

## E. 给主代理的决策点（不做最终决策）

1. A 组按「测试契约更新」修（推荐，证据充分：ea19f3a 有意变更 + 4 套绿测试锁定）；若认为失败 run 必须有用户可见安全提示，归票 11 决议后改源码，A 组断言随之再改。
2. B 组按「源码回归」修 evaluate-jd.ts（只读化，参照 /api/evaluate route）；测试不动。与票 18 的业务质量验收联动。
3. C 组按 fixture 标记更新修（2 个 testIds + 可选 wording）；测试逻辑不动。