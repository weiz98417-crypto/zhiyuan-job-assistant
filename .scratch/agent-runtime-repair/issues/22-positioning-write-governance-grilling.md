# 定位任务写入治理归位（F6 / F2 / F22 / F24 / F25）

Type: grilling
Status: in_progress（后端完成，UI 待票24）
Blocked by: F6 治理事实子代理（已解除）；UI 收尾见 [票24](24-positioning-ui-surfaces.md)（浏览器 MCP 断开）

> **状态（2026-11-12）**：步骤 1–9 的**后端逻辑/服务/API/测试均已落地并提交**（见文末「实施进展」）。**仅剩纯 UI 与浏览器验收**：步骤4 定位卡「保存画像」按钮、步骤9 前端触发按钮、会话1 浏览器验收 —— 全部因浏览器 MCP 断开未做实测，已拆出 [票24](24-positioning-ui-surfaces.md)。后端能力均可被现有服务/API 调用。

## Question

自我定位七轮访谈产出的定位卡**写不进画像**：
`agent_tool_attempts` 两条 `mine_profile` risk=high、status=**denied**、effect_state=not_dispatched，blockedBy=`tool_governance`、contractPolicy=`guidance`，错误「当前操作 query 未授权工具 mine_profile 的写入范围」。

矛盾：`tool-governance.ts` 的 `TASK_CONTRACT_POLICY.career_positioning_guidance = "guidance"`，`isEffectAllowedByPolicy("guidance")` 只放行 `read|guide`；而 `mine_profile` 收尾 effect 是 `high_risk_write` → **直接拒绝，连审批门都不开**。
但 `guided-session-state.ts:427` 的退出条件写着「用户确认定位卡并**写入画像**」。**策略说只读，验收标准说要写。**

需定：哪边是原意图、怎么改、以及 `mine_profile` 簇的连带缺陷。

## 关键事实（子代理核实，2026-11-11，路径相对仓库根）

1. **收尾 action = `complete`**（另有 reset）。`tool-governance.ts:815-820` 仅 `start|stage_prompt|answer` 返回 guide；complete 落注册表 L480-491：`effect:"high_risk_write"`、`writeDomain:"profile"`、`allowedTaskTypes:["career_positioning_guidance","profile_update"]`、`agentAllowlist:["profile"]`、`requiresUserConfirmation:false`、`requiresReadBack:true`、successContract「durable completion must pass profile write verification」、conflictPriority=50。
2. **写入实现**：`tools/action/mine-profile.ts:51` 五 action；complete → `server/profile-sop-service.ts:73` → `server/career-positioning-service.ts:83` `repositories.profiles.upsert`（goals_json 写定位字段）+ L98 `signals.insert(source:"dingwei")`，均带读回校验。
3. **profile_update 已能合法写画像**：策略全表 L760-774（read_only=general_chat/resume_query/resume_diagnosis/job_digest；guidance=career_positioning_guidance；high_risk_verified_write=resume_edit/jd_evaluation/offer_evaluation/**profile_update**/reference_resume_save；verified_write=interview_coaching/job_search；export_verified=file_export）。L847 放行非 admin；**mine_profile 已在 profile_update 工具集**（L484）；`task-operation.ts:20` 其 `writeScope=["profile"]`；`task-contract.ts:479-487` **已备好 mine_profile 读回完成判据**。→ 路由技术可行、脚手架已存在。
4. **先拒绝，gate 根本不开**：`loop/server-runner.ts:742` 先 enforceToolGovernance → `runtime/governed-tool-attempt.ts:198-215` 直接 denied/not_dispatched，**gate 逻辑 L217 才开始**。且**第一刀是 writeScope**：`task-operation.ts:18` 定位 `writeScope=[]` → operation=query（L72）→ L884-888 报「当前操作 query 未授权…写入范围」（**与实测文案逐字吻合**）；guidance 策略是第二刀（L943/L844）。`requiresUserWriteApproval`（L823-831）仅由 intentConstraints.approval* 触发。
5. **再授权机制**：不在 guided-session-state.ts。`profile-signal-capture-policy.ts:31`（句首「现在/之后/本轮…可以/允许…保存/写入…画像」）+ `intent-constraints.ts:26`；`CONFIRM_RE` = `career-positioning-result.ts:161` `/^(确认|可以|好的|保存|确认保存|…)[。.!！\s]*$/i` **全句锚定**。**解锁后 effect 不变**（只看 action），仅解除 noProfileWrite/采集禁令（`career-positioning-service.ts:41`）。
6. **agent 说明书**：`registry/agents/profile/agent.md:31`「收尾——调用 mine_profile → 展示画像」**未提保存**；`profile-agent.ts:28`「只有用户明确要求保存时才进入画像写入」、L115「不得自动调用 complete/reset…审批和回读通过才可宣称画像已保存」。→ 原意图 = **用户明确授权后写**，非纯只读。
7. **设计文档背书（无 ADR 直接规定，但三处互证）**：`docs/agent-system-specs/03:21`「职业定位…保留只读…不被不必要的 Gate 打断」；`01:16` 否定写入仍应只读引导；`docs/agent-system-architecture-solution-2026-08-30.md:312` 定位=对话型「可选定位 Artifact」、`:321` profile_update=确定性「写入、读回」、`:510`「职业定位 → **画像更新**或拒绝写入」。→ **定位本体只读，写入交接 profile_update**。
8. **F24 串味根因**：mine_profile **无独立状态表**，进度由**会话消息即时重放**（`profile-sop-service.ts:90-122`）；消息存 `sessions.messages_json` / `session_memory`（`execution-session-service.ts:24-40`，key=userId+conversationId）；场次边界在 `sessions.agent_state_json.careerPositioningScene`，**为 null 时返回全部消息**（`career-positioning-result.ts:60`）→ 同会话面试问答被启发式计入 `stage_N`，branch 兜底 `"C"`（L121）。**跨任务共用消息流 + fail-open 默认，非 state key 冲突**。

