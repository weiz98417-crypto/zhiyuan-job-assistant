# F-01–F-26 根因分析（2026-12-08）

状态：**代码走读 + 实测证据，未改产品代码**。  
输入：`docs/testing/lifecycle-2026-12-08-findings.md`、48 场景实跑记录、`git` 近三次修复提交、回归测试。  
目的：把 26 个症状收敛成可修复的共享根因，避免逐条打补丁。

---

## 1. 一句话结论

26 个症状不是 26 个独立 bug。它们收敛为 **11 条共享根因 + 2 条外部/测试根因**：

> 系统目前用“**文本正则 + 单个布尔值**”表达意图、权限和材料关系；但产品模型要求的是“**结构化字段 + 持久状态 + 可读回回执**”。  
> 所以每加一种自然语言说法，就会在另一个地方漏掉；每修一个具体场景，回归测试只钉住那一句话。

最优先修的是前五层：**权限/禁令的作用域（R1）**、**waiting_user 的续跑权威（R2）**、**强制命令的参数（R3）**、**材料来源绑定（R4）**、**终态回执的真相（R5）**。这五层修好后，F-01/F-02/F-03/F-06/F-07/F-16/F-17/F-19/F-21/F-23 大部分会一起消失。

---

## 2. 根因图谱

### R1｜权限/禁令只有“对象级布尔”，没有字段级作用域

- 覆盖：**F-01、F-13、F-19**（F-19 是数据后果）
- 机制：
  - `deriveIntentConstraints` 和 `permitsProfileSignalCapture` 把“不要写进画像”解释成 `noProfileWrite=true`，作用于**整个画像**。
  - 用户真实意思是“当前 11K×13 这一项不要写”，但系统没有“字段级禁令”这个数据结构。
  - `priorUserContent` 会把这条禁令带进后续轮次；没有 TTL、没有“只作用于指定字段”的恢复条件。
  - `save_profile_constraints` 因此没有写入 `goals_json.dealBreakers`；后续 Offer agent 读不到“不接受大小周”，于是 F-19 把大小周判为不触发底线。
- 实测证据：
  - Run `4f35485e`：`save_profile_facts` 返回“当前会话明确要求不要保存，未写入任何事实”。
  - `profiles.goals_json.dealBreakers` 最终为 `[]`；但对话里用户明确说过“不接受 996、大小周”。
  - `/profile` 显示“尚未发现明确的底线条件”。
- 关键位置：`src/lib/agent/intent-constraints.ts`、`src/lib/agent/profile-signal-capture-policy.ts`、`src/lib/agent/profile-signal-capture-context.ts`、`src/lib/agent/run-admission.ts` 的 `constrainTaskContract`。

### R2｜“续跑”还是“换任务”由分类器决定，不由 Run 状态决定

- 覆盖：**F-02、F-16**
- 机制：
  - `admitAgentRun` 先对新输入做任务分类；如果分类出的 taskType 与 activeRun 不同，就返回 `defer_switch`，接口 409，输入根本不进入 Continuation Stimulus inbox。
  - 但 `CONTEXT.md` 对“等待用户”的定义是：Run 未结束、需要用户信息/批准；用户后续输入**继续同一个 Run**，不是创建替代任务。
  - 现有测试只覆盖了 `resume_diagnosis` 的续跑；没有覆盖 `profile_update` 的追问、也没有覆盖“短回答/确认句”这种情况。
  - F-16 是同一根因的引导态版本：用户回复“确认切换到 Offer 评估”后，本次请求被处理，但 `guidedSession` 没有作为状态被清除；下一轮又命中同一个引导态。
  - 另外，运行中的“取消”按钮只取消 Run，不清 `guidedSession`；真正清引导态的 `handleExitGuidedTask` 只在用户输入明确取消语时调用。
- 实测证据：
  - 409 payload：`{"admission":{"kind":"defer_switch","taskType":"general_chat","currentRunId":"6f494a81...","safeMessage":"当前「画像更新」尚未结束..."}}`
  - `agent_run_inputs` 只有第一条消息；第二条补充没有入 inbox。
  - 每次 H/LX 新请求都先得到“要暂停它并切换到 Offer 评估吗”。
- 关键位置：`src/lib/agent/run-admission.ts`、`src/app/api/agent/runs/[id]/inputs/route.ts`、`src/lib/agent/runtime/durable-agent-run.ts`、`src/lib/agent/guided-session-state.ts`、`src/components/agent/use-agent-conversation.tsx` 的 `handleExitGuidedTask`。

### R3｜强制写命令与工具 schema 脱节：空参数 + 二次窄解析

- 覆盖：**F-03、F-24**
- 机制：
  - `detectExplicitWriteCommand` 对 `save_profile` 永远返回 `args: {}`；只决定 `toolName: save_profile_constraints`。
  - `buildRequiredWriteCommandToolCall` 用空参数强制调用工具；工具再自己解析本轮 `context.content`。
  - `save_profile_constraints` 的解析器是窄正则：只认“记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像”这类句式；遇到“城市=杭州；最低月薪=14000；雇佣形式=全职；排除项=…”就报“无法确认全职是要求还是否定”或“原句中没有出现合同制”。
  - 解析失败返回 `need_user_input`，但强制命令契约把它当终态失败，没有“先追问”的出口。
  - 同一个正则/提取器还负责岗位排除词，所以控制句“不要直接扫描”被写进 `titleNegative`（F-24）。
- 实测证据：
  - `contract_json.routing.commandArgs = {}`；恢复指纹两条。
  - `scan_queue.title_negative_json` 含 `直接扫描`。
  - 现有测试只覆盖上述规范句；没有覆盖“雇佣形式=全职/合同制/排除项”。
