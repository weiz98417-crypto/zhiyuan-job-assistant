# 票 15 · Handoff 工具白名单与意图约束安全边界 — 当前代码事实

仓库：`zhiyuan-job-assistant-recovered` · 分支 `fix/agent-runtime-reliability`
范围：只读调查（未改代码 / 未跑测试 / 未 git 写 / 未读 .env* / 未碰 5432）。
标注：【事实】= 代码可直接核对；【观测】= 任务方提供的失败现象；【推断】= 由代码静态推导、未运行验证。

关键文件绝对路径：
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\__tests__\durable-collaboration-runtime.test.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\runtime\governed-handoff.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\runtime\durable-orchestrator-engine.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\loop\server-runner.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\run-admission.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\tool-governance.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\intent-constraints.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\context-read-scope.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\server\agent-read-scope.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\runtime\conversation-intent-constraints.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\registry\agents\evaluate-agent.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\runtime\governed-tool-attempt.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\runtime\durable-agent-run.ts`
- `C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\src\lib\agent\orchestrator\index.ts`

---

## A. 4 个失败测试：期望 vs 实际

测试入口：`durable-collaboration-runtime.test.ts:225`（`it.each(["custom","default","default_readonly","default_empty"])`）。

### initialTools / frozenTools 设置【事实】
`durable-collaboration-runtime.test.ts:253-256`：
```
initialTools =
  default_empty    → ["transfer_to_agent", "update_report_metadata"]
  default_readonly → ["transfer_to_agent", "get_recent_jd_context", "update_report_metadata"]
  custom / default → ["transfer_to_agent", "get_recent_jd_context"]
frozenTools = initialTools.filter(t => t !== "transfer_to_agent")   // :256
```
- custom orchestrate 把 `tools = input.toolAllowlist || initialTools` 传给 `agentLoopServer`，并设 `executionContext.allowlist = tools`（`:265-269`）。
- 第一次 Worker 执行所有 variant 都用同一个 custom `engine`（`:276`）；恢复时 custom 复用该 engine，其余用默认 `DurableOrchestratorExecutionEngine`（`:288-289`）。
- default_readonly / default_empty 在恢复前提交受限输入 `"不要保存报告或任何写入，只整理事实。"`（`:286-287`）。

### 断言期望的 allowedTools【事实】
- 中断检查点：`:280` `expect(handoff).toMatchObject({ allowedTools: frozenTools, ... })`。
- 恢复完成检查点：`:296-297` `expect(completion.context.specialistHandoff).toMatchObject({ allowedTools: frozenTools, ... })`。
- 恢复后模型请求工具：`:303` 期望 `default_empty → []`，其余 → `["get_recent_jd_context"]`。

| variant | 期望 allowedTools（frozenTools） | 实际 allowedTools【观测】 | 差异 |
|---|---|---|---|
| custom | `["get_recent_jd_context"]` | 6 只读 + `get_recent_jd_context`（共 7） | 多出 read_file/get_profile/fetch_jd_content/analyze_jd_risks/decode_black_market_terms/get_report_detail |
| default | `["get_recent_jd_context"]` | 6 只读（read_file/get_profile/fetch_jd_content/analyze_jd_risks/decode_black_market_terms/get_report_detail） | 多出 5 个只读；缺 get_recent_jd_context（观测口径） |
| default_readonly | `["get_recent_jd_context","update_report_metadata"]` | 同 6 只读 | 多出 5 只读；**缺 update_report_metadata** |
| default_empty | `["update_report_metadata"]` | 同 6 只读 | 多出 6 只读；**缺 update_report_metadata** |

注【推断】：静态推导（见 B）得到的交集为 `evaluate.toolNames ∩ general_chat 只读治理清单`，按治理元数据应含 `get_recent_jd_context`（共 7）。观测中 default 系为 6（不含 get_recent_jd_context），与静态推导差 1 个；该差异可能源于恢复路径/受限 scope 重新冻结或观测时的工作树状态，需主代理运行确认。无论 6 或 7，核心事实一致：**实际白名单远宽于测试冻结的 initialTools，且 update_report_metadata 永不出现**。

---

## B. allowedTools 推导链（为何多出只读工具）

### B1. handoff 处确实是「交集」【事实】
`governed-handoff.ts:50-51`（executeGovernedHandoff）：
```ts
const allowedTools = agent.toolNames.filter((name) => context.allowlist.includes(name)
  && (!contract.routing?.allowedTools || contract.routing.allowedTools.includes(name))
  && contextToolAllowed(scope, name));