## Answer（已达成共识部分，2026-11-11 grilling，用户逐轮「全部同意」）

| Q | 决策 |
| --- | --- |
| Q19 | **原定 (c) 保持 guidance + 收尾开审批门 → 子代理事实推翻，重开改判 (b)：定位本体只读，收尾交接 `profile_update` 执行写入**，改 `guided-session-state.ts:427` 验收标准。推翻依据见下「关键事实」1/3/4/6/7。(c) 现码走不通：两层拒绝都在 gate 之前；(a)/(c) 都要推翻 Spec 03:21「定位只读、不被 Gate 打断」。(b) 是接通已有脚手架而非新建机制，且不动票 14/15 刚收口的治理拒绝/gate 顺序 |
| Q20 | **(c) prompt 约束 + 确定性校验双管**治 F2 谎报「已保存」。本项目已有同类先例：E2E-013/014 的「确定性硬规则先于 LLM judge」（`hasUnsupportedPositioningClaims` 经 `isUsableCareerPositioningResponse` 门禁，硬失败不可被绿灯覆盖）。谎报保存与「把未提供经历断言成不存在」同属诚实性问题，光靠 prompt 不可靠——本轮已实证 agent 照样说了没做。具体检测规则参照 `career-positioning-result.ts` 现有硬规则写法 |
| Q21 | **(a) F22 引导提问投影成 assistant 纯文本消息**，工具卡降为 status 或不显示。理由：① 引导提问**就是对话正文**，用户直接接着答，卡片割裂对话流；② F20 已实证长内容塞卡片不可读；③ **要求模型自己复述（选项 c）不可靠**——本轮实测 `charCount=0`，模型根本没输出文本，把用户能否看到问题寄托在模型合规性上等于没修。**实现要点**：给 `prompt` 开**白名单字段**通道，**不放开整个 `data`**（`stage`/`branch`/`collected` 仍须隐藏，属内部状态，且 F24 证明 `collected` 可能混着别任务语料） |
| Q22 | **(c) F25 保留「用户原文」要求，但把失败改成可恢复**：允许逐字子串、禁止改写归纳；调用失败时提示模型用原文重试，**不判整条 run 永久死亡**。理由：① 原文要求的安全目的正当（防模型替用户补造确认），取消会削弱画像写入证据链；② 「一次转述即整条 run 永久失败」违背本项目既有原则——/admin/agent-runs 页面原文写着「治理动作不会把普通故障升级成整条 Run 阻断」，F25 正是反例；③ 与票 21 的 Q9（不复判）不冲突：那是「不给判官第二次否决机会」，这是「给工具调用一次纠正机会」，对象不同 |