- 关键位置：`src/lib/agent/write-command.ts`（save_profile 分支固定 `args: {}`）、`src/lib/agent/tools/action/save-profile-constraints.ts`、`src/lib/agent/loop/server-runner.ts` 的 `buildRequiredWriteCommandToolCall`、`src/lib/job-discovery-criteria.ts`。

### R4｜材料/来源注册表没有进入模型上下文，模型只能编 ID

- 覆盖：**F-04、F-18、F-20**
- 机制：
  - `preview_positioning` 的入参 schema 是 `factRefs: [{ key, sourceQuote }]`，不是事实的 `id`；校验只接受“key 全等 + 原话匹配”或“sourceQuote 是已存原话的子串”。
  - 模型上下文里没有工具能读取 `sessions.agent_state_json.positioningDraft.facts` 的真实 key/quote；`get_profile` 读的是画像/CV/长期记忆，不读定位草稿。模型只能凭记忆重写 key 和 quote，于是 `experience:ecommerce_years` 这类近似 key 必然失配。
  - 失败只抛“定位引用的来源不存在”，不返回当前可用的 key/id/sourceQuote 列表；错误又被标成 `need_user_input + recoverable:true`，运行时重试 3 次后整 Run failed。
  - `generate_offer_hr_question_list` 需要 `offerReportId`；模型把 JD 报告号/普通报告号/投递 ID 混用，一次多报告请求直接“报告不存在”。只有逐个显式传 `offerReportId=9/10` 才成功。
  - `generate_offer_negotiation_strategy` 没有拿到当前 Offer 报告上下文；模型让用户重新粘贴 Offer。
- 实测证据：
  - Run `2b7881f1` 三次指纹：`experience:ecommerce_years`、`experience:data_specialist`、`experience:ec_data_#y`；真实 key 是 `experience:ecommerce_data_6y`（见 `LF-16R-after.json`）。
  - Run `fedcc2c0` 指纹 `报告不存在`；`b130fcf0`/`7cb81aff` 显式 ID 成功。
  - LX-02 首轮回复“请补充Offer 原文或清晰截图”。
- 关键位置：`src/lib/agent/tools/action/preview-positioning.ts`、`src/lib/agent/tools/action/generate-offer-hr-question-list.ts`、`src/lib/agent/tools/action/read-offer-report.ts`、`src/lib/agent/registry/agents/offer-agent.ts`、`src/lib/agent/runtime/run-context.ts`。

### R5｜合同成功判定与用户终态回执脱节

- 覆盖：**F-06、F-07、F-17、F-21、F-23（状态段）**
- 机制：
  - 合同（contract）按 successCriteria/validators 判成功，但运行过程中任何 `recoverable` 工具失败都会留下 `pendingRecoverableFailure`；最终即使业务写入成功，终态仍可能被判 failed，或前端追加“本次任务未成功完成”。
  - `run-recovery-message.ts` 对 failed run 无条件追加统一文案；`run-receipt.ts` 在下发 `run.status_changed` 时只带 `{status}`，把真实原因清掉。
  - `save_profile_facts` 默认 `scope="session"`，只有显式 `scope="profile"` 才长期写入；`scope=profile` 还要求本轮有明确画像写入意图。会话路径只调 `recordProfileFacts`，`memory_facts` 不增加、`profileWritten=false`，但 `profile_update` 合同要求 `profileWritten !== false` + 长期读回。
  - UI 投影只看 `uiPayload.scope` 和 `facts.length`，显示“本次定位草稿 · 已记录 N 条事实”，不看 `profileWritten`；于是“界面已记录、DB 未长期写入、Run failed”三者同时出现。
  - 写后读不一致：`get_application_context` 在 `update_application_status` 之后仍返回旧状态 `interview/applied`，最终 DB 却是 `offer/discarded`。
  - 对比工具已成功写入成员、页面也正确，但模型最后一轮 `read_offer_report` 读错 ID，覆盖成“没能读出这份 Offer”。
- 实测证据：
  - LX-03 Run `238b6334`：Offer #5→19K×13、报告 #11 生成、B 未动；回复“已尝试 5 次工具调用，未能完成任务”。
  - LX-04 Run `2c0d2746`：事件 #36–#39 正确；回复“已尝试 10 次…未能完成任务”。
  - F-17：`offer_comparison_members=2`、`/compare` 正确；聊天气泡“没能读出”。
- 关键位置：`src/lib/agent/runtime/durable-orchestrator-engine.ts`（sticky failure）、`src/lib/agent/task-contract.ts`、`src/lib/agent/run-recovery-message.ts`、`src/lib/agent/runtime/run-receipt.ts`、`src/lib/agent/tools/action/save-profile-facts.ts`、`src/lib/agent/tools/query/get-application-context.ts`。

### R6｜事实校验缺少“极性/来源”语义

- 覆盖：**F-09、F-19、F-23（事实段）**
- 机制：
  - `jd-evaluation-factuality.ts` 用关键词出现与否判断“已记载技能”。CV 写“Python / R / 机器学习：不会”，校验器看到 “Python” 就认为已记载，报告写“Python 缺口”反而被拒。
  - 校验器输入没有 JD 原文，无法区分“JD 要求 Python”和“本人声称有 Python”（此前 RC-C19 已记录；本次是反向形态）。
  - Offer 侧：`missing_info` 用“城市生活成本评估”这个标签，模型把它读成“城市未知”，忽略了 `offer_snapshot.location=杭州市余杭区`。
  - 底线判断：Offer agent 读 `goals_json.dealBreakers`（空），没有回退到对话中明确的“不接受大小周”。
- 实测证据：
  - Run `3ec12604`：`JD 报告事实核对失败：Python：材料未记载不等于本人没有；已记载的技能不得判为缺失...`
  - 最终包：`B 城市未确认`、`大小周不触发底线`；DB 快照 `location=杭州市余杭区`、`overtimePolicy=intense`。