```
即 `agent.toolNames ∩ context.allowlist(Run allowlist) ∩ contract.routing.allowedTools ∩ contextReadScope`。**是交集，不是并集**。
- `agent` = 目标专家 evaluate（`:29-31`），`agent.toolNames` 为 evaluate 全集 11 个（`evaluate-agent.ts:10,142`）：evaluate_jd_full / get_recent_jd_context / read_file / get_profile / fetch_jd_content / analyze_jd_risks / decode_black_market_terms / get_report_detail / update_report_metadata / export_file / download_report_pdf。
- `scope = intersectContextReadScopes(context.contextReadScope, policy.scope)`（`:24`）。
- restoreGovernedHandoff **不重算** allowedTools，直接取冻结值 `handoff.allowedTools`（`:133`），仅校验每个工具仍属 `agent.toolNames` 且属 `frozenContract.routing.allowedTools`（`:140-141`）。

### B2. 多出的只读工具来自 context.allowlist 被「合同宽清单」覆盖【事实】
测试的窄 initialTools 并未到达 handoff。覆盖链：
1. `server-runner.ts:377-380`：
   ```ts
   const contractToolAllowlist = taskContract?.routing?.allowedTools;
   let toolWhitelist = Array.isArray(contractToolAllowlist) ? [...contractToolAllowlist]
     : agent?.toolNames?.length ? agent.toolNames : undefined;
   ```
2. `server-runner.ts:721`（durable 工具执行）：`allowlist: toolWhitelist || executionContext!.allowlist` —— **toolWhitelist 优先于测试传入的 executionContext.allowlist**。
3. `governed-tool-attempt.ts:393-397`：`registry.execute(toolName, args, { allowlist: input.allowlist, ... })` → transfer_to_agent → executeGovernedHandoff 的 `context.allowlist = input.allowlist = toolWhitelist`。

### B3. 合同宽清单 = 任务默认只读治理清单【事实】
- engine 每次 execute 都重建合同并注入约束：`durable-orchestrator-engine.ts:203-207`（注入 conversationConstraints 后 `constrainTaskContract`），`:610`（注入 routing.contextReadScope），`:622-627` 以 `effectiveTask{contract}` 存检查点。
- `durable-agent-run.ts:610-613`：saveCheckpoint 的 effectiveTask 会写回 `run.contract = effectiveTask.contract`。故 handoff 读到的 `run.contract`（`governed-handoff.ts:22`）已带宽清单。
- `run-admission.ts:365-372`（constrainTaskContract）：
  ```ts
  const allowedTools = boundedContract.routing?.allowedTools || listToolNamesForTask(contract.taskType);
  boundedContract.routing.allowedTools = allowedTools.filter(t => evaluateToolGovernance({toolName:t, taskContract:...}).allowed);
  ```
  测试 original 合同无 routing（`task-contract.ts:240` `routing: input.routing`），故取 `listToolNamesForTask("general_chat")`（`tool-governance.ts:809-811`）再按治理过滤。
- general_chat 策略 = `read_only`（`tool-governance.ts:761`），`isEffectAllowedByPolicy` 仅放行 read/guide/internal（`:842-845`）；`evaluateToolGovernance` 还要求工具 allowedTaskTypes 含 general_chat（`:931-939`）。

### B4. 交集结果【事实+推断】
evaluate.toolNames 中落在 general_chat 只读清单的：
- 入选（effect=read 且 general_chat 允许）：read_file（`:515-518`,READ_CONTEXT_TASKS含general_chat`:114`）、get_profile（`:372-375`）、fetch_jd_content（`:297-300`）、analyze_jd_risks（`:125-128`）、decode_black_market_terms（`:202-205`）、get_report_detail（`:436-439`）、get_recent_jd_context（`:404-407`）。
- 排除：evaluate_jd_full（high_risk_write，仅 jd_evaluation，`:259-263`）、update_report_metadata（high_risk_write，仅 jd_evaluation/offer_evaluation，`:723-727`）、export_file（export，非 general_chat，`:285-289`）、download_report_pdf（export，非 general_chat，`:236-240`）。

**根因结论**：多出只读工具并非并集扩权，而是「合同 routing.allowedTools 被 engine 重建为任务级默认只读宽清单」+「server-runner 用该宽清单覆盖测试窄 allowlist」+「与 evaluate.toolNames 取交集」三者叠加。测试冻结的 initialTools 在到达 handoff 前已被宽清单替换。`update_report_metadata` 因属 high_risk_write 且不在 general_chat 允许任务内，**在当前治理下不可能进入 general_chat handoff 白名单**。

---

## C. 恢复「只收紧不扩权」校验与契约形状不一致

### C1. 抛错处【事实】
`governed-handoff.ts:144-145`：
```ts
const tightenedContract = constrainTaskContract(frozenContract, contract.routing?.intentConstraints || deriveIntentConstraints(""));
if (stableJson(contract) !== stableJson(tightenedContract)) throw new Error("主责交接恢复只能收紧约束，不能更换目标或扩权");
```
- `contract = run.contract`（活契约，`:125`）；`frozenContract = handoff.contract`（冻结契约，`:126`）。
- 另有更早的受限 scope 失配返回 null：`:124` `if (isRestrictedContextReadScope(scope) && stableJson(handoff.contextReadScope) !== stableJson(scope)) return null;`。冻结 handoff 在非受限时不写 contextReadScope（`:78`），故 default_readonly/default_empty 恢复时受限 scope 与冻结值（undefined）失配。

### C2. 活契约如何被重建、为何形状不一致【事实+推断】
- engine 每次 execute 都：`mergeIntentConstraints(storedContract.routing.intentConstraints, resolveConversationIntentConstraints(所有持久化输入), latestInput)` 得 conversationConstraints，再 `constrainTaskContract({...storedContract, routing:{...routing, intentConstraints: conversationConstraints}}, conversationConstraints)`（`durable-orchestrator-engine.ts:203-207`）。
- 随后注入 `routing.contextReadScope`（`:235`、`:610`），并经 `constrainTaskContract` 重新推导 `routing.allowedTools`（`run-admission.ts:365-372`）。
- 该活契约经 effectiveTask 写回 run.contract（`durable-agent-run.ts:610-613`）。
- 冻结契约是 handoff 当时的快照；恢复时活契约因「重新合并 conversationConstraints + 注入 contextReadScope + 重导 allowedTools」而产生不同 JSON 形状。`constrainTaskContract(frozenContract, liveConstraints)` 只能把冻结契约向活约束收紧，无法精确复现活契约被注入的字段 → `stableJson` 不等 → 抛错。即票 07 所述「engine 总注入 conversationConstraints 改变形状」。【推断：这是恢复失败/形状失配的主因之一】

---

## D. intent-constraints：裸「不」误判与跨轮继承解除

### D1. 裸「不」误判正则【事实】
`intent-constraints.ts:111-114`（forbiddenClauses）：
```ts
const forbiddenClauses = content.split(/[，,。；;\n]/).filter((clause) => (
  /(?:不要|禁止|不允许|不得|请勿|不用|无需|别|不再|不).{0,10}(?:保存|生成|写入|修改|更新|导入|导出|下载|记录)/.test(clause)
  && !/(?:之前|前|直到|确认后|批准后|审批后)/.test(clause)
));
```
- 末位裸 `不` 分支：任何「不」后 10 字内出现写动词即命中（如「不一定保存」「不确定是否生成」会误判为禁止）。`:113` 仅排除含「之前/前/直到/确认后/批准后/审批后」的子句。
- `extractForbiddenSegments` 同样用裸「不」：`:144-149`（`:148`）。
- 命中后若无可识别写域 → `writePolicy="forbidden"` 且 `forbiddenAllWrites=true`（`:117-121`）。

### D2. inheritedForbidden 与解除条件【事实】
- `inheritedForbidden`：`:59` `previous.writePolicy === "forbidden" && !authorization.all && authorization.domains.length === 0`；`:60` 据此保持 writePolicy="forbidden"。
- 明确授权识别 `explicitlyAuthorizedWriteDomains`：`:34-40`，模式为「现在/之后/接下来/本轮/本次/我明确 + 可以/允许/同意/确认/批准 + 保存/写入/记录/更新 + 域（或 所有/全部/任何）」（`:24-31`）。
- 解除：`mergeIntentConstraints` `:48-59` —— `authorization.all` 解除全部；`authorized.has(domain)` 解除对应域（noProfileWrite/noResumeWrite/noReferenceResumeWrite/forbiddenWriteDomains/forbiddenAllWrites）。
- **用户明确授权** → 解除（上述）。
- **新任务（同一 Conversation）** → 仍继承：admission `mergeIntentConstraints(input.inheritedIntentConstraints, ...)`（`run-admission.ts:192`），inheritedIntentConstraints 来自 `loadConversationIntentConstraints`（`conversation-intent-constraints.ts:4-17`，取同会话最新 run 的持久化输入 reduce）。
- **新 Conversation** → 不继承：`conversation-intent-constraints.ts:9` `if (conversationId === null) return undefined`；`resolveConversationIntentConstraints` 每次从 undefined 起算（`intent-constraints.ts:78-81`）。
- 轮内重导：engine 每次 execute 重新扫描所有持久化输入（`durable-orchestrator-engine.ts:203-204`），故禁止约束在会话内跨轮持续，直到后续输入出现明确授权。

---

## E. 「读私人资料」工具与受限上下文重新授权

### E1. 私人来源与工具映射【事实】
- 私人来源清单：`context-read-scope.ts:1` PRIVATE_CONTEXT_SOURCES = profile/cv/jd/jd_report/offer/offer_report/reference_resume/interview/story/memory/application/history/project_file。
- 工具→来源 `contextToolSources`（`:95-108`）：
  - get_profile → [profile, cv, reference_resume, memory]（`:96`）——读私人资料。
  - read_file → 按路径判 reference_resume / cv / project_file（`:98-101`）——读私人资料。
  - get_report_detail/get_recent_jd_context/analyze_jd_risks 等按名映射 jd_report/jd 等（`:103-106`）——读私人资料。
  - **PUBLIC_TOOLS**（`:94`）= web_search/fetch_jd_content/get_weather/search_place/parse_resume/decode_black_market_terms/search_jobs → 来源 []（`:97`），视为公开、非私人。故 fetch_jd_content、decode_black_market_terms 不需私人来源授权。
- `contextToolAllowed`（`:85-92`）：非受限 scope 全放行；受限 scope 下公开工具 + delegate_research/transfer_to_agent 恒放行（`:87`），私人工具需其来源被允许（get_profile 任一来源允许即可，其余需全部来源允许，`:89-91`）。

### E2. handoff / 子 Run / 受限上下文需重新授权【事实】
- handoff：`governed-handoff.ts:24` 取 `intersectContextReadScopes(context.contextReadScope, policy.scope)`；受限交接必须重新绑定当前输入与读取范围（`:26`），授权 quote 必须属当前允许输入（`:39-40`），附件必须属当前输入（`:46-48`）。
- 恢复：`governed-handoff.ts:124` 受限 scope 与冻结 scope 失配返回 null；`:149-150` 重新核验授权 quote 属当前输入。
- 子 Run / 受限执行：engine 以 `withAgentReadScope` 包裹（`durable-orchestrator-engine.ts:155,789`）；`agent-read-scope.ts:7-11` withAgentReadScope 与父 scope 取交集（子不能扩权），`:21-27` `assertAgentSourceRead` 对越权来源抛 `context_source_denied:<source>`。测试佐证：受限研究子 Run 断言 get_profile 被拒（`durable-collaboration-runtime.test.ts:143,148`）。
- 结论：get_profile/read_file/get_report_detail/get_recent_jd_context/analyze_jd_risks 等读私人资料工具在 handoff/子 Run/受限上下文**需当前 contextReadScope 重新授权**，机制为「交集 + 逐来源校验」，只收紧不扩权；fetch_jd_content/decode_black_market_terms 属公开工具不受此限。

---

## 核心判定建议（供主代理 grilling，非最终决策）

事实基础：
1. handoff 白名单本身已是严格交集（B1），不存在并集扩权。
2. 实际偏宽的根源是「合同 routing.allowedTools 被 engine 重建为任务级默认只读宽清单」并经 server-runner 覆盖测试窄 allowlist（B2/B3）。
3. `update_report_metadata` 属 high_risk_write 且不在 general_chat 允许任务内，当前治理下绝无可能进入 general_chat handoff 白名单（B4）——default_readonly/default_empty 期望含它，与 general_chat=read_only 策略直接矛盾。

两条自洽方向（互斥，需主代理定夺）：
- **方向一·收紧到真实冻结交集**：让 handoff 的 allowedTools 源自交接时实际生效的窄 Run allowlist（测试 initialTools / executionContext.allowlist），即阻止 server-runner 用合同宽清单覆盖（`server-runner.ts:721`），或让 engine 把合同 routing.allowedTools 收敛为冻结窄集。如此白名单收至预期交集，4 测试按现状通过；但需确认「专家继承调用者显式窄授权」是设计意图。
- **方向二·更新测试期望**：若设计意图是「专家继承任务级只读治理范围」（宽清单 ∩ agent.toolNames），则测试 frozenTools 期望过时，应改为只读交集，并剔除 update_report_metadata（其在 general_chat 下非法）。如此承认现状白名单合法。

倾向性提示（非决策）：update_report_metadata 的矛盾强烈暗示「测试期望」与「general_chat 只读策略」二者必有一错；而「多出只读工具」是否算扩权，取决于产品是否允许专家超出调用者显式 allowlist 去继承任务默认只读范围。建议主代理先裁定「handoff 白名单权威来源 = 调用者显式冻结 allowlist 还是任务治理默认清单」，再决定收紧代码或更新测试。