| Q23 | **(a) F24 fail-closed**：`careerPositioningScene` 为 null 时**返回空**而非全部消息，宁可少采不可串味。(b) 按任务归属过滤作为后续；(c) 独立状态存储是大改，不塞进本次。理由：把面试回答当定位证据写进画像是**证据链污染**，比「采不到」严重——画像会出现用户从未在定位语境说过的内容，且后续所有推荐/评估都基于它。代价是 scene 未建立时进度归零、用户需重述，可接受 |

| Q24 | **(b) 用户明确确认后才交接**：展示定位卡 → 用户确认保存 → 交接 profile_update → 审批 + 读回。不自动交接。理由：① `profile-agent.ts:28`/L115 既有约束已这么写，(a) 等于推翻它；② 与票21 Q15=(b) 同构；③ 定位是探索性对话，用户可能只想看卡不想固化，自动交接把探索变成既成事实。**代价**：现状 `CONFIRM_RE` 全句锚定，「那就按这个保存吧」命中不了 → 选 (b) **必须**同时放宽确认识别（Q27） |
| Q25 | **(b) F23 显式「请记住」→ 直接写记忆候选**（`memory_admission_candidates`），用户在 /memory 确认后生效；**不启动 mine_profile 挖掘访谈**。理由：① /memory 页已承诺「你仍可单次明确请求『请记住』」且有「待确认候选」区；② 用户已明确给出事实，再启动七轮挖掘荒谬，也是 F24 串味诱因之一；③ `memory_*` 七表全 0 行而三闸 open → 候选写入链路从未被触达，与 `resume_edit_proposals` 0 行同类病；④ (c) 跳过候选态直接固化，与「默认不生效、须确认」原则冲突。结构化底线（薪资/城市/外包）可在确认后同步进画像底线条件字段，但入口不该是挖掘访谈 |

| Q26 | **(a) 验收标准改「用户确认定位卡并交接画像更新」**。理由：(c) 跨任务判据会让定位 run 因 profile_update 失败而失败，是票14「治理动作不把普通故障升级成整条 Run 阻断」的反例；(b) 太松，确认了但没交接则 F6 换形式复发；(a) 把成功标准划在定位自己能控制的边界，下游写入成败由 profile_update 自己的契约（`task-contract.ts:479-487` 读回判据）负责 |
| Q27 | **(c) 定位卡上给确定性「保存画像」按钮**，(a) 扩充短语表+去全句锚定降为兜底。理由：① 保存画像是高危写入授权，不该靠正则猜——F5 的 FICTIONAL 正则误伤是同类教训，放宽锚定扩大误判面（「先别保存」可能被误判成确认）；② 按钮确定性、可测试，与既有 RunGateCard 批准/拒绝模式一致；③ (b) LLM 语义判定与票21 Q4=(b)「确定性环节不塞主观判断」取向相反 |
| Q28 | **(b) 提供一次性重放/补写能力，由用户显式触发**（建立 scene 边界 → 重放定位消息 → 交接写入）。理由：(c) 自动写入用户长期资料违背 Q24=(b) 与全票原则；(a) 让修复前做过定位的用户白做七轮，且 fail-closed 后进度归零体验更差。**本测试库用此能力做验收**：重放会话1定位消息→交接→验证读回。**重放必须受 Q23=(a) 约束：只重放定位场次边界内消息，不得带入面试语料** |