- 关键位置：`src/lib/server/jd-evaluation-factuality.ts`、`src/lib/server/offer-agent-service.ts`、`src/lib/agent/registry/agents/offer-agent.ts`、`src/lib/agent/tools/action/generate-offer-hr-question-list.ts`。

### R7｜投影层多源不一致：同一事实在不同页面读不同存储

- 覆盖：**F-13、F-14、F-23（展示段）**
- 机制：
  - `/profile` 技能读 `memory_facts`（有 Excel/SQL/PPT），但“底线条件”只读 `goals_json.dealBreakers`（空），所以显示“尚未发现明确的底线条件”。
  - `/cv` 的“是否检测到画像”读 `profiles.data_json.skills`（空），所以显示“未检测到求职画像”，尽管 `/profile` 有 7 项技能。
  - 错误 dealbreaker `当前 11K×13 薪这一项` 留在 `memory_facts`/history，没有撤回/标记失效；页面照旧展示。
- 实测证据：`/profile` 与 `/cv` 文本；`profiles.data_json.skills=[]` vs `memory_facts` 7 条技能。
- 关键位置：`src/app/profile/page.tsx`、`src/app/cv/page.tsx`、`src/lib/agent/runtime/agent-read-service.ts`、`src/lib/profile-*` 投影。

### R8｜模拟面试的评分/轮次/退出不是 durable 状态机

- 覆盖：**F-11、F-15、F-16（面试部分）**
- 机制：
  - 面试 session 已创建、题面和快照都正确；但评分是 best-effort：`interview-analysis-service` 评分不可用时返回“自动评分暂时不可用”，引擎仍推进到下一题。
  - 题号/轮次不是从“已评分主问题数”推导，而是从消息/计数器累加；页面显示 20 轮，实际只有 3 条转录。
  - “取消”按钮只取消当前 Run，不调用 `handleExitGuidedTask`；`interviewState.status` 仍是进行中。
  - `handleExitGuidedTask` 只有在用户输入明确取消语时才触发，且它把 interviewState 置 `abandoned`；工具栏取消没有走这条路径。
- 实测证据：`/interview` 历史区“进行中 / 20 轮 / 未复盘”；两条回答后“自动评分暂时不可用”；取消后仍“进行中”。
- 关键位置：`src/lib/server/interview-analysis-service.ts`、`src/lib/agent/interview/engine.ts`、`src/lib/agent/guided-session-state.ts`、`src/components/agent/use-agent-conversation.tsx`。

### R9｜CV 生成校验过刚 + 定向 CV 依赖报告

- 覆盖：**F-05、F-26**
- 机制：
  - `create_resume_draft` 对所有板块跑 `validateResumeSectionContent`；项目经验最小压缩长度 80 字，低于阈值直接 `invalid_input`，工具层标 `recoverable:false`。
  - 技术上 `projects` 是可选的，但 `resume/agent.md` 要求“持久化完整草稿”并列出 `experience/projects/education/skills`；模型于是塞一个约 79 字的项目段，恰好低于 80；用户明确说“不建项目经验”时，系统也没有“跳过该板块”的规范表达。
  - 路由默认 `resume_edit + propose`；合同 successCriteria 只有 `pending proposal read-back`；`create_resume_draft` 只有在成功且返回 `artifactId+drafts+readBackVerified` 时才满足该判据。draft 校验失败时既没有 proposal 也没有 draft 可读回，Run 只能 failed。
  - `/cv` 的定向优化只认 `reports`：`loadCvTargetReports()` 固定请求 `/api/data/reports`，不读 `jds` 表；JD #10 因 F-08/F-09 没有报告，页面只能“通用优化”。
- 实测证据：Run `b3deb3a9` error “项目经验校验未通过：内容过短”；`/cv` “未选择目标 JD，将进行通用优化”。
- 关键位置：`src/lib/agent/resume-save-guard.ts`（80 字阈值/错误文案）、`src/lib/server/resume-draft-service.ts`、`src/lib/agent/tools/action/create-resume-draft.ts`、`src/lib/agent/task-contract.ts`（propose 判据）、`src/lib/cv-report-options.ts`、`src/app/cv/page.tsx`。

### R10｜对话与页面能力不对等

- 覆盖：**F-10**
- 机制：
  - `save_application_interview` / `manage_application_reminder` 存在且受 application writeDomain 治理；但用户说“给这条面试加提醒”时，admission 没有把它识别为 application write（缺少显式投递 ID/公司），writeScope 为空，工具不可用。
  - 页面 `/tracker` 直接调 API，能写入 `application_reminders`。
  - 助手只说“这轮只有读取能力”，没有给“去投递页创建”的明确 handoff。
- 实测证据：对话两次 0 写入；`/tracker` 创建提醒 id=3 成功。
- 关键位置：`src/lib/agent/run-admission.ts`、`src/lib/agent/write-command.ts` 的 `isApplicationInterviewOrReminderCommand`、`src/app/tracker/page.tsx`。

### R11｜导出与扫描缺少幂等/计数边界

- 覆盖：**F-22、F-25**
- 机制：
  - `file_export` 每次调用创建新 artifact；没有按 `(user, run, filename)` 或内容 hash 幂等；同名 v1 出现两个不同 hash。
  - `scan_source_runs` 同时存真实来源和 `zero_result_strategy` 策略标记；`companies_total/companies_done` 只数公司，导致 27 完成 vs 27 空 + 1 失败 = 28。
- 实测证据：两个 `最终决策包_星澜vs麦禾_v1.md`（3979/5192 字节）；扫描计数。
- 关键位置：`src/lib/agent/tools/action/export-file.ts`、`src/app/api/agent/artifacts/*`、`scripts/scan-worker.mjs`、`src/lib/scan-data.ts`。