| Q29 | **(a) 一次确认**：定位卡「保存画像」按钮点击即视为授权，交接时把「用户已授权」事实传给 profile_update，不再开审批门；写入后**展示读回结果**。理由：① 按钮文案已是具体知情授权，第二个门信息量相同、纯摩擦；② `requiresReadBack:true` 本就要求读回，展示实际写入内容比再点一次批准更有知情价值；③ 读回失败如实报错不宣称已保存，由 Q20=(c) 确定性校验兜底。**硬约束**：授权传递不得违反票15「交接不扩权」——传的是用户授权事实，不是扩大工具白名单，profile_update 工具集/scope 仍走既有交集校验，需回归测试守住。(c) 画像回滚入口未查是否存在，不在本问假设 |

## 待收口 → **frontier 已清空**（2026-11-11，Q19–Q29 共 11 项决策全部落地）

## 实施顺序（共识）

1. **F24 fail-closed**（Q23）：`careerPositioningScene` 为 null 时返回空而非全部消息，止住跨任务语料污染
2. **F22 引导提问投影**（Q21）：给 `prompt` 开白名单字段通道成 assistant 纯文本；`stage`/`branch`/`collected` 仍隐藏
3. **F25 可恢复**（Q22）：保留原文要求（允许逐字子串、禁改写归纳），调用失败提示模型用原文重试，不判整条 run 永久死亡
4. **定位收尾交接 profile_update**（Q19/Q24/Q29）：定位卡加「保存画像」按钮 → 点击即授权 → 交接（传授权事实，不扩权）→ 写入 + 读回展示，不再开第二个审批门
5. **验收标准改「用户确认定位卡并交接画像更新」**（Q26，`guided-session-state.ts:427`）
6. **确认识别**（Q27）：按钮为主路径，扩充短语表 + 去全句锚定作兜底
7. **F2 谎报治理**（Q20）：prompt 约束 + 确定性校验（参照 `career-positioning-result.ts` 现有硬规则写法）
8. **F23 显式「请记住」→ 记忆候选**（Q25）：不启动 mine_profile 挖掘；候选→/memory 确认→生效；结构化底线确认后同步进画像字段
9. **历史会话补救能力**（Q28）：一次性重放/补写，用户显式触发；重放严格受 Q23 场次边界约束。**用本库会话1做验收**

## 实施进展（2026-11-12）

### 步骤 1 已落地并双证（F24 fail-closed + 新会话 scene 建立）

**计划缺口与裁定**：Q23 只定「scene 为 null 返回空」，未定新会话如何获得 scene。查实 `careerPositioningScene` 仅由 `reset` 建立，而 reset effect=high_risk_write 被 guidance 策略拒（`resolveToolEffectForCall` 仅 start/stage_prompt/answer 返 guide），真实调用序列从无 reset（fixture 三会话均无 scene）。**字面 fail-closed 会让 answer 永抛、start 永停 stage 0，引导整体死掉**。用户裁定 **路径 B**：start 无 scene 时以当前最新用户 turn 自动建边界 + 放宽 scene 校验。

**改动**：
- `career-positioning-result.ts:60` `scopeCareerPositioningMessages`：scene 为 null 返回 `[]`（原返回全部消息）。receipt 守卫（已完成重置但 scene 丢失→throw）保留。
- `career-positioning-result.ts:24` `parseCareerPositioningScene`：去掉「边界内容必须命中 isCareerPositioningReset」语义校验，改非空校验；完整性仍由 kind/version + contentHash + boundaryIndex（唯一真实 user turn、内容/hash 匹配）守住。重置短语校验对服务端写入的 scene 非必需（用户裁定 B）。
- `profile-sop-service.ts`：action=start 且无 scene → 以最新 user turn 建 nextScene，写 agent_state（带 expectedInterviewCheckpointVersion 乐观并发）+ 独立读回校验；answer/complete 无 scene → 抛「定位场次未建立，请先调用 start」（need_user_input）。start 已有 scene 不覆盖。
- `action-tool-risk.ts` mine_profile targets 补 **「session」**（原仅 profile/memory）。**e2e 挖出的治理根因**：start 自动建 scene 写 sessions.agent_state，被 `assertAgentWriteAllowed`「工具风险声明遗漏实际写入：session」拒（effect_state=not_executed）。mine_profile 确实写 session（reset 一直如此，生产从未触发因测试直调 service 绕过治理）→ 补全声明属修根因，非绕过。正常定位 writePolicy=allowed 通过；noProfileWrite 只拦 profile 域不拦 session。

**门禁**：tsc 仅 2 既有错误；eslint 0 error；定位相关 14 文件 150 例 + 治理 23 例全绿。新增回归 red→green 带对照组（短路 fail-closed → 1 红 3 对照绿）。旧契约测试（无 scene 即 fail-open）适配为先建 scene：persistence/source-confirmation/lifecycle-persistence/natural-worker-save/worker-confirmation/delivery/grounding-regression 及 postgres 孪生。

**e2e 实证**（fixture 库，worker 重建重启后）：新会话5 发「帮我做自我定位」→ mine_profile start **succeeded**，`sessions[5].agent_state_json.careerPositioningScene` 落库（startAfterContent=「帮我做自我定位」，startAfterTurnId=run:…:input:54），引导问题正常返回。对照：修复前会话4 start failed（session 写域遗漏）。

**已知边界（已由步骤1 修订解决）**：初版 start 自动建立 scene 经 `repositories.sessions.update` 写，命中「写入授权」的用户数据守卫，`writePolicy=forbidden`（LF001）下被拒。用户裁定 **scene 属引导会话状态（同类 serverGuidedSession），forbidden 下也可写**：新增 `saveCareerPositioningScene`（`career-positioning-service.ts`，raw SQL `jsonb_set` 仅写 `careerPositioningScene`、建立一次即固定，绕过用户数据写守卫），start 改用它 + 独立读回。画像/记忆/用户数据仍严格禁写。LF001 更新：start 用例放宽 session 断言仅允许 `careerPositioningScene` 键（其余字段与所有用户数据表 0 变更）；answer 用例预置 scene（真实流程 answer 必在 start 之后），answer 本身仍完全只读。旧 stage 期望随边界语义更新（首 start 的 opening 为边界 → stage 0，answer → stage 1、collected.stage_0）。

### 步骤 2 已落地（F22 引导提问投影）

**根因**：F22 run 路由 `profile_update`（非 career_positioning_guidance，engine fallback 不覆盖），模型 charCount=0；`mine_profile` 无 TOOL_LABELS、无 safe uiPayload → `surface-projection.ts` 判 `silent` 丢弃，`data.prompt` 被 HIDDEN_KEY 隐藏 → 聊天列无问题、无从回答。

**改动** `surface-projection.ts`：`projectAgentMessages` 改为有序循环，跟踪「本轮（最近 user 之后）是否已有实质 assistant 文本」；遇到 `mine_profile` 且 `data.done!==true`、`data.prompt` 非空（经 SENSITIVE 过滤 + safeAssistantText）时，若本轮无实质 assistant 文本，则把 prompt 投影成 **assistant 纯文本**（stage/branch/collected 不入投影）；模型已输出实质文本则不重复投影（防重复）；generic completion（操作完成/完成等）视为非实质并丢弃（噪声）。`done=true` 的完成结果保持 silent。

**门禁**：tsc 仅 2 既有错误；eslint 0 error；投影 4 新回归（无文本→投影 / 有文本→不重复 / generic→投影并丢噪声 / done=true→silent 对照组）+ 综合 15 文件 169 例全绿。**未做浏览器 e2e**（浏览器 MCP 断开；F22 特定 charCount=0 场景难以在实时 e2e 强制复现，由投影单测覆盖；此前会话5 已观测引导问题可见且单次）。