### R12｜Provider 输出预算/余额（外部 + 输出策略）

- 覆盖：**F-08、F-12**
- 机制：
  - JD 评估一次 `finishreason=length`，JSON 在 company/role/archetype 处截断；重试同 prompt 再次截断，最终 waiting_user 空回复。
  - DeepSeek 余额不足时所有模型调用失败；恢复后 H/LX 正常。
- 判断：F-12 是环境问题；F-08 是产品输出策略问题（单次 JSON 过大、没有分段/续写/降级）。
- 关键位置：`src/lib/server/jd-evaluation-service.ts`、`src/lib/llm-retry.ts`。

### R13｜回归测试只钉旧短语，不钉不变量

- 覆盖：F-01、F-02、F-03、F-11、F-19、F-21 等漏网
- 机制：
  - `save-profile-constraints.test.ts` 只测“记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像”。
  - `agent-run-admission.test.ts` 只测 `resume_diagnosis` 的 waiting_user 续跑。
  - `g-group-root-causes.regression.test.ts` 只测取消/澄清分类，不测评分/轮次/退出。
  - `h-group-root-causes.regression.test.ts` 只测 HR 工具返回值，不测模型最终回复是否重复已知项/底线是否正确。
  - `agent-write-command.regression.test.ts` 测了“不要保存”禁令，但没测“只针对某字段”的禁令。
- 结论：修复必须同时补“不变量测试”，否则下一次换个说法又会回归。

---

## 3. 依赖链（决定修复顺序）

```
F-03 空参数/窄解析 ──► F-19 底线未落库 ──► F-23 最终包大小周判断错误
F-09 JD 事实门 ──► F-26 无 JD 报告 ──► E 组定向 CV 全断
F-21 写成功但回执失败 ──► F-23 最终包“状态未确认”
F-02 waiting_user 拒收 ──► F-16 引导态无法退出
F-05 CV 项目板块过刚 ──► B/E 组阻断
```

这意味着：**先修共享根因，能一次清掉多条症状**；逐条修症状会反复。

---

## 4. 第一性原理修正（替代上一版建议）

上一版我提出 `WriteBan` / `RunReceipt` / `blocked` 三个新对象。**这是打补丁，而且会形成并行抽象**；验收文档 §11 已经明确警告不要新造 `UserTurnIntent` / `MaterialBinding` / `OperationReceipt` 三套并行体系。按第一性原理重来：

这个系统真正不可再少的原语只有 5 个：

1. **Turn**：用户一次输入，以及它被理解后的结构化语义。
2. **Run**：一次持久执行，拥有状态机、事件日志、检查点和终态。
3. **Entity / Artifact**：有稳定 ID、版本、hash 和来源的业务对象（简历、JD、报告、Offer、投递、面试）。
4. **Contract / Capability**：这次 Run 允许做什么、必须满足什么、需要谁批准。
5. **Outcome**：事件日志在终态时的用户安全投影。

现有代码的问题不是“缺对象”，而是**同一语义被解析了 5 次、状态被存了 3 份、终态被 UI 拼了 1 次**：

- 同一句用户输入被 `intent-envelope`、`write-intent`、`write-command`、`intent-constraints`、`job-discovery-criteria`、`guided-session-state` 分别解析，词汇表和失败模式各不相同。
- Run 状态散落在 `agent_runs.status`、`sessions.agent_state_json.guidedSession`、`sessions.interview_state_json`、`activeRunNotice`、`pendingRecoverableFailure`。
- 终态由 `run-recovery-message.ts` + 前端拼装，而不是从事件日志投影。
- 材料以字符串 ID 进入 prompt，模型只能猜。
- 事实校验用关键词正则，没有命题/极性/来源。
- 工具授权按 taskType 白名单，而不是按本次 Run 的能力集。

所以修复不是“加字段”，而是**把现有 ADR 已经定义的权威收回来**：ADR 0007（事件/快照/检查点）、0010（Run Context 从持久状态构建）、0013（事件投影到用户安全面）、0018（单一 Continuation Stimulus inbox）、0035（admission 先做确定性 envelope）。

### D1｜单一 Turn Understanding，schema 约束，正则只做安全网

- 把 `IntentEnvelope` 扩成唯一的“本轮语义”产物：`speechAct`、`goal`、`constraints`（字段/对象/会话级禁令）、`materialRefs`、`evidenceSpans`、`confidence`。
- 由模型用 JSON Schema/结构化输出生成；确定性校验器只检查 schema、证据跨度、禁止项；正则只做 fast-path 安全网，**不再作为权威**。
- `write-command`、`intent-constraints`、`job-discovery-criteria`、`guided-session-state` 全部消费这一个对象，删除各自的正则语义解析。
- 这符合 2026-12 的技术栈：结构化输出/工具调用已成熟；用 Zod/JSON Schema + 证据跨度，比多套正则可审计。

### D2｜Conversation 状态机 + 单一 durable inbox，admission 不再判续跑

- 对话只有一份状态：`idle | running | waiting_user | waiting_external | blocked | terminal`，并指向 `activeRunId`。
- 只要 activeRun 存在，用户输入先写入 ADR 0018 的 durable inbox；由 Run 状态机消费为 `answer | gate_decision | switch_request`。
- `switch_request` 只在安全检查点生效；未到检查点就排队，不 409。
- admission 只负责“idle 对话创建新 Run”和“明确新目标且到达安全点”；不再负责判断“这句是不是续跑”。
- 这直接实现 `CONTEXT.md` 的“等待用户”和 ADR 0018，不是新状态存储。

### D3｜终态是事件日志的投影，不是 UI 拼装