### 步骤 3 已落地（F25 原文校验失败改可恢复）

**根因**：`profile-sop-service.ts` answer 校验要求 `answer` 与 `latest` **全等**（转述即失败）；失败消息为「请提供当前用户原文」，而 `mine-profile.ts` 对所有错误返回 `recoverable:false` → 引擎 `terminalToolFailure`（durable-orchestrator-engine.ts:1055）→ **整条 run failed**。

**改动**：
- `profile-sop-service.ts` answer：允许**逐字子串**（`normalize(latest).includes(normalize(answer))`，空白归一），仍禁改写归纳；失败消息加「（可逐字引用其中片段）……请用原文重试」。
- `mine-profile.ts`：answer 原文错误与场次缺失（`当前用户原文|场次未建立`）→ `recoverable:true`（模型可自纠）；complete 的「请明确确认」与来源证据失败仍 `recoverable:false`（须用户，不作 transient 重试，保住既有契约）。
- 引擎侧无需改：`recoverable:true` 的 tool_error 走 `pendingRecoverableFailure`（durable-orchestrator-engine.ts:1053）而非 terminal；且后续有成功即清除（durable-orchestrator-engine.test.ts:387 已证实 recoverable→succeeded）。

**门禁**：tsc 仅 2 既有错误；eslint 0 error；新回归 2 例 red→green 带对照（短路两处修复→子串例与 recoverable 例红，complete→false、改写→拒绝对照组绿）；综合 13 文件 136 例全绿。

### 步骤 5 已落地（验收标准改「确认定位卡并交接画像更新」）

`guided-session-state.ts:defaultExitConditions` career_positioning_guidance 退出条件由「用户确认定位卡**并写入画像**」改为「用户确认定位卡**并交接画像更新**」（Q26：把成功标准划在定位能控制的边界，下游写入成败由 profile_update 自己的契约负责，避免定位 run 因下游写失败而失败）。

### 步骤 6 已落地（确认识别兜底：短语扩充 + 去全句锚定，带守卫）

`career-positioning-result.ts` `isCareerPositioningConfirmation`：精确短语表扩充（就按这个/保存吧/可以保存/就这样/这么定）；新增**去全句锚定兜底**——短句（≤24 字）内含确认短语且**无否定、非疑问**时判为确认（如「那就按这个保存吧」）。**否定守卫**（先别/不要/不用/暂不/取消/改一下/纠正/重来…）拦住「先别保存」类误判（Q27 明确点名）；疑问结尾（？）不计；泛词「同意」不入兜底表（防「我同意做运营」误判）。**门禁**：tsc 仅 2 既有错误、eslint 0；Q27 回归 3 兜底 red→green + 精确/拒绝 11 对照绿；定位+意图+策略综合 12 文件 152 例全绿。

### 步骤 4 现状（后端已具备并验证；UI 按钮待浏览器恢复后补）

- **后端交接已存在且符合 Q19/Q29**：engine `positioningConfirmation` 成立时 `buildContractForTask("profile_update", latestInput, undefined, contract?.routing?.intentConstraints)`（durable-orchestrator-engine.ts:629-632）——换成 profile_update 契约但**原样携带 intentConstraints**（不扩写策略/白名单），即「传授权事实、不扩权」；mine_profile `requiresUserConfirmation:false`，complete 不再开第二道审批门（Q29 一次确认）。
- **写入 + 读回**：`career-positioning-natural-worker-save.test.ts` 已端到端证明「自然总结→冻结来源审阅→确认→写入画像→读回摘要」；`career-positioning-service.persistCareerPositioning` 带独立读回校验。
- **剩余**：定位卡「保存画像」**按钮 UI**（Q24/Q27 主路径）。当前确认只走文本；按钮需在 agent 消息渲染层挂卡片（assistant 消息 toolResult.careerPositioningReview → 卡片 + onSend("确认保存")）。**浏览器 MCP 断开、无法浏览器验证**，故本轮不落地未验证 UI；待浏览器恢复后按既有 `AgentToolCards` 分发器模式补卡片 + 组件测试 + 浏览器实测。文本兜底（步骤6）已可用。