- 在现有 `agent_run_events` 增加终态 `run.outcome`：`{ status, criteria[], blockers[], readback[], userMessageKey }`。
- UI 只投影这个事件；删除 `run-recovery-message.ts` 的“failed 就追加统一文案”逻辑。
- 中间 recoverable 失败保留为 `tool_attempt` 证据，不参与终态判定；终态只看 contract criteria + 持久化回读。
- 这符合 ADR 0007/0013，不新增 `RunReceipt` 存储。

### D4｜ContextManifest + EntityRef，模型不再看裸 ID

- 运行时从持久状态构建 `RunContext.entities`：`{ ref: "offer:5", kind, label, version, hash, fields }`，以及 `availableCapabilities`。
- 模型只看到 `ref` 和人类标签；工具接受 `EntityRef` 并由服务端解析；解析失败返回候选列表，而不是“来源不存在”。
- 复用现有 `Run Context` / `Artifact` / `contextReadScope`，不新增 `MaterialBinding`。

### D5｜事实校验用类型化命题，不用关键词

- 把“事实”表示成 `{ subject, predicate, object, sourceSpan }`；例如 `skill(python, level=none)`、`location(offer:6, city=杭州市余杭区)`、`cost_level(offer:6, unknown)`。
- JD 要求 `skill(python, level>=proficient)` 与本人 `level=none` 自动推出 gap；`location` 与 `cost_level` 是两个命题，绝不混用。
- 数字、ID、ACL、状态用确定性校验；自由文本质量才用 LLM judge。现有 `memory_facts` / `offer_snapshot` 已经是账本，补的是谓词 schema，不是新库。

### D6｜工具授权用 CapabilitySet，不用 taskType 白名单

- Contract 产出 `CapabilitySet`：`{ action, resource, fields }`；`tool-governance` 按能力集判定，而不是按任务名查表。
- “给这条面试加提醒”通过 ContextManifest 解析到 `application:14`，获得 `reminder.create@application:14`，对话与页面走同一能力。
- 这解决 F-10，也减少 taskType 白名单漂移。

### 迁移顺序（strangler，不搞大爆炸）

1. **先建影子层**：新 Turn Understanding 与旧解析器并行，记录差异，不改变行为；用 48 场景的输入回放比对。
2. **切换 admission**：先让 waiting_user 的所有输入进 inbox（D2），这是收益最大、风险最低的一步。
3. **切换终态投影**：加 `run.outcome`，UI 双读一段时间，确认无回退后删除旧拼装。
4. **切换材料/能力**：ContextManifest + CapabilitySet 先覆盖 Offer/CV/Interview 三条链，再扩到全工具。
5. **最后删正则解析器**：只有当新 Turn Understanding 在回放集上稳定通过，才删除旧 parser 和旧测试短语。
6. **不变量测试**：用 property-based/contract/replay 三类测试替代“复现句测试”。

### 第一轮需要你确认的 5 个问题

❓ **Q1｜单一 Turn Understanding**：是否同意把 `IntentEnvelope` 扩成唯一语义产物，其他正则解析器降级为安全网并逐步删除？  
➡️ 建议：同意。否则 F-01/F-03/F-24 会继续换一种说法复发。

❓ **Q2｜Conversation 状态机 + inbox**：是否同意 activeRun 存在时，用户输入一律先进 durable inbox，由 Run 状态机决定续跑/切换，而不是 admission 先判任务类型？  
➡️ 建议：同意。这是 ADR 0018 与“等待用户”的直接落地。

❓ **Q3｜事件化终态**：是否同意新增 `run.outcome` 事件作为唯一终态投影，删除 UI 的统一失败文案拼装？  
➡️ 建议：同意。否则“写成功却报失败”会继续发生。

❓ **Q4｜ContextManifest + CapabilitySet**：是否同意模型只看 `EntityRef`、工具按 `CapabilitySet` 授权，不再把裸 ID 和 taskType 白名单作为接口？  
➡️ 建议：同意。它同时解决 F-04/F-10/F-18/F-20。

❓ **Q5｜迁移方式**：是否接受“影子比对 → 切换 admission → 切换终态 → 切换材料/能力 → 删除旧解析器”的 strangler 顺序，而不是一次性重写？  
➡️ 建议：接受。每一步都能用 48 场景回放验证，不需要长期双写。

你确认这 5 个方向后，我再进入第二轮：CV 项目板块、JD 负向技能谓词、Offer 底线/城市谓词、面试评分状态机、导出/扫描幂等这些具体设计。

---

## 5. 第二轮默认决策（用户已确认“全部按推荐”）

以下按第一轮的原语继续推导，默认全部执行；如无特别反对，按此实现。

### D7｜CV 项目板块：可选，不造假

- `projects` 允许缺省/空数组；没有独立项目时，把工作内项目并入工作经历，不单独造“项目经验”。
- 校验器不再用“80 字”作为唯一门槛；改为“板块有事实、有来源、不重复”，允许 `projects: []`。
- `resume_edit` 合同增加“base draft read-back”分支：零起点草稿成功写回即可完成，不强制要求 proposal。
- `/cv` 目标选择器同时列出 `jds`（无报告时标“未评估”），定向优化只要求 JD，不强制要求报告；报告只增加匹配证据。

### D8｜JD 负向技能：`none` 是一等事实

- 技能事实用 `skill(name, level)`，`level ∈ none|aware|practiced|proficient`。
- JD 要求用 `skill(name, minLevel)`；gap = `minLevel - actual`，`none` 必须能产生 gap。
- 事实校验器同时拿到 JD 原文和本人事实账本，分别校验“JD 要求”和“本人声称”，不再用关键词出现判断。

### D9｜Offer 底线与城市：命题分离，缺数据就 blocked