### 步骤 7 已落地（F2 谎报「已保存」治理：prompt 已有约束 + 确定性校验）

**根因**：F2 定位收尾助手输出「现在这张画像我按你的确认保存」，但无写入调用/落库。

**改动**（Q20=(c) prompt 约束 + 确定性校验双管；prompt 侧 profile-agent.ts:115 既有「审批和回读通过才可宣称已保存」约束保留）：
- `career-positioning-result.ts` 新增纯检测器 `claimsProfileSave(text)`：逐句判定是否断言画像已保存/写入/更新（覆盖「已保存/把…写入画像/按你的确认保存/我已经…写入」等），并以**排除表**（尚未/没有/仅/只/需要确认/保存前/待验证/未经…）防止误判「保存前来源审阅」「当前尚未保存」等合法文本。
- `durable-orchestrator-engine.ts`：发布前计算 `verifiedProfileSave`（`latestSuccessfulToolResult` 为 mine_profile 且 `data.done===true && data.readBackVerified===true`）；当 task 为 career_positioning_guidance/profile_update 且**无已校验写入却有保存断言**时，把文本替换为诚实更正「这次还没有把结果写入求职画像…」，堵住谎报。合法保存走 server-runner 早返回且 contract 已切 profile_update，`verifiedProfileSave=true` 不误伤。

**门禁**：tsc 仅 2 既有错误、eslint 0 error（engine 2 个 unused warning 系 HEAD 既有）；纯检测器 7 例 + 引擎 F2 2 例（假保存 red→green + 无断言对照绿）；定位批次 8 文件 115 例全绿（含 natural-worker-save 合法保存未被误校正）。

### 步骤 8 已落地（F23 显式「请记住」→ 记忆候选）

**根因**：`memory_admission_candidates` 表与 `admitMemory(kind:"remember_request")`、`/api/memory/candidates`（POST remember / PATCH confirm）、`/memory` 确认链路都已存在且被既有测试覆盖，唯独聊天里「请记住 X」没有被接到这条链路——而是落入画像/挖掘，导致 `memory_*` 七表长期 0 行。

**改动**：
- 新增工具 `remember_fact`（`tools/action/remember-fact.ts`）：参数 `facts[]`（subject/predicate/canonicalText/object）+ `quote`（用户原文），逐条调用 `admitMemory(kind:"remember_request", sourceType:"user_explicit_memory")` 写**待确认候选**；默认不生效、待 /memory 确认（Q25，不启动 mine_profile 挖掘）。
- 治理：`tool-governance.ts` meta（effect `write`、writeDomain `memory_candidate`、allowedTaskTypes 含 `profile_update`、agentAllowlist 含 `profile`）；`action-tool-risk.ts`（low-risk-write、targets `memory`）；`tools/index.ts` 注册；profile agent toolNames + 提示词（「请记住」→remember_fact，不启动挖掘、不谎称已写入画像）。
- 路由/写域：`pending-memory-intent.ts` 新增 `requestsExplicitMemoryRemember`（排否定/疑问）；`task-operation.ts` 给显式记住授予 `writeScope:["memory_candidate"]`（同拒信候选先例）；`task-routing.ts` profile 分支显式记住 → `profile_update`（否则 read_only 会拒 write）；`intent-envelope.ts` 同规则。
- **治理链已闭**：profile_update policy=high_risk_verified_write 放行 write（二刀）；writeScope=["memory_candidate"] 放行（一刀）；`withAgentPersonalWrite` 校验 targets(memory)+采集策略。

**门禁**：tsc 仅 2 既有错误、eslint 0；`remember_fact` 6 例（候选写入/多事实/缺参/无上下文拒绝/注册与治理齐全/profile_update 放行/路由 profile_update）；综合 12 文件 207 例全绿。

**已知边界**：仅在「profile 对话」确定性路由到 profile_update；复杂含否定/约束文本在生产依赖 LLM intent envelope（F23 实测即 profile_update）。general/其他 agent 的「请记住」未纳入本轮（read_only 下 write 被二刀拒），后续可评估统一路由。`/memory` 端的候选确认 UI 为既有链路，本轮未改、未做浏览器 e2e。

### 步骤 9 后端核心已落地（F 历史补救重放；触发 UI + 会话1浏览器验收待补）

**能力**：`career-positioning-service.ts` 新增 `establishHistoricalPositioningScene(principal, conversationId, boundaryTurnId?)`——为修复前完成、无 scene 的历史定位会话做一次性补救：若无 scene，以指定/首个用户 turn 建立场次边界（复用 `saveCareerPositioningScene` 引导会话状态通道 + 独立读回），返回 `{ scene, alreadyEstablished, scopedMessageCount, artifactBuildable }`；幂等（已有 scene 直接返回）。**受 Q23 场次边界约束**：`scopeCareerPositioningMessages` 只取边界之后的消息，显式 `boundaryTurnId` 可排除边界前混入的面试语料（不得带入）。

**门禁**：tsc 仅 2 既有错误、eslint 0；PG 集成 2 例——① 历史定位会话建立边界于首个 turn、重放可构建 artifact、重复调用幂等；② 混合会话显式 boundaryTurnId 只重放边界后 3 条、排除之前面试语料。定位批次 4 文件 43 例全绿。

**触发入口**：新增 `POST /api/profile/positioning/recover`（`app/api/profile/positioning/recover/route.ts`），鉴权后调用 `establishHistoricalPositioningScene`，body `{ conversationId, boundaryTurnId? }`；HTTP 测试 3 例（建立+重放+幂等、显式边界排除面试、缺参 400）绿。用户/前端可显式触发。

**剩余（浏览器阻塞）**：① 前端可点击入口（按钮）——浏览器 MCP 断开无法做 UI 实测；② 票据要求的**会话1 浏览器验收**（会话1 现无 scene、含历史定位消息，可用该 API/按钮建立边界并交接写入）待浏览器恢复后执行。后端能力、边界约束与 HTTP 入口均已由真实 PG 集成测试覆盖。

## 连带缺陷清单（本票范围内）

| 编号 | 缺陷 | 状态 |
| --- | --- | --- |
| F6 | guidance 策略硬拒收尾写入，不开审批门（P0） | 方向已定 Q19=(c)，落地待事实 |
| F2 | 助手谎报「已保存」但无写入调用/落库（P1） | **已修（步骤7：prompt 既有约束 + claimsProfileSave 确定性校验）** |
| F22 | 引导提问被投影层判 silent 整个丢弃，run 永久 waiting_user（P0） | 已定 Q21=(a) |
| F24 | 画像挖掘续跑串用面试语料（P1） | **已修（步骤1：fail-closed + start 自动建 scene + session 写域声明）** |
| F25 | 模型转述用户原话即 `need_user_input` + `recoverable=false` → run failed（P1） | **已修（步骤3：逐字子串 + recoverable）** |
| F23 | 显式「请记住」无落地路径，`memory_*` 七表全 0 行而三闸均 open（P1） | **已修（步骤8：remember_fact 工具 + 候选态 + 路由/写域/治理）** |

## 与票 21 的关系

两票共用同一条产品原则：**写入用户长期资料（简历/画像）默认不生效，须用户显式确认；确认界面必须展示可疑项；确定性硬门零容忍不放松，LLM 软门只降级不销毁。**
票 21 的 Q15=(b) 与本票 Q19=(c) 是同一原则在两个能力上的落地。

## 证据

实测台账：[.scratch/e2e-lifecycle/findings.md](../../e2e-lifecycle/findings.md)（F6/F2/F22/F23/F24/F25 各条带 DB 实证与代码行号）
关键 run：`7105f71e-63b0-4b16-a3a8-b649202243a7`（profile_update，waiting_user → failed）