- `location(city)` 与 `cost_level` 是两个命题；`cost_level=unknown` 不等于“城市未知”。
- Offer agent 通过 ContextManifest 读取 `dealBreakers` 和本轮明确约束；`大小周` 命中 `overtime_policy=intense` 必须判为触发底线。
- 如果 `dealBreakers` 为空但对话中有明确禁令，使用对话约束；如果两者都没有，标 `unknown` 并追问，不得下“未触发”结论。

### D10｜面试评分：评分是必需阶段

- `interview_state` 增加 `scoredMainQuestions` / `answeredMainQuestions`；轮次从已评分主问题数推导，不用消息数。
- 评分服务不可用 => `blocked(scoring_unavailable)`，不推进下一题、不声称完成。
- “取消/退出流程”与“取消本次生成”分离：前者清 `guidedSession` + `interviewState.status=abandoned`；后者只取消当前 Run。

### D11｜导出/扫描：幂等与计数边界

- `file_export` 使用 `(userId, runId, filename, contentHash)` 幂等键；重复请求返回同一 artifact，不生成同名 v1/v2。
- `scan_source_runs` 区分 `source_kind=company|platform|strategy`；`companies_total/done` 只数 company；策略标记不计入来源统计。

### D12｜事实校验：确定性优先

- 数字、ID、金额、状态、ACL、hash 由独立 oracle 校验；LLM judge 只评自由文本质量。
- 任何“已记载/未记载”的判断必须带 `sourceSpan`；没有 sourceSpan 的结论视为未知，不得当事实。


---

## 6. 代码级补充（子代理走读，2026-12-08）

以下是对前文根因的精确化，修复时以这些调用链为准：

| 问题 | 精确机制 |
|---|---|
| F-04 | `preview_positioning` 的 schema 是 `factRefs:[{key, sourceQuote}]`，不是 `id`；`get_profile` 不读 `positioningDraft`；失败不返回可用 key/quote；`recoverable:true` + 3 次重试后整 Run failed。 |
| F-05 | `resume-save-guard.ts` 项目经验最小 80 字；`projects` 技术上可选，但 `resume/agent.md` 要求五板块；合同默认 `resume_edit + propose`，只认 `pending proposal read-back`，draft 校验失败即无判据。 |
| F-06 | `save_profile_facts` 默认 `scope=session`；`scope=profile` 还要求本轮“保存到画像”意图；session 路径不写 `memory_facts`、`profileWritten=false`；UI 只看 `facts.length` 不看 `profileWritten`。 |
| F-07 | `run-recovery-message.ts` 的入参拿不到 `error`，failed 无条件拼固定文案；`run-receipt.ts` 把 `error/lastObservation` 置空；`run.status_changed` 只带 `{status}`；前端流式终态手工构造回执。 |
| F-08 | `jd-evaluation-service.ts` 固定 `max_tokens: 6000`，要求一次返回完整 A-G JSON；解析失败只抛错；重试同 prompt；工具标 `transient`，sticky failure 后 `waiting_user` 无文本。 |
| F-09 | `jd-evaluation-factuality.ts` 用“term 是否出现在 CV clause”定义已记载；否定正则要求紧邻；`Python / R / 机器学习：不会` 的共享否定不识别；`explicitlyAbsent=false` 时报告不能写缺口。 |
| F-10 | 工具在 `tools/index.ts` 注册且有治理；但 `offer-agent/interview-agent` 的 `toolNames` 不含提醒工具，且 `general_chat` 默认 `read_only`；`write-command` 的提醒正则漏“给这条面试加提醒/提醒我/加个提醒”等句式；页面 API 绕过合同/治理。 |
| F-11 | `interview-analysis-service` 评分异常被吞成 `score:null` + “自动评分暂时不可用”；先判追问、后评分，首答常无分且题号不推进；`AgentInterviewHistory.countUserTurns` 统计整个会话 user 消息数；取消只取消 Run，interviewState 落库被 422 拒绝。 |
| F-13 | 写入侧 city/salary 进 `preferences` + `goals.city/salaryRange`，底线卡只读 `goals.dealBreakers`；dealBreakers 只追加合并，没有撤回/失效。 |
| F-14 | `/cv` 只用 `goals.targetRoles` 判断“检测到画像”，不看 `data_json.skills/preferences`。 |
| F-17 | `compare_offers_deep` 成功；但合同仍按默认 `offer_evaluation` 四条标准判，未满足时用“我暂时没能读出这份 Offer”覆盖成功摘要；`classifyOfferSubtask` 只在特定条件收窄合同。 |
| F-18 | `generate_offer_hr_question_list` 只接受单个数字 ID，`9/10`/数组会 NaN；报告查找只按精确 `reportId+userId`，不返回候选；“报告 #N”被 `get_report_detail` 当 JD 报告查，产生“报告不存在”。 |
| F-19/F-23 | `dealBreakers` 因 F-01/F-03 为空；offer 引擎输入只有 Offer 条款，没有底线模块；大小周只映射 `overtimePolicy=intense` 软风险；city 模块只读 `cityCostLevel`，不读 `location`；导出内容由模型直接生成，无确定性校验。 |
| F-20 | `generate_offer_negotiation_strategy` 强制 `offerReportId`；`activeOfferReportId` 是死字段（只读不写）；模型不先调 `read_offer_report()` 就落 `need_user_input`。 |
| F-21 | `server-runner.ts` `maxIterations: 5`，达标后无条件输出“已尝试 N 次工具调用，未能完成任务”，成功调用也计数；引擎只在 failed+恢复耗尽时替换正文，succeeded 不纠正；同一 Run 内相同参数的读工具会按 `(userId,runId,requestId,toolName,argsHash)` 重放旧结果，写后读拿到写前值。 |
| F-22 | `export-artifact-service` 每次 `randomUUID()` 落盘，无 `(user,filename,contentHash)` 去重；`task-journey` 对缺失 version 默认 `v1`，hash 优先 `contentHash` 否则用合成 hash，忽略服务端 `sha256`。 |
| F-24 | `job-discovery-criteria.ts` 的 `不要/不接受/排除` 正则捕获整段；控制句过滤只认 `detectNegatedWriteIntent`（画像/简历），不认 scan/confirm 等操作指令。 |
| F-25 | `scan-worker.mjs` 把 `zero_result_strategy` 和平台失败写入 `error_log`；`scan-data.ts` 把 `error_log` 中不在来源里的条目 append 成伪来源并参与 `companyCounts`；`companies_total/done` 只数真实公司。 |

---

## 7. 实施进展（第一切片）

| 决策 | 状态 | 改动 | 验证 |
|---|---|---|---|
| D2 waiting Run 输入 | 已实现第一步 | `src/app/api/agent/runs/[id]/inputs/route.ts`：`waiting_user` 且非“确认切换”的输入直接进入 continuation inbox；只有确认切换才 409 | `durable-agent-run-routes.test.ts` 22/22 |
| F-03 雇佣形式/排除项 | 部分实现 | `save-profile-constraints.ts`：只有用户明确说“全职/合同制/实习”才生成 employment_type；`profile-facts.ts`：接受“雇佣形式=全职”这种显式赋值 | `profile-facts.test.ts` 10/10；`tsc --noEmit` 通过 |
| F-03 结构化回执 | 已实现 | `save-profile-constraints` 成功时返回 `constraints { city, salaryMin, salaryPeriod, employmentType, excluded }`，供 UI/测试读回 | 同上 |
| 测试夹具缺口 | 已记录 | `save-profile-constraints.test.ts` 现有 3 条用例因 mock 未包含 `sessions`/execution 依赖而红，属于 R13 测试夹具问题；本轮未把它计为通过 | 未修复 |

下一队列（按 D1–D12）：F-16 引导态清理 → F-01 字段级禁令 → F-06/F-21 `run.outcome` + 迭代/回放 → F-04 草稿事实清单 → F-05 项目板块可选 → F-09 负向技能谓词 → F-19 底线谓词 → F-10 能力集 → F-11 面试状态机 → F-22/F-25 幂等与计数。

---

## 8. 第二轮修复进展（2026-12-08 18:10）

### 已验证（真实浏览器 + PostgreSQL）

| 问题 | 结果 | 证据 |
|---|---|---|
| F-02 waiting Run 输入 | 通过（单测） | `durable-agent-run-routes.test.ts` 22/22；waiting_user + 非确认切换 => 201 并 submitInput |
| F-03 雇佣形式/排除项 | 通过 | 浏览器发送“城市=杭州；最低月薪=14000；雇佣形式=全职；排除项=…” → run `936a798a` succeeded，`memory_facts` 23→30；修复后首项 `项=996` 已改为 `996` |
| F-24 控制句进排除词 | 通过 | 浏览器确认卡排除只剩“外包、劳务派遣、纯销售、纯取数”，无“直接扫描” |
| F-25 扫描计数 | 已改 | `scan-data.ts` 的 `companyCounts` 排除 `zero_result_strategy`；待真实扫描复验 |
| F-22 导出幂等 | 通过（单测） | 相同 user+filename+content 返回同一 artifactId；`server-export-artifact.test.ts` 3/3 |
| F-09 列表共享否定 | 通过（单测） | “Python / R / 机器学习：不会”不再被当成已记载；`jd-factuality-jd-clause` 8/8 |
| F-10 提醒句式 | 通过（单测） | “给这条面试加提醒/设个提醒/明天提醒我”均获得 application writeScope；F 组 6/6 |
| F-13 画像底线投影 | 已改 | `/profile` 底线卡显示城市/薪资/雇佣形式，不再只读 dealBreakers |
| F-14 CV 画像检测 | 已改 | `/cv` 以 skills/preferences/targetRoles 判断是否检测到画像 |
| F-21 迭代上限文案 | 已改 | 有成功工具时改为“操作可能已生效，请核对”，不再一律“未能完成” |
| F-11 面试轮次/状态 | 已改 | 轮次从已答主问题/转录推导；无状态显示“未开始” |
| F-04 定位来源候选 | 已改 | `preview_positioning` 失败时返回 `availableRefs`（id/key/sourceQuote） |
| F-19 城市标签 | 已改 | 有 `location` 时缺项写“城市生活成本档位未提供（办公地已明确）” |
| F-05 项目板块 | 部分 | 阈值 80→20 字；prompt 明确“无独立项目不建 projects”；单测通过 |

### 仍未完成 / 新发现

| 问题 | 状态 | 说明 |
|---|---|---|
| F-01 字段级写禁令 | 未完成 | 需要同时改 `intent-constraints`、`profile-signal-capture-policy`、`profile-fact-service` 三层；当前“不要写进画像”仍会封整段会话 |
| F-16 引导态清理 | 未完成 | “确认切换”只暂停 Run，不清 `interviewState`；客户端 PATCH 被 `session-metadata.ts` 422 拒绝，需要服务端 abandon 接口 |
| F-06/F-21 终态事件 | 部分 | 只改了迭代文案；`run.outcome` 事件与 UI 单一投影尚未落地，写成功仍可能被合同/恢复文案覆盖 |
| F-11 评分必需性 | 部分 | 轮次/状态已改；评分不可用仍会推进下一题，`blocked(scoring_unavailable)` 未落地 |
| F-19 底线数据 | 部分 | F-03 修复后会写入 dealBreakers；但 offer 引擎本身仍没有“底线命中”模块，需在评估报告加 hard conflict |
| F-26 CV 目标 JD | 未完成 | `/cv` 仍只从 `reports` 取目标 JD；无报告不能定向 |
| **F-27（新）** | 阻塞 | `create_resume_draft` 在真实 Run 中仍被 `isToolAllowedInMode` 拒绝（`governance:create_resume_draft:allowlist`），而 governance/registry 单测均允许；Run `02a00e4d` 的 contract `allowedTools` 含该工具。说明 durable 执行路径在构造 `toolWhitelist` 时又做了一次窄化，需单独定位 `durable-orchestrator-engine` 的 `currentOperation`/`defaultOrchestrate` 分支。 |

### 48 场景重跑状态

尚未重跑完整 48 场景。原因：F-27 仍阻断第一份 CV，F-01 仍阻断画像补充，F-16 仍阻断多任务连续。当前只对 F-03、F-24 做了真实浏览器复验；其余为单测/类型检查。下一轮先修 F-27 与 F-01/F-16，再跑完整 48 场景。

---

## 9. 第三轮修复进展（2026-12-08 18:58）

### F-27 已修复：CV 工具被 read-scope 误杀

- 根因：`contextToolAllowed` 对“没有私有来源”的工具返回 false，导致 `create_resume_draft` / `save_resume_section` 在受限 read scope 下被当成“不在 Agent 模式”。
- 修复：`context-read-scope.ts`：`sources.length === 0` 时直接允许；read scope 限制的是私有来源，不是工具。
- 附带：`constrainTaskContract` 在没有 `allowedTools` 时不再提前返回，保证任务能力集始终落到 contract。
- 验证：新账号 `test_cold2` 首次生成基础简历草稿 **成功**：`resume_drafts` 4 条，Run `c3a770f3` succeeded，正文无项目经验板块，Python 未被写成会，贡献边界保留。

### F-29（新，阻断 B 组提交）批准 Gate 后工具不执行

- Run：`b9239fe3-0619-44b9-9b6a-bc0c3299f2c7`
- 实际：`create_resume_draft` succeeded；`commit_resume_draft` 第一次返回 `waiting_user` + gate `b6f514e1`；用户点击“批准并应用”后 gate 状态为 `approved`，但 `agent_tool_attempts` 里 `commit_resume_draft` 仍是 `waiting_user`，Run 再次 `waiting_user`，`resume_documents` 仍为 0。
- 推断根因：同一 Run 内同一 `argsHash` + 同一 `requestId` 的 attempt 被 idempotency replay 成旧的 `waiting_user` 结果；gate 批准没有改变 idempotency key，也没有强制新 attempt。与 F-21 的“写后读旧值”同源。
- 修复方向：gate 批准后的 attempt 必须使用新的 idempotency 维度（`gateId + decision` 或 `attemptId + 1`）；`waiting_user` attempt 在 gate resolved 后不能被 replay。
- 影响：第一份 CV 能生成草稿，但不能批准落正式 CV；B 组仍不通过。

### 当前 48 场景状态

- A 组：F-03 修复后可直接保存底线；F-01 仍未修。
- B 组：零起点草稿已通；提交/正式版本被 F-29 阻断。
- C 组：F-24/F-25 已修；扫描计数待复验。
- D/E/G/H/LX：沿用上一轮记录；F-09/F-19 部分修复，F-11 评分、F-06/F-21 终态仍未完成。

下一步：先修 F-29（gate 后新 attempt），再修 F-01 与 F-16，然后重跑 48。

---

## 10. 第四轮进展（2026-12-08 19:12）

### F-27 / F-29 已修复

1. **F-27 read scope 误杀**：`contextToolAllowed` 对无私有来源的工具返回 false；已改为允许。`create_resume_draft` 恢复。
2. **F-29 approved gate 不可见**：`postgres-run-context-source.ts` 在 restricted read scope 下把 `gates` 置空，导致引擎看不到已批准 gate，于是重开 gate。已改为 gate 始终可见（控制面状态，不是私有读取源）。
3. **gate 幂等**：`frozenToolCall` 现在带 `approvalId` / `approvalScopeHash`；`governed-tool-attempt` 用已批准 gate 的精确 scopeHash 判定，不再因 args 漂移重开。

### 真实浏览器验证

- 新账号 `test_cold2`，零起点：
  - Run `c3a770f3` 成功生成基础简历草稿（`resume_drafts` 4 条）。
  - 用户点击“提交保存为正式简历” → 新 gate → 点击“批准并应用”。
  - **`resume_documents` 生成 v1，status=active，label=基础简历，content_hash `40730625...`**。
  - 正文无项目经验板块（projects content 为空），Python 未写入技能，贡献边界保留。
- 这是本轮首次打通“零起点 → 基础 CV 草稿 → 审批 → 正式版本”。

### F-30（新，终态噪声）提交成功后 Run 仍 failed

- Run `35c41723`：`commit_resume_draft` 已成功、CV v1 已落库；随后模型又调用 `create_resume_edit_proposal`，因“简历草稿不存在或不属于当前用户”失败，Run 终态 failed。
- 业务数据正确，但终态错误；与 F-21 同源：合同已满足后，后续失败工具仍把 Run 判死。
- 下一步：`run.outcome` 事件 + 合同成功后停止后续写尝试；或在 `commit_resume_draft` 成功后终止本轮。

### 当前 48 场景状态

- B 组：草稿 + 审批 + 正式版本已通；仅终态 status 被 F-30 污染。
- A/C 组：F-01/F-16 仍未修；F-24/F-25 已修。
- D/E/G/H/LX：沿用上一轮；F-09/F-19 部分修复，F-11 评分、F-06/F-21 完整终态未完成。

下一步：修 F-30（合同成功即终止 + `run.outcome`），再修 F-01/F-16，之后跑完整 48。
