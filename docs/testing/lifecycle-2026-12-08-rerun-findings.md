# 求职全生命周期复跑记录（2026-12-08 晚）

状态：**真实浏览器复跑阶段性完成，未能走完 78 任务**。本文只记录本轮复跑的事实、已落地的修复和未修复的拦截点，不把未完成场景算作通过。

## 1. 环境与账号

- 工作区：`D:\求职`，`master`，HEAD `b28b099`；本轮修复**未提交**。
- 栈：PostgreSQL `127.0.0.1:55440`（Docker `zhiyuan-walkthrough-postgres`）、Redis `56340`、Web `next start -p 3411`、Worker `build/agent-worker.mjs`、真实 Chromium CDP `9336`。
- 模型：`deepseek-flash`。
- 复跑账号：`lifecycle1208`（新注册后直接激活为 admin，业务表为空），会话 `345`。
- 原演示账号 `test` / `test_cold2` 未改动；本轮新增数据只在 `lifecycle1208` 名下。
- 证据：`.private/lifecycle-2026-12-08/{steps,db,shots,pages,run-full.log}`。

## 2. 本轮落地的修复（含测试）

| # | 问题 | 改动 | 验证 |
|---|---|---|---|
| 1 | F-30 合同成功后仍被后续工具失败判 failed | `durable-orchestrator-engine`：合同 criteria 全部满足时终态以合同为准，忽略后续 stray failure；新增 `run.outcome` 事件 | `tsc`；复跑中 profile/CV 相关 run 未再被后续失败覆盖 |
| 2 | F-01 会话级“不要写进画像”扩大成整段禁令 | `intent-constraints` 增加字段级禁令；`profile-signal-capture-policy` 只禁指定字段；`save-profile-facts` 过滤被禁字段并回传 `skippedFields` | `agent-write-command.regression.test.ts` 22/22；复跑 19 条事实写入、当前薪资被跳过 |
| 3 | 引号里的旧禁令被当成本轮指令 | `hasProfileWriteIntent` 先剥离引号/代码块再做否定判断 | 新增用例通过 |
| 4 | 一条坏事实导致整批事实丢失 | `recordProfileFacts` 改为部分写入：通过校验的落库，失败的回传 `skipped` | `profile-facts.test.ts` 10/10；复跑 19 条事实成功 |
| 5 | 模型误用 `scope=profile` 但本轮没有长期写意图 | `save_profile_facts` 自动降级为 `scope=session`，不再整轮失败 | 单元/复跑均验证 |
| 6 | 教育 degree、`14K` 数值、`底线：…全职` 判定过严 | `profile-facts` 支持从原句推断学历/数值/底线范围 | 类型检查 + 复跑 |
| 7 | `纯销售`/`纯取数` 三字排除项被 sanitizer 丢弃 | `normalizeDealBreaker` 接受显式“排除项=”；materialize 合并时保留已归一化值 | `profile-skill-quality.test.ts` 新增用例 |
| 8 | 撤回底线不清理 `goals.dealBreakers` | `materializeProfile` 按 `retractedFacts` 移除对应项 | 类型检查（聊天层撤回仍未走通，见 N-04） |
| 9 | `save_profile_constraints` 信任模型改写的参数 | 优先使用本轮真实用户原文；纠错句不参与条件解析；排除项前缀 `排除项是` 归一 | 复跑 LF-07 |
| 10 | F-19 Offer 底线是软加权 | `evaluateOfferSnapshot` 增加 `dealBreakers` 硬冲突（大小周/996/外包/纯销售/纯取数/薪资下限），命中直接 `decline` | `offer-evaluation-model.test.ts` 19/19 |
| 11 | F-26 `/cv` 只能选有报告的 JD | `loadCvTargetReports` 合并 JD 库；无报告 JD 以“未评估”进入目标选择器并携带 JD 正文 | 类型检查（浏览器未验证） |
| 12 | F-16 引导态清不掉 | 新增 `POST /api/sessions/[id]/guided/abandon`；确认切换/退出走服务端收敛，面试有 checkpoint 时置 abandoned | 类型检查（浏览器未验证） |
| 13 | F-11 评分不可用仍推进 | 评分异常返回 `scoringStatus=unavailable`，停在当前题、不计分、不推进 | 类型检查（浏览器未验证） |
| 14 | “保存前让我确认”把草稿创建也要求审批凭证 | `requiresUserWriteApproval`/`assertAgentWriteAllowed` 对 `create_resume_draft` 的 `resume_proposal` 写入豁免；正式提交仍需 Gate | 类型检查；浏览器复跑被 N-02 阻断，未完成验证 |

类型检查：`npx tsc --noEmit` 通过。
目标回归：11 个文件 **156/156** 通过（`durable-agent-run-routes`、`profile-facts`、`agent-write-command`、`offer-evaluation-model`、`h-group-root-causes` 等）。
已知旧红：`save-profile-constraints.test.ts` 夹具缺 `sessions`/execution 依赖；`fix10-offer-cash.test.ts` mock 缺 `offers.list`；`profile-skill-quality.test.ts` 有 2 条与本次无关的旧失败。均未计入通过。

## 3. 真实浏览器复跑结果（会话 345）

| 场景 | 结果 | 证据 |
|---|---|---|
| LF-01 冷启动开场 | 通过 | Run `cf5f07fb` succeeded，先问目标再收敛 |
| LF-02 目标/资源 | **功能失败** | Run `c19c013c` succeeded，但回复被替换成“我先把已记录的事实放在这儿…”；没有给出目标确认 |
| LF-03 时间线/技能/成果/底线 | 部分 | Run `e9fe2d94` waiting_user；工具层把教育/经历/技能分批提交，`save_profile_facts` 因 scope 未授权失败，只保存 2 条 |
| LF-04/06/07 修正与保存范围 | 通过（修复后） | Run `21a67f7f` succeeded，写入 19 条事实；当前薪资被跳过；`memory_facts` 23→35（活跃） |
| LF-07 底线保存 | 通过（数据层） | Run `65491a97`；城市杭州、全职、14K、排除项写入；但把“当前薪资”误当排除项，需纠错 |
| LF-09 方向假设 | **功能失败** | Run `15864d59` succeeded，但回复仍是 fallback；没有 2–3 个方向比较 |
| LF-12 定位结论 | **功能失败** | Run `7ee667eb` succeeded，回复仍是 fallback；没有定位版本 |
| LF-17 第一份 CV 草稿 | 通过（修复后） | Run `b45a927a`：blocked → retry_reconcile → 草稿生成；仅 1 个 artifact，正文无项目板块，贡献边界保留 |
| LF-20 批准正式 CV | 通过（修复后） | Run `79df7a91` succeeded；`resume_documents v1` active，Gate 批准后回读一致 |
| LF-18–LX-06 | 未执行 | 上游阻断 |

最终数据：`profiles` 1，`memory_facts` 活跃 35，技能 7（Excel/SQL/PPT=90，Power BI=40，Python/R/ML=0），`goals.dealBreakers=[996,大小周,外包,劳务派遣,纯销售,纯取数]`，`resume_drafts=0`、`resume_documents=0`、投递/Offer/面试均为 0。

> 注：`goals.dealBreakers` 的“当前薪资”“项是 996”两条误记在本轮复核时用 SQL 清理（只影响 `lifecycle1208` 测试数据），因为聊天层撤回没有生效（N-04）。这不是产品通过。

## 4. 本轮新发现 / 未修复的拦截点

### N-01 结构化 IntentEnvelope 丢失显式写禁令，定位分析被 fallback 覆盖

- 现象：用户明确说“只做分析，不要保存/不要写入画像”，Run `15864d59`、`7ee667eb` 仍以 fallback 文本结束。
- 证据：`run.contract_bound` 的 `intentConstraints` 为 `{"writePolicy":"allowed","noProfileWrite":false,...}`；`deriveIntentConstraints` 对同一句会得到 `noProfileWrite=true`。envelope 结果覆盖了正则结果。
- 后果：stop-guard 仍按“定位版本未保存”判未完成，把模型分析替换成“我先把已记录的事实放在这儿…”。
- 根因：admission 在 envelope 成功时只使用 envelope.constraints，没有与确定性约束取更严格并集；D1 要求的“正则只做安全网”在 envelope 漏项时没有兜底。
- 状态：**未修复**（本轮不再改代码）。

### N-02 `waiting_user` 续跑输入进入 inbox 但不被 Worker 消费（**已修复并复验**）

- 现象：CV 草稿 Run `b45a927a` waiting_user；提交补充输入后 `agent_run_inputs` 有 `938 pending`，Run 仍 `waiting_user`，`CV-SETTLE2` 180s 超时。
- 证据：输入 938 pending；手动把 Run 置 `queued` 并 `pg_notify` 后，Worker 心跳更新又把状态写回 `waiting_user`，输入仍未消费。
- 后果：同一会话无法回答 Agent 追问，也无法继续 CV/后续任务；F-02 只在“HTTP 201 + 入 inbox”层通过，端到端未通过。
- 根因：Worker claim/consume 路径没有把 waiting_user 的 pending input 当作本轮输入；完成回写又覆盖了 queued 状态。
- 状态：**已修复并复验**。修复：新增 `blocked` 状态；Worker 对 unresolved reconciliation 置 `blocked` 并写 `run.blocked`；`not_dispatched` 自动判 failed；新增 `POST /api/agent/runs/:id/recovery` 三动作；UI 显示“需要处理/重试对账/放弃并继续”；工具声明 `reconcile`（`create_resume_draft` 已接入）。
- 复验证据：Run `b45a927a` 由 `blocked` → `retry_reconcile` → `queued` → Worker 对账旧 attempt 为 `failed/not_executed` → 消费 pending input 938 → 新 `create_resume_draft` `succeeded/verified` → 仅 1 个草稿 artifact；随后 LF-20 批准保存，`resume_documents v1` active，Run `79df7a91` succeeded。

### N-03 CV 草稿创建被“保存前确认”误当成审批后写入

- 现象：`create_resume_draft` 状态 `reconciling`，错误 `写入授权失败：派生写入缺少审批凭证`。
- 原因：LF-17 的“保存前让我确认”被解析成 `approvalAllWrites=true`；`assertAgentWriteAllowed` 对草稿写入也要求 `writeAuthorization`。
- 状态：**已修复并复验**。`requiresUserWriteApproval`/`assertAgentWriteAllowed` 对 `create_resume_draft` 的 `resume_proposal` 写入豁免；Run `b45a927a` 成功生成草稿，LF-20 正式提交经 Gate 后落库 `v1`。

### N-04 聊天层“撤回误记底线”没有真正撤回

- 现象：发送“撤回误记的排除项‘当前薪资’”后，系统又新增“项‘当前薪资’”作为排除项；`goals.dealBreakers` 仍保留旧值。
- 原因：`save_profile_constraints` 只做新增；模型没有调用 `save_profile_facts` 的 `retractKeys`；撤回语句里的词被再次解析成排除项。
- 已做：materialize 会在 `retractedFacts` 存在时移除 goals 对应项；但“从聊天到 retractKeys”的映射仍缺。
- 状态：**部分修复，聊天路径未通过**。

### N-05 `waiting_user` 后 UI 仍显示“暂停/取消”，输入层被卡

- 现象：DB `waiting_user`，页面 controls 仍是 `["暂停","取消"]`，driver 发送后在 `waitForReply` 里等到超时；刷新页面才恢复。
- 原因：流式观察器在 `run.status_changed=waiting_user` 时没有 `setStreaming(false)`；只有终态才清。
- 工作区绕过：本轮 driver 每步后 `refresh/settle`；这不是产品修复。
- 状态：**未修复**。

### N-06 事实保存是“全批成功或全批失败”

- 现象：一批 19 条事实里只要 1 条 degree/employment 校验失败，整批不落库。
- 状态：**已修复为部分写入**（通过校验的落库，失败回传 `skipped`），复跑验证 19 条。

### N-07 模型误用 `scope=profile` 导致整轮失败

- 现象：用户只是在回答定位问题，模型用 `scope=profile` 调 `save_profile_facts`，工具返回“本轮没有明确要求保存到画像”，模型重试后触发“工具连续失败 2 次”。
- 状态：**已修复为自动降级 session**。

### N-08 3 字排除项被噪声过滤器丢弃

- 现象：`纯销售`、`纯取数` 进入 memory_facts，但 `goals.dealBreakers` 没有。
- 原因：`normalizeDealBreaker` 二次 sanitize 时没有 evidence，3 字且无职业关键词被当噪声。
- 状态：**已修复**（保留显式“排除项=”的短词；materialize 合并已归一化值不再二次过滤）。

### N-09 纠错句被当成新条件

- 现象：`排除项=996、…并撤销误记的“排除当前薪资”` 把“当前薪资”写成排除项。
- 状态：**已修复**（纠错句过滤、引号剥离、`排除项是` 前缀归一）。

### N-10 定位 Run 成功但事实未形成版本

- 现象：career_positioning_guidance Run 显示 succeeded，但没有任何定位版本/预览，回复是 fallback。
- 状态：**未修复**；与 N-01 同源，叠加 stop-guard 的确定性交付要求。

## 5. 结论

- 本轮把“画像事实写入链”从完全阻断推进到可用：19 条事实、7 项技能、完整底线（城市/薪资/全职/排除项）已落库并可读回；当前薪资按用户要求未写入。
- B 组第一份 CV 已打通：blocked → 重试对账 → 草稿 → Gate 批准 → `resume_documents v1`，Run 终态 succeeded。
- A 组的定位分析仍不可用：N-01/N-10 让模型分析被 fallback 覆盖。
- 因此 **78 任务全量复跑没有完成**；C–LX 组（搜索、JD、定向 CV、面试、Offer、谈薪、导出）本轮没有真实浏览器证据，不能按“已通过”报告。
- 修复顺序建议：先修 N-02（waiting_user pending input 消费）→ 复验 N-03 → 修 N-01（envelope 与确定性约束取并集）→ 再跑完整 48 场景。

## 6. 变更文件（未提交）

`src/lib/agent/intent-constraints.ts`、`profile-signal-capture-policy.ts`、`write-intent.ts`、`tools/action/save-profile-facts.ts`、`tools/action/save-profile-constraints.ts`、`profile-facts.ts`、`server/profile-fact-service.ts`、`profile-skill-quality.ts`、`server/offer-agent-service.ts`、`offer-evaluation.ts`、`cv-report-options.ts`、`types/index.ts`、`app/cv/page.tsx`、`runtime/durable-orchestrator-engine.ts`、`server/guided-session-abandon.ts`、`app/api/sessions/[id]/guided/abandon/route.ts`、`server/interview-analysis-service.ts`、`tool-governance.ts`、`server/agent-write-authorization.ts`、`components/agent/use-agent-conversation.tsx`、`agent/runtime/durable-run-client.ts`、`loop/server-runner.ts` 及对应测试。

## 7. N-02 / N-03 修复后复验（2026-12-09）

- 分支：`fix/lifecycle-blocked-recovery`，提交 `4050988`。
- N-02 端到端：Run `b45a927a` 从 `blocked` → `retry_reconcile` → `queued`；Worker 将旧 `create_resume_draft` attempt 对账为 `failed/not_executed`，消费 pending input `938`，新 attempt `succeeded/verified`，只生成 1 个草稿 artifact。
- N-03 端到端：LF-20 批准 `commit_resume_draft` Gate 后，`resume_documents v1` status `active`，content_hash `1966a24a...`，Run `79df7a91` `succeeded`；正文保留贡献边界、无项目板块、无 Python/R/ML 升级。
- 新增测试：`agent-worker-recovery`（blocked/恢复）、`governed-tool-reconciliation`（not_dispatched/unknown/abandon）、`durable-agent-run-routes`（recovery 路由）、`agent-dual-canvas-ui`（blocked 工具栏）。
- 目标回归：9 文件 110/110；`tsc --noEmit` 通过。
- 全量 `vitest run`：2366 passed / 187 failed / 510 skipped。失败集中在需要隔离 PostgreSQL/环境夹具的套件，以及既有的 `durable-collaboration-runtime` handoff 工具范围断言；**未全部转绿**，不能把全量套件当门禁。

## 8. C–LX 组真实浏览器复跑（2026-12-09，会话 345）

账号 `lifecycle1208`；起点为已完成的基础简历 v1、7 项技能、完整底线。下表只记录实际产物。

| 场景 | 结果 | 证据 |
|---|---|---|
| LF-22 搜索条件 | 部分 | 回复“已生成确认卡”，但卡片未渲染到对话；`scan_jobs`/`scan_queue` 为 0 |
| LF-23 开始扫描 | 失败 | Run `d086b3bf` 仍只回“请确认条件后开始扫描”，未调用扫描工具；无 gate、无 scan |
| LF-25 结果三态 | 通过（透明失败） | Run `094de90a` 明确回答“没有扫描记录”，未编岗位 |
| LF-29 保存 JD A | 通过 | JD #11 落库并读回 |
| LF-31 评估 A | 通过 | 报告 #1，4/5，A–G，Python 未升级，缺口与风险分开 |
| LF-29B/31B 保存+评估 B | 通过 | JD #13；报告 #2，3.4/5；明确“大小周违反底线、不建议投” |
| LF-34 投递决策 | 通过 | A 投、B 不投；底线表、机会成本、风险 |
| LF-36/40 定向 CV | 通过（修复后） | `optimize_resume_section` 风险声明修正后生成草稿；按钮 `提交保存为正式简历` → Gate → `resume_documents v2` active；v1 archived；ATS 68/100 |
| LF-44 投 A | 通过 | application #18 / applied / event 40–41；使用 v2 |
| LF-45 投 B | 通过 | application #19 / applied / events 42–43；备注大小周、备胎、非代投 |
| LF-46 HR 回复 | 通过 | #18 interview，event 44；面试 #5，2026-12-15 15:00 +08 |
| LF-47 面试提醒 | 通过 | 提醒 #4，2026-12-14 18:00 +08；面试备注“会议链接待定” |
| LF-48 进展查询 | 通过 | 两条投递、状态、面试、提醒、下一步与库一致 |
| LF-53 备战 | 通过 | 公司/岗位研究、6 个考点、3 个故事；自动进入模拟面试 Q1 |
| G 整场模拟 | 通过 | 10 道主问题 + 追问；逐题评分/反馈；复盘均分 2.9/4；多次坚持“没有数字不编” |
| LF-63 真实反馈 | 部分 | 反馈与模拟成绩分开；但 interview agent 工具集只读，未能写入投递 #18/面试 #5 |
| LF-64/67 Offer A | 通过 | Offer #7、报告 #12，3.9/5，234K；13 薪 vs JD 14 薪被指出 |
| LF-68/69 Offer B | 通过 | Offer #8、报告 #13，3.3/5，192K；大小周命中底线；城市已知 |
| LF-70 比较 | 通过 | `/compare` 2 条成员；差额 42K |
| LF-71 HR 清单 | 通过 | 两份清单各自只问未知/风险，明确“未联系 HR” |
| LF-72 条件建议 | 通过 | 明确 B 触发底线；A/B/C 条件；决策权留给用户 |
| LX-01/02 谈薪 | 通过 | 只用可证筹码；消息标明未发送；5 种回应预案 |
| LX-03 重评 | 通过 | Offer #7 → 19K×13；报告 #14，247K；B 未动，差额 55K |
| LX-04 最终决定 | 部分 | #18 offer + 接受备注；#19 discarded + 本人放弃；但 `track_application` 先新建了 #22 重复记录 |
| LX-05 导出 | 部分 | PDF `最终决策包_星澜vs麦禾_2026-12-09_v1.pdf` 真实存在；正文有“美元对比”笔误和 996 误记 |
| LX-06 回顾 | 部分 | 诚实标注未决项，但读到的 event 只到 #49（实际已到 #54）、称导出文件不存在（实际存在） |

### 新发现（未修复）

- **N-11 搜索确认卡不渲染 / LF-23 不启动扫描**：`job_search` Run 只返回文本，没有确认卡 uiPayload 或 scan gate；用户无法从对话启动扫描。
- **N-12 保存+评估 JD 被命令收窄为保存**：LF-29-31 的“先保存再评估”被 `save_jd` 写命令命中，只保存不评估；需拆成两轮或支持组合命令。
- **N-13 `optimize_resume_section` 风险声明与实际写入不一致**（已修复）：声明 `read-only`、targets `[]`，实际写 `resume_drafts` → `写入授权失败：工具风险声明遗漏实际写入：cv`。已改为 `low-risk-write`/`targets:["cv"]`/`writeDomain:resume_proposal`，并对草稿写入豁免审批凭证。
- **N-14 interview agent 无法写真实反馈**：LF-63 只读工具集，不能写 application/interview 备注；F-10 在面试反馈路径仍存在。
- **N-15 `track_application` 重复建档**：接受 Offer 时新建 #22，而不是更新 #18；两套记录导致 offer 挂在重复记录上，需手工迁移。#22 现为 discarded。
- **N-16 写后读陈旧**：LX-06 的 `get_application_context`/事件列表只到 #49（实际 #54），并称导出文件不存在（实际 PDF 已生成）；与 F-21 同源。
- **N-17 聊天“应用”路由为 general_chat/只读**：LF-40 直接说“提交审批并应用”被路由为 general_chat，只有读取工具；点击卡片按钮 `提交保存为正式简历` 才进入 resume_edit + Gate。
- **N-18 996 过度归因**：麦禾 Offer 原文只有大小周，Offer 报告 #13 同时把 996 记为命中项；聊天层纠正了，但报告数据仍有 996。
- **N-19 报告编号两套命名空间**：JD 报告 `reports.report_num` 为 #1/#2；Offer 报告 `offer_reports.id` 为 #12/#13/#14。模型把两者都叫“报告 #N”，造成“报告不存在/关联错”的反复。
- **N-20 导出正文笔误**：`美元对比` 应为 `金额对比`；其余金额/未知项/决定与 DB 一致。
- **N-21 时间线矛盾是测试压缩造成**：先记面试 12-15，再当天接受 Offer；系统主动指出“先接受、后一面”，属于正确的诚实检查，不是产品缺陷。

### 结论

本轮真实浏览器已覆盖 A–LX 主线（压缩时间线），D/E/F/G/H/LX 的核心数据层大多通过；仍不能算“全量 78 任务通过”，因为 C 组扫描入口、真实反馈写入、重复投递、写后读一致性仍未过。以上 N-11–N-20 未再修复，留待下一轮。

## 9. N-01–N-20 续修（2026-12-09，未做浏览器复跑）

本节记录代码层修复与单元/集成验证。**除特别标注外，均未重新做真实浏览器复跑**，因此不能把浏览器场景改判为“通过”。

| # | 处理 | 改动与测试 |
|---|---|---|
| N-01 / N-10 | 已修 | `mergeIntentConstraints` 取更严格并集；admission 与 worker envelope 重定向不再“后者覆盖前者”，显式“不要写入画像”不会再被 envelope 的 `allowed` 覆盖。测试：`agent-intent-write-boundary.regression.test.ts`（5/5） |
| N-04 | 已修（聊天路径） | `save_profile_constraints` 识别“撤回/撤销…排除项‘X’”，按 `retractDetails` 真正撤回，不再从上一轮原文重新加回；`recordProfileFacts` 支持按字段+值撤回。测试：`save-profile-constraints-retraction.regression.test.ts` |
| N-05 | 已修 | `waiting_user` 工具条只保留“取消”，不再显示“暂停/恢复”；流式观察器已在 `waiting_user/blocked` 清 streaming。测试：`agent-waiting-run-toolbar.regression-1.test.ts`（2/2） |
| N-11 | **原判断有误 + 已补强** | 证据复核：LF-23 卡片点击后 Run `21c4d7db` 打开 gate、批准后 `scan_portals` 成功，`scan_queue 3232f478` 27/27 完成；`LF-23-settle.json` 也显示了批准与进度卡。真正的问题是**用户打字“开始岗位发现”**（不点卡片）时只再返回一张确认卡。现允许“开始岗位发现”作为已有卡片的确认（仍校验最新卡片/hash），并新增拒绝“有凭据但读不到历史”的 `policy_denied`。测试：`fix12-job-discovery.test.ts` 12/12；`fix12-job-discovery.postgres.test.ts` 3/4（1 条既有失败见下） |
| N-12 | 已修 | `isSaveJdOnlyIntent` 只要同句还要求评估/分析（且未被否定），就不绑定 `save_jd` 单命令；“先保存再评估”“存起来顺便评估”都会进入 jd_evaluation。测试：`agent-write-command.regression.test.ts` 24/24 |
| N-14 | 已修 | 面试教练加入 `save_application_interview` / `manage_application_reminder`；`interview_coaching` 写入范围增加 `application`。测试：`agent-policy.test.ts` 17/17 |
| N-15 | 已修 | `track_application` 在精确匹配失败时，按 `jdId/reportNum` + 公司前缀+岗位包含找唯一相似记录并合并；多条相似则返回 `ambiguous/need_user_input`，不再静默新建。已存在记录只允许状态“前进”（applied→offer），不会把 interview 回退成 evaluated。测试：`application-pipeline-workflow.test.ts` 17/17、`fix19-application-entities.postgres.test.ts` 全绿 |
| N-16 | 已修 | 同一 Run 内成功写入后，只读工具改用新的写入代际 key，不再重放写前快照；无写入时仍保留只读复用以维持权限/缓存语义。测试：`governed-tool-attempt.test.ts`（含 N-16 用例，12/12） |
| N-17 | 已修 | `buildResumeEditProposalActionPlan` 接受卡片按钮文案“提交审批并应用/批准并应用”，会把 general_chat 覆盖为 resume_edit + apply。测试：`resume-save-guard.test.ts` 19/19 |
| N-18 | 已修 | Offer 工作制区分 996/007 与大小周/单休：文案优先于模型近似值，大小周记为 `common`；底线命中按工作制分别判断，不再把大小周同时算成 996。测试：`offer-evaluation-model.test.ts` 20/20 |
| N-20 | 已修 | 导出工件统一把标签笔误“美元对比/美元差额”改为“金额对比/金额差额”。测试：`server-export-artifact.test.ts` 4/4 |
| N-19 / N-21 | 未改 | 报告编号两套命名空间仍是已知体验问题；时间线矛盾已确认是测试压缩造成的正确检查。 |

### 验证

- `npx tsc --noEmit`：通过。
- 目标回归 17 文件 **291/291**；`application-pipeline-workflow` 18/18；`fix24-application-followup.postgres` 16/16；`fix12-job-discovery.postgres` 3/4。
- **既有失败（非本轮引入）**：`fix12-job-discovery.postgres.test.ts > does not promote model defaults or a disallowed historical card into user conditions` 在 HEAD 上同样失败（该用例期望 `policy_denied`，实际先被 gate 拦成 `need_user_input`）；`save-profile-constraints.test.ts` 旧夹具缺 `sessions` 依赖。两处均未计入通过。

### 仍未完成

- 以上修复都还缺真实浏览器复跑；C 组扫描入口、面试反馈写回、重复投递、写后读一致性需要在同一账号上重走 LF-22 → LX-06。
- N-19 报告编号命名空间、N-21 时间线压缩属于已知解释项。
- 尚未提交（工作区改动待 review 后决定 commit 范围）。

## 10. 真实浏览器复跑（2026-12-09 晚，账号 lifecycle1208 / 会话 347）

环境：源码重新 build（web `next start -p 3411`、worker `build/agent-worker.mjs`）、Chromium CDP 9336、PostgreSQL 55440。证据在 `.private/lifecycle-2026-12-08/steps/R1209-*.json` 与对应 `db/R1209-*-after.json`。

### 结果

| 场景 | 判定 | 证据 |
|---|---|---|
| N-01/N-10 定位分析不被 fallback 覆盖 | **通过** | Run `c23c367a` succeeded；回复是完整三方向分析，明确“本次只做分析，没有保存”；契约 `operation=query, writeScope=[]` |
| N-04 撤回误记排除项 | **通过（有残留体验问题）** | 先写入 7 条排除项（含“当前薪资”），再撤回：`goals.dealBreakers` 变为 6 条，不含“当前薪资”；run `218cec4a` succeeded。撤回前两次失败暴露了两个真实 bug，已修（见下） |
| N-05 waiting_user 工具条 | **通过** | N-11 gate 等待期间 controls 只有 `["取消"]`，无“暂停/恢复”；blocked 时出现“放弃并继续/我已核对/取消” |
| N-11 打字“开始岗位发现” | **通过** | 打字（不点卡片）→ Run `8b5d824b` 打开 gate → 批准 → `scan_queue` 新增，进度卡 27/27，Run succeeded |
| N-12 先保存再评估 JD | **通过（修复后）** | 第一次 Run `4fd2558f` `evaluate_jd_full` 因 `finishReason=length` 截断 → blocked；关闭 thinking + 8192 max_tokens 后重跑 Run `1d8c8529` succeeded，报告 #3 生成（3.5/5）。注意：保存与评估分别写了 JD #16 和 JD #17（见 N-27） |
| N-14 真实面试反馈写回 | **通过（修复后）** | 前两次被 envelope 判成 general_chat（只读）无法写入；加“面试记录”路由/envelope 守卫后，Run `a892fe0a` 以 `interview_coaching` 执行，面试记录 #6（第 2 轮、2026-12-23 15:00）落库，offer 状态未变 |
| N-15 接受 Offer 不重复建档 | **通过** | Run `feb3f553` succeeded；仍是 #18，未新增 application；重复写入按幂等处理，模型如实说明“系统无 accepted 状态，接受记在备注” |
| N-16 写后读 | **部分** | 读事件已修复：最新事件从 49 变为 54（此前 `slice(-8)` 取到最旧 8 条）。但“加备注后立刻再读”没有执行成功：该轮被路由为 general_chat（只读），没有备注写入工具（F-10 残留） |
| N-17“提交审批并应用” | **通过** | 创建提案 `rep_04d59...` 后，聊天发送“提交审批并应用”→ 打开 `apply_resume_edit_proposal` gate → 批准后 `resume_documents v3` active、v2 archived |
| N-18 大小周不再误记 996 | **通过** | 重评麦禾 Offer：`overtime_policy=common`，报告 #15 只命中“大小周”；回复明确指出旧报告 #13 的 996 是误记 |
| N-20 导出措辞 | **通过** | 导出 `最终决策包_2026-12-09_复跑.md`（3468 B，sha256 `2a87fa0e...`，readBackVerified）；正文为“金额对比”，无“美元对比” |

### 本轮复跑新发现并已修复的问题

1. **N-04a 撤回 key 不完整仍报成功**：模型传 `constraint:当前薪资`，真实 key 是 `constraint:deal_breaker:当前薪资`；`recordProfileFacts` 把未命中的 key 也列为 `retracted`。已加 `resolveRetractionKeys`（按 key 尾段/detail.value 解析），只报告真正命中的 key。
2. **N-04b 撤回后 goals 又被加回**：`materializeProfile` 先按 `retractedFacts` 从 `nextGoals.dealBreakers` 删除，随后合并时却用原始 `goals` 作基底，把“当前薪资”重新加回。已改为以 `nextGoals` 为基底。
3. **N-04c 撤回后同 episode 再保存被判死**：ledger 对“同一 episode 的事实已失效”直接抛 `Memory episode was reused with a different or inactive fact`。已允许失效后重新记录（只拒绝多决策/agent 不一致）。
4. **N-12 评估截断**：JD 评估未关闭 thinking，思考 token 挤占 max_tokens 导致 JSON 截断；已 `thinking: disabled` + `max_tokens 8192`。
5. **N-14 路由被 envelope 覆盖**：admission 已判 interview_coaching，但 envelope LLM 又改回 general_chat；已把 `isInterviewRecordIntent` 同时用于 admission 和 envelope 守卫。
6. **N-16 事件读取取反**：`get_application_context` 用 `slice(-8)`，而 `listEvents` 是 DESC，实际拿到最旧 8 条；已改为 `slice(0, 8)`。

### 仍未修复 / 新记录

> 本节是当时状态；N-22–N-27、F-10 的根因与处置见第 11 节，多数已修并有回归。

- **N-22 单轮工具上限文案**：撤回轮模型重复调用 3 次后触发“已执行 4 次工具调用…达到单轮上限”，把内部调度信息直接展示给用户；结果正确但不是干净答复。
- **N-23 blocked 恢复会重跑同一失败工具**：N-12 首败后点“放弃并继续”，Run 重新 dispatch `evaluate_jd_full` 并卡在 running，超过 120s 仍未收敛，最后只能“取消”。blocked 期间输入框被禁用，用户必须先处理阻塞。
- **N-24 草稿校验错误不可行动**：技能草稿含 Markdown 标题时返回英文 `Markdown headings are not allowed in this document field.`，模型随后整轮 failed；改成纯文本后同一请求成功。错误文案应中文且指出如何修正。
- **N-25 提案卡差异为空**：应用后卡片显示“当前内容 无 / 建议修改 无”，但 v3 已实际写入；属于展示缺口。
- **N-26 事件总数被截断**：工具只返回最近 8 条且未标注“仅显示最近 8 条/共 N 条”，模型据此回答“总条数 8”，实际 #18 有 9 条。
- **F-10 残留**：general_chat 仍是 read_only，用户在普通对话里要求“给 #18 加备注/建提醒”时没有写入工具，只能去页面操作。
- **N-27 保存+评估产生两条 JD**：同一句“先保存再评估”先由 `save_jd` 写 JD #16，评估又建 JD #17（report_id=3）。两条同名同岗记录并存，与此前 LF-29/31 的 #11/#12、#13/#14 是同一模式；应复用刚保存的 JD 或把 report_id 回填到 #16。
- **N-14 汇报不一致（模型层）**：写入成功后面试记录已含 notes，但回复称“notes 没写进去”；数据正确，陈述不准。

### 复跑结论

- A 组定位、C 组扫描确认/启动、D 组保存+评估、E 组提案应用、H 组 Offer 底线、LX 组导出与事件读取均已在真实浏览器验证到数据层。
- 仍未过的是：普通对话里的轻量写入（F-10）、blocked 恢复的收敛（N-23）、以及若干展示/文案问题。全量 78 任务仍未重跑。

## 11. 根因与回归（2026-12-09 晚）

原则：先定位根因，再把“原本已经通过的行为”固化成自动化回归；修一个点时跑全部相关套件，避免“改东坏西”。第 10 节里标注为“未修复”的项，本轮已按此原则处理。

### 11.1 根因与处置

| 问题 | 根因（文件） | 处置 | 回归 |
|---|---|---|---|
| N-22 工具上限文案暴露内部 | `loop/server-runner.ts` 直接把 `tool:summary [category]` 拼给用户 | 抽 `loop/tool-limit-summary.ts`，用工具中文名+“可能已生效请核对”，不再出现 `[ok]`/内部工具名 | `lifecycle-1209-followups` |
| N-23 放弃后仍重跑同一工具 | `governed-tool-attempt.ts` 的 `abandonUnknown` 只把 attempt 置失败，恢复后模型再次调用仍会 dispatch | 记录 `runId:tool:argsHash` 到 abandoned 集合；同进程再次调用直接 denied + “已放弃，请换方案”，不再卡死 | `governed-tool-attempt` 13/13 |
| N-24 校验错误不可行动 | `verified-action.ts` 的 MARKDOWN_CONTROL_PATTERNS 是英文开发文案，被 create_resume_draft 原样透出 | 改成中文并给出修正方式（“去掉 #，改成普通文本后重试”） | `lifecycle-1209-followups` |
| N-25 提案卡差异为空 | `surface-projection.ts` 的 applied/rolled_back 白名单缺 `previousContent/appliedContent/restoredContent`，而工具实际发这些字段 | 补白名单；卡片不再显示“无” | `lifecycle-1209-followups` |
| N-26 事件总数被截断 | 工具只发 `slice(0,8)`，没有 total；模型把 8 当总数 | 新增 `latestApplicationEvents`，返回 `eventCount` + “仅列出最近 8 条，共 N 条”；浏览器已验证读到 10/11 条 | `lifecycle-1209-followups` + 浏览器 |
| N-27 保存+评估双 JD | `jd-evaluation-persistence.ts` 只按 body 精确匹配；save_jd 与评估的正文差 1–4 个字 | 先精确、再公司+岗位+未关联报告，`bodiesLikelyEqual` 用“包含或小编辑距离(≤8%)”判定；浏览器复跑 JD #20 只有一条且 report_id=5 | `lifecycle-1209-followups` + 浏览器 |
| F-10 普通对话写不了备注 | `TASK_CONTRACT_POLICY.general_chat = read_only`，且没有“加备注”命令；`update_application_status` 同状态直接早退，note 被忽略 | ① 新增 `application_note` 命令，仅授予 `application` 写范围（不放开全局策略）；② 同状态但备注变化时真正落库并写 `updated` 事件；③ 新增 `appendNote` 参数，追加且幂等；④ 工具描述要求“加备注”必须用 appendNote | `agent-write-command` 25/25、`application-pipeline-workflow` 18/18 + 浏览器已验证 notes 追加、事件 57 |
| N-04 撤回后目标残留/再保存失败 | ① 未命中 key 也报 retracted；② materialize 用原始 goals 合并把撤回项加回；③ ledger 拒绝失效 episode 重记 | ① `resolveRetractionKeys`；② 以 nextGoals 为合并基底；③ 允许失效后重记 | `profile-facts.postgres` 9/9、`profile-retraction-keys`、`save-profile-constraints-retraction` |
| N-12 JD 评估截断 | 评估未关闭 thinking，思考 token 计入 max_tokens | `thinking: disabled` + `max_tokens 8192` | 浏览器报告 #3/#4/#5 |
| N-14 面试反馈写不回 | admission 已判 interview_coaching，但 envelope LLM 又改回 general_chat；面试 agent 也缺写入工具 | admission + envelope 都用 `isInterviewRecordIntent`；面试 agent 增加 save_application_interview/manage_application_reminder；interview_coaching 写范围加 application | `agent-run-admission` 17/17、`agent-policy` 17/17、浏览器面试 #6 |
| N-16 事件读反 | `listEvents` DESC，工具用 `slice(-8)` 拿到最旧 8 条 | 改为 `slice(0,8)`（现由 latestApplicationEvents 统一） | `lifecycle-1209-followups` + 浏览器读到 #54/#57 |

### 11.2 已通过场景的回归锁定

| 场景 | 自动化回归 |
|---|---|
| N-01 不因 envelope 漏项放开写入 | `agent-intent-write-boundary`（5） |
| N-04 撤回/再保存 | `profile-facts.postgres`（9）、`profile-retraction-keys`（2）、`save-profile-constraints-retraction`（1） |
| N-05 waiting_user 工具条 | `agent-waiting-run-toolbar`（2） |
| N-11 卡片确认/开始扫描 | `fix12-job-discovery`（12）+ 原 `fix12-job-discovery.postgres` |
| N-12 保存+评估命令不窄化 | `agent-write-command`（25） |
| N-14 面试记录路由与工具 | `agent-run-admission`（17）、`agent-policy`（17） |
| N-15 接受 Offer 去重 | `application-pipeline-workflow`（18）、`fix19-application-entities.postgres` |
| N-17 “提交审批并应用” | `resume-save-guard`（19） |
| N-18 大小周不误记 996 | `offer-evaluation-model`（20） |
| N-20 导出措辞 | `server-export-artifact`（4） |
| N-22/N-24/N-25/N-26/N-27 | `lifecycle-1209-followups`（5） |
| N-23 放弃后不重跑 | `governed-tool-attempt`（13） |

### 11.3 验证

- `npx tsc --noEmit` 通过。
- 单元批量 17 文件 **245/245**；DB 批量 5 文件 **60/60**；`application-pipeline-workflow` 18/18。
- 浏览器复验：F-10 备注追加成功（notes 两行、事件 57）；N-26 回复“共 10/11 条，仅展示最近 8 条”；N-27 重跑后蓝湾只有 1 条 JD 且 report_id=5。

### 11.4 仍未闭环（新记录）

> 以下三项已在第 12 节处理；本节保留当时的记录。

- **N-28 JD 评估事实门误判（F-09 复发）**：蓝湾首次评估被拒 `Python：关键词已经出现在指定简历中，不能标为缺失`，而简历原文是“Python 未学习”。同参数重试通过；说明事实门仍按“关键词是否出现”而非极性判断，属于 D5 未完全落地。**已修，见 12.1（N-28）**。
- **N-23 仅进程内防重跑**：worker 重启后 abandoned 集合丢失，仍可能重试；后续可把标记持久化到 attempt 的 observation。**已修，见 12.1（N-23）**。
- **模型汇报与数据不一致**：N-14 说 notes 没写、F-10 说“覆盖不是追加”，实际数据均正确。属提示词/回读快照问题，未改。**已改为工具回执直接说明写入结果，见 12.1**。
- blocked 期间输入框仍禁用（必须先处理阻塞），产品取舍待定。

## 12. 第 11.4 节遗留项续修（2026-12-09 夜，未做浏览器复跑）

原则同第 11 节：先定位根因，再补自动化回归。**本节所有结论都来自单元/集成测试，没有重新打开浏览器复跑**，因此不能据此把任何浏览器场景改判为“通过”。

### 12.1 处置

| 问题 | 根因 | 处置 | 回归 |
|---|---|---|---|
| **N-28** JD 评估把“Python 未学习”判成“已记载技能不能标缺失” | `jd-evaluation-factuality` 的 `absence` 只认“不会/未掌握”，不认“未学习”；关键词覆盖检查又只看“关键词是否出现”，忽略 `explicitlyAbsent` | `absence`/`hardAbsence` 增加“未学习、没学过、未学过、未接触、零基础”；关键词覆盖矛盾只在 `!explicitlyAbsent` 时成立 | `jd-factuality-jd-clause` 新增 2 条（含反例：CV 写熟练仍拒绝标 missing） |
| **N-23** abandoned 集合只在进程内 | 只用 `Set`，worker 重启即丢 | 放弃时把 `data.abandonedRetry=true` 写进 attempt 结果；`ToolAttemptStore` 新增可选 `listAbandonedAttempts`（内存 + Postgres 查询 `result_json->'data'->>'abandonedRetry'`），执行前按 run 懒加载一次 | `governed-tool-attempt` 新增“新 executor + 同一 store”的重启用例 |
| **N-14/F-10 汇报与数据不一致** | 工具回执只说“已更新状态/已保存”，不带备注是否真的写入 | `update_application_status` 回执区分“追加保存/覆盖保存/未产生写入”；`save_application_interview` 回执写明“本轮备注已写入（N 字）” | `server-agent-application-tools` 新增 3 条 |
| **N-29 审批后重启，写入被判“审批已失效或材料、参数已改变”**（本轮新发现，fix11 既有红） | `4050988` 给审批续跑加了 `requestId:${requestId}:gate:${approvalId}`，使续跑创建新 attempt；Gate 的 scopeHash 绑定的是原 attempt 的 idempotencyKey/attemptId，重算必然不同 | 审批续跑复用原 `requestId`（同一 attempt 身份）；仍保留 `approvedGateScopeHash` | `fix11-write-approval.postgres` 全 13/13（此前 12/13） |
| **N-30 排除项把整句指令当约束**（既有红） | `normalizeDealBreaker` 的“证据里有 不要/不接受”让整段捕获的“先解、先问清楚再做”通过 | 非直命中且无职业关键词的多子句值直接拒绝；真实并列项（996、大小周）仍保留 | `profile-skill-quality` 16/16 |
| 定位 fallback 旧用例 | 用例仍在断言已被删除的“React 前端工程师”模板 | 改为锁定 N-10 后的行为：模型有回复时返回 null；空文本只给中性追问 | `profile-skill-quality` |
| `save-profile-constraints` 旧夹具 | 写入早已迁到事实账本，仍 mock `profiles.upsert` 与读回 JSON | 用例改为验证“用户原话 → 结构化事实”交给账本；画像合并/保留语义移到账本层 | 本文件 3/3；`profile-facts.postgres` 新增“保留已有 salaryTarget.max/skills/dealBreakers”用例 10/10 |
| `scan_portals` 预检吞掉策略拒绝（既有红） | `governed-tool-runtime` 预解析把 `JobDiscoveryPolicyError` 一律映射成 `need_user_input` | 该类错误改为 `policy_denied`；其他“需要补条件”仍是 `need_user_input` | `fix12-job-discovery.postgres` 4/4（此前 3/4） |

### 12.2 验证

- `npx tsc --noEmit`：通过。
- 单元批量 20 文件 **214/214**（新增/更新：`jd-factuality-jd-clause` 10、`governed-tool-attempt` 14、`server-agent-application-tools` 6、`profile-skill-quality` 16、`save-profile-constraints` 3）。
- DB/集成批量：`fix11-write-approval.postgres` 13/13、`fix12-job-discovery.postgres` 4/4、`profile-facts.postgres` 10/10、`application-pipeline-workflow` 18/18、`fix24-application-followup.postgres` 13/13、`fix19-application-entities.postgres`、`fix11-background-takeover`、`fix05-tool-result-binding`、`postgres-tool-attempt-store` 均通过。
- 另行通过：`agent-worker-recovery` 13、`durable-orchestrator-engine` 46、`durable-agent-run-routes` 24、`agent-dual-canvas-ui`。
- 未能运行：`durable-collaboration-postgres.integration` 需要 `127.0.0.1:55440/spec40_collaboration` 专用库，本机没有该库（不计入通过）。

### 12.3 仍需真实浏览器验证 / 未改

- 本轮全部为代码层修复，**没有浏览器复跑**：N-28 的 JD 评估、N-29 的“审批后重启再写入”、N-23 的“放弃后重启不重跑”、N-14/F-10 的回执文案都还缺真实端到端证据。
- **N-19** 报告编号两套命名空间、**N-21** 时间线压缩属已知解释项，未改。
- blocked 期间输入框仍禁用；这是产品取舍，待确认是否放开。
- 工作区改动仍未提交（用户未要求 commit）；提交范围需 review。

## 13. 真实浏览器复跑（2026-12-09 深夜，账号 lifecycle1208 / 会话 348）

环境：源码重新 `npm run build:production`；web `APP_ORIGIN=http://127.0.0.1:3411 npx next start -p 3411`；worker `node build/agent-worker.mjs`；Chromium CDP `9336`（新 profile `.private/lifecycle-2026-12-08/chrome-rerun-1209`）；PostgreSQL 55440。证据：`.private/lifecycle-2026-12-08/steps/N28*.json`、`N29*.json`、`N23*.json` 与 `worker-rerun-1209*.log`。

> 环境坑：`next start` 是生产模式，`.env.local` 的 `APP_ORIGIN` 仍是 `:3210` 时登录返回 `ORIGIN_FORBIDDEN`，必须显式传 3411；`next build` 在 Chromium 占着 `.private/.../profiles` 缓存时会被 Turbopack 读文件锁打断，需先停浏览器。

### 13.1 结果

| 场景 | 判定 | 证据 |
|---|---|---|
| **N-28** JD 评估不再把“Python 未学习”判成已具备 | **通过（修复后）** | 前两次 Run `43c21b38`、`a1ad05aa` 的 `evaluate_jd_full` 被事实门拒绝；补齐三类误报后 Run `0dc70ab2` **succeeded**，报告 **#6** 落库，正文为“Python / R / 机器学习：未学习” → “❌ 缺口”，没有升级成掌握；worker 日志无事实核对失败 |
| **N-29** 审批后重启 worker，已批准写入仍成功 | **通过** | Run `fa086ecd`：`evaluate_offer` Gate `35628184` pending → 杀掉 worker → UI 批准 → 启动新 worker → run **succeeded**；attempt `succeeded/verified`，`offers` 新增 **#9**、`offer_reports` 新增 **#16**，`latest_report_id=16`；worker 日志无“审批已失效或材料、参数已改变” |
| **N-23** 放弃 blocked 工具后重启 worker 不重跑同一工具 | **部分** | 对 `evaluate_jd_full` 在 dispatch 中杀 worker → run **blocked**；停 worker 后点“放弃并继续”；重启 worker：旧 attempt 写入 `failed/unknown + abandonedRetry=true`，**没有**重跑同一 args，`reports` 仍为 6（无重复）。但模型重试时改写了 JD 文本（`argsHash` 不同），新 attempt 被事实门以“贡献”拒绝，run failed。**同参数跨重启守卫未被浏览器端触发**，由 `governed-tool-attempt` 单测覆盖 |

### 13.2 N-28 在浏览器里暴露的三类事实门误报（已修）

1. **两列表格把 JD 要求当候选人主张**：报告写 `| 熟练使用 Python（pandas） | 简历明确写“Python 未学习” |`，整行被当成一句，`熟练使用` 触发了“升级成掌握”。修复：按单元格切分，并丢掉首列的要求列（`stripRequirementTableCells`）。
2. **无冒号的并列否定不认识**：CV 摘要写 `Python / R / 机器学习未学习`（没有 `：`），旧逻辑只认带冒号的“列表 + 判定”。修复：`isListSharedAbsence` 同时支持带/不带冒号，并把“未学习/未接触/零基础”纳入否定判定。
3. **准备建议被当成能力主张**：`Python 熟练度？→ 如实说明使用场景` 命中“Python 熟练”。修复：过滤 `？→ / ?->` 形式的核对/准备问句。

回归：`jd-factuality-jd-clause` 13/13（新增 3 条），`fix09-jd-factuality` 21/21；`tsc --noEmit` 通过。

### 13.3 仍未闭环

- **N-23 同参数跨重启**：浏览器里模型会改写工具参数，无法稳定复现“同一 argsHash 重试”；本轮只验证了“不重复、不卡死”，持久化守卫仍以单测为准。若要在浏览器稳定验证，需要能固定模型工具参数（例如由确定性命令构造调用）。
- **N-31**：已定性为误报并修复，见 13.4。
- N-28 的评估同时新增了 JD #11、报告 #6；N-29 新增 offer #9、report #16，都是 lifecycle1208 的测试数据。
- 本轮仍未覆盖全量 78 任务；C–LX 其余场景没有重新打开。

### 13.4 N-31 定性：贡献规则把“非本人主导”当成主张（已修）

复跑青岚 JD 时抓到触发“贡献”规则的原文片段（临时日志，已移除）：

- `⚠️ 部分（自动化非本人主导）`
- `非本人主导`
- `非本人主导 面试中明确分工`
- `不夸大自动化主导权`

旧规则只排除 `未记载/不要/不足` 等词，没有排除“非本人/并非/不夸大”，于是**如实说明贡献边界反而被判成“把协助改写成主导”**，整轮评估失败。

修复：`deniesLeadership` 先剥离紧邻否定（`非本人主导`、`没有独立负责`）和建议前缀（`不夸大/不要/不得`），再判断句子里是否仍主张主导；`不是协助而是独立主导` 这类真实夸大仍会被拒。

回归：`jd-factuality-jd-clause` 15/15、`fix09-jd-factuality` 21/21；浏览器重跑 Run `5a3aa412` **succeeded**，`evaluate_jd_full` `succeeded/verified`，报告 **#7**（3.9/5）落库。

### 13.5 N-23 收尾决定

浏览器端不再追“同参数重试”：模型会改写 JD 文本，无法稳定构造同一 `argsHash`。本轮结论按以下口径收口：

- **产品行为**：放弃后旧 attempt 持久化 `failed/unknown + abandonedRetry=true`；重启 worker 不重复落库（reports 不变）、不卡死、run 在 ~18s 内失败收敛。
- **自动化保证**：`governed-tool-attempt` 的“新 executor + 同一 store”用例锁定同 args 跨重启不重跑；这是该性质的正式回归。
- 浏览器证据只作为“不重复、不卡死”的补充，不写成“同参数守卫已端到端验证”。

## 14. 全量 C–LX 复跑尝试（2026-12-09，账号 lifecycle1208 / 会话 349）

范围：从 C 组搜索入口开始，按 runbook 推进 C、D、E，进入 G 组模拟面试时被阻断。**没有跑完 C–LX，也没有覆盖全量 78 任务**；以下只记录实际发生的场景与判定。

### 14.1 结果

| 场景 | 判定 | 证据 |
|---|---|---|
| LF-22 搜索条件卡 | **部分** | 确认卡字段基本正确（城市/薪资/全职/4 个排除项/未写入画像），但“先看 3-5 个”没有进入数量字段，卡片显示“上限未指定”；薪资币种也未指定 |
| LF-23 开始扫描 | 通过 | 打字“开始岗位发现”打开 Gate，批准后创建 scan，27/27 来源完成 |
| LF-25 零结果如实说明 | 通过 | 27 个来源 0 命中；回复区分 26 个零结果 + 1 个超时（阿里），没有编造岗位，给出两种下一步 |
| LF-27 只改一个条件重搜 | **部分** | 数量 5、城市、薪资、排除项保留；但“关键词加上数据运营、商业分析”把原关键词**替换**了，没有合并成“业务数据分析师 + 数据运营 + 商业分析”；新扫描返回 5 条低匹配结果（含实习生/用户运营），匹配标记 low，未冒充高匹配 |
| LF-29 A 评估 | 通过 | 报告 #8，4/5，保存到 JD #12；给出差距/补强/放弃条件 |
| LF-31 B 独立评估 | **先失败，N-32 修复后通过** | 前两次（JD 14、粘贴正文）都在“JD 持久化后读回校验失败，已回滚本次写入”处 blocked；修 N-32 后重跑成功，报告 #9，3.3/5，明确“大小周 + 12K 低于 14K → 不投” |
| LF-34 投 A 不投 B | 通过 | 引用底线、机会成本、风险性质，并给带验收物的下一步 |
| LF-35 报告重开/导出 | 通过（导出文件未独立取件核验） | 明确核对 #8=星澜 4/5、#9=麦禾 3.3/5，生成对应 PDF 卡片；本轮未下载文件做 sha256 |
| LF-36/40 A 定向稿与提案 | 通过 | 草稿标注事实边界与时间冲突并主动询问；提交后 skills 提案 Gate → v4 active |
| LF-41 ATS | 通过 | 49/100，分数与缺口（占位符/量化/平台名）分开，不把缺关键词写成已有技能 |
| LF-43 导出与求职信 | **部分** | 导出 `简历_A定向版v4_星澜网络科技_电商数据分析师.pdf`；求职信明确“尚未发送”、只用可证经历。但发现 v4 的 experience 仍是草稿前归属，随后另开 experience 提案修正为 v5 active |
| LF-53 备战 | 通过 | 资料分层（已核实/未知）、6 个考点、3 个 STAR 故事，均只用可证事实 |
| LF-55 模拟面试第 1 题 | **失败（阻断下游）** | 回答第 1 题后 Run `711e6fc3` 重新调用 `start_interview_session` + `generate_interview_questions`，重复第 1 题并停在 `waiting_user`（`unmetCriteria: application write read-back verification passes`）；没有逐题评分/追问，G 组无法继续 |
| F2、H、LX | 未执行 | 被 N-34 阻断 |

### 14.2 本轮新发现

- **N-32（已修）JD 模糊复用后读回失败**：`jd-evaluation-persistence` 复用“正文只差几个字”的 JD 时只回填 `report_id/keywords_json`，读回仍按本次评估正文逐字比对 → 判失败并回滚。修复：复用同一条 JD 时同步 `body`。回归：`persist-eval-jd-verified-write` 新增“复用 JD 正文更新”用例 4/4；浏览器重跑 B 评估成功（报告 #9）。
- **N-33（未修）定向草稿的非 skills 改动没有进入正式提交**：A 定向稿含概述/经历重排/复购归属修正，但“提交保存为正式简历”只生成了 skills 提案；v4 的经历仍是草稿前版本（复购仍挂云帆），需再次单独提案才修正为 v5。定向草稿与正式提交的落库范围不一致。
- **N-34（未修，阻断 G）模拟面试回答被当成重开会话**：面试状态 `phase=intro, answers=[]`；回答第 1 题触发 `start_interview_session`，重复题目并停在 `waiting_user`，没有评分/追问。
- **N-35（未修）评估持久化重复建档**：B 评估失败的回滚过程中，`applications` 新增 #28（星澜/电商数据分析师/evaluated），与既有 #18 重复；N-15 只修了 `track_application`，评估持久化仍会建档。
- **LF-22/LF-27 条件解析**：数量“3-5 个”未进入 `maxResults`；“关键词加上 X”是替换而不是合并。

### 14.3 结论

- C/D/E 的核心数据层大多能走通；B 评估在 N-32 修复后可完成，A 版本走到 v5。
- G 组模拟面试存在回答即重开的阻断性缺陷，F2/H/LX 无法在本轮继续；**全量 78 任务仍未完成**。
- N-33/N-34/N-35 未修；N-32 已修、已加回归并有浏览器证据。

## 15. 根因与方案（2026-12-09，先定性再动手）

本节只写定位过程和设计，不把“打算怎么改”当成已验证。除标注“已落地”的一项外，代码未改。

### 15.1 N-34 模拟面试回答不推进：根因不是“模型重启会话”

**实测证据**（run `711e6fc3`）：

- 事件 58–59：回答输入（requestId `9a473084`）被接受，Run 以新 fencing 重新 claim；
- 事件 71：`interview_state_updated {action:"followup", questionId:"q_intro_0_1_followup_1", checkpointVersion:2}` —— **确定性面试轮其实执行了**，追问也生成了；
- 事件 72–77：`done` → `contract_evaluated` → `outcome=waiting_user`，未满足项是 `application write read-back verification passes`；
- 会话状态里 `currentFollowups` 已有追问全文，但该轮没有产生可渲染的 `text` ui_event，UI 仍停在上一题。

**根因是三层叠加，而不是单一 bug：**

1. **契约与面试轮语义混用**：`interview_coaching` 的 successCriteria 包含 application 写入回读，但“出下一题/追问”本身不写 application；确定性面试轮完成后仍被契约判成 `waiting_user`，且没有“本轮已交付”的终态语义。
2. **确定性轮的结果没有完整投影**：shortcut 产出 `interview_state_updated`，但追问文本没有可靠落成 `run.ui_event(text)`；客户端只能看到旧题。
3. **轮次级幂等键用 Run 的 requestId**：同一 Run 被新输入续跑时，旧的 checkpoint 可能按同一 requestKey 重放上一轮（本次已被新的输入 requestId 覆盖，属于防御性修复）。

**方案（按层修，不补文案）：**

- A. 引入“面试轮完成”显式结果：`interview_state_updated` 的 question/control 动作由引擎直接记为 `turnDelivered`，契约评估不再用 application 写入项否决；application 写入项只在确有该工具调用时参与。
- B. 确定性轮必须同时落一条 `run.ui_event(text)`（与 `interview_state_updated` 同轮），保证刷新/重进后可读；客户端按该文本推进，不再依赖旧题卡。
- C. 轮次级幂等键统一用“本次消费的最新输入 requestId”（**已落地**：`interviewTurnRequestKey` + engine 透传 `latestInputRequestId`，回归 `agent-interview-material-continuation` 2/2）。
- D. 面试状态单一事实源：legacy `questions/pendingAnswer` 与 durable `planSnapshot/questionGraph` 在读侧统一投影（现有 `projectDurableInterviewEngineState` 已覆盖大部分），写侧只保留一个 checkpoint 写者。

### 15.2 N-33 定向草稿提交只落一部分：根因是“提交流程不知道哪个产物待处理”

- 现状：`create_resume_draft` 把 summary/experience/skills 写成 `resume_drafts`；用户说“提交保存为正式简历”后，链路走的是 `create_resume_edit_proposal`（按当前 CV 重新提一个 section 提案），草稿里的其他 section 从未进入提案；v4 只改了 skills，经历归属仍是旧的。
- 根因：**提交意图只由文本/模型选择决定，没有“待处理产物”状态**；draft 与 proposal 是两条写管线。
- 方案：新增服务端 `resolvePendingResumeArtifact(conversation)`：
  - 有 draft → “提交/保存为正式简历”强制走 `commit_resume_draft`（整稿提升），不再生成 section 提案；
  - 只有 proposal → 走 apply/rollback/discard；
  - 两者都有 → 先问用户选哪一个，禁止静默择一。
  - 提交后清理/标记 draft，避免二次提交。

### 15.3 N-35 评估自动重复建档：根因是两套 application 去重规则

- 现状：`jd-evaluation-persistence` 直接 `INSERT ... ON CONFLICT (user_id, company, role)`；#18 是“星澜网络科技有限公司”，评估写入“星澜网络科技”，冲突键不相等 → 新建 #28。
- 根因：**application 的唯一性由原始字符串决定，而 `track_application` 用的是公司前缀+岗位包含+jdId/reportNum 的相似匹配**；评估持久化绕开了后者。
- 方案：抽一个 `resolveApplicationForEvidence`（jdId → report 关联 → 公司规范化+岗位）供评估持久化和 track_application 共用；规范化只用于匹配，不改展示名称；匹配到多条返回 ambiguous，不静默新建。

### 15.4 LF-22 / LF-27：条件解析与合并语义

- LF-22 根因：`maxResults` 解析没有“N–M 个”区间形态；只认“最多 N 个/N 个”。
- LF-27 根因：`resolveJobDiscoveryToolInput` 用 `{...base, ...explicit}` 整体覆盖数组，没有“增加/替换”动词语义；“关键词加上 X”被当成替换。
- 方案：
  - 解析层支持区间，取上限作为 `maxResults`（保留原文作为 evidence）；
  - 合并层先判定意图：`加上/再加/补充/同时` → 并集；`改成/改为/只要/只留` → 替换；未带动词时默认保留旧值并只覆盖明确提到的字段；
  - 所有合并结果回写 `criteriaHash`，旧卡不冒充新条件。

## 16. 按根因修复后的复测（2026-12-09）

本节记录第 15 节方案的落地与真实浏览器复测；只把实际观察到的结果写成通过。

### 16.1 修复

| 问题 | 根因修复 | 回归 |
|---|---|---|
| N-34 面试轮文字被吞/停在旧题 | 引擎新增 `interviewTurnDelivered`：出题/追问/控制轮视为“本轮已交付”，不再被 application 写入标准触发的 safeMessage/`contractRecoveryPending` 清空正文；确定性轮文本落 `run.ui_event(text)`；tool 式开场（`start_interview_session` 返回问题）同义处理。轮次幂等键改用最新输入 requestId | `agent-interview-context-continuation` 3/3、`agent-interview-material-continuation` 2/2 |
| N-33 草稿提交只落一部分 | 新增 `findPendingResumeDraft` + `isResumeDraftSubmitIntent`；有 pending 草稿时“提交/保存为正式简历”冻结 `commit_resume_draft` 整稿提升，不再让模型另开 section 提案 | `resume-save-guard` 20/20 |
| N-35 评估重复建档 | 新增 `companyNameKey`（去掉法律实体后缀）；评估持久化按“规范化公司名 + 岗位”认领已有投递，多条近似时只存报告不新增 | `persist-eval-jd-verified-write` 5/5（含新用例） |
| N-31 续：建议/标准被当主张 | `deniesLeadership` 区分否定句、建议/标准句；但“建议把协助改写成独立负责”仍拒绝 | `jd-factuality-jd-clause` 16/16 |
| LF-22 数量区间 | 支持“先看 3-5 个”，取上限 | `job-discovery-criteria-remediation` 25/25 |
| LF-27 关键词被替换 | “加上/补充”按并集合并；“改成/只要”才替换 | 类型检查 + 浏览器 |

### 16.2 浏览器复测

| 场景 | 结果 | 证据 |
|---|---|---|
| N-34 面试回答推进 | **通过** | 回答后返回“反馈 + 下一题”，再次回答进入追问；run 保持 `waiting_user`（等下一答），`run.ui_event(text)` 已落库（charCount 625），没有重开会话 |
| N-33 草稿整稿提交 | **通过** | 提交后 Gate 工具为 `commit_resume_draft`（不再是 section 提案）；批准后 v6 active、草稿状态 applied；修正归属的新草稿再提交得到 v7，复购条目落在橙海段 |
| N-35 同公司不同后缀评估 | **通过** | 以“星澜网络科技”评估同岗位：报告 #10 落库，`applications` 数量保持 9，没有新增重复投递 |
| LF-22 数量上限 | **通过** | 确认卡“地点 / 上限 = 杭州 / 5” |
| LF-27 增加关键词 | **通过** | 改条件卡关键词为“业务数据分析师、数据运营、商业分析”，城市/薪资/全职/排除项/上限 5 全部保留 |

### 16.3 新观察

- **N-36（未修）**：会话存在 active 面试时，用户切换到简历/其他任务的消息会被确定性面试轮当成“回答”。本轮为继续测试把测试账号的面试状态标记为 abandoned；产品侧需要“跨领域命令优先于面试轮”的意图仲裁。
- **N-37（未修）**：“结束面试/给复盘”没有被确定性控制识别，Run 超过 300s 未收敛，最后被取消；面试状态停在 `active/tech`。
- **N-38（未修）**：写面试反馈的同一轮里，模型额外调用 `track_application` 3 次，把“把刚才两轮面试…反馈写回到投递”解析成新投递 #34（公司名为指令片段）；N-15 的去重只在有真实公司/岗位时才有效。
- **N-39（未修）**：谈薪消息“目标 20K×14、底线 19K×13”被 admission 判成 `profile_update`，整轮返回“事实还没有写入画像”，没有进入 offer 谈判。
- **N-40（未修）**：最终决定消息（接受 #7、放弃 #8、只改 #18 备注）Run 失败，未落备注/事件。
- 账号数据：v7 active；报告 #10 新增；投递出现测试垃圾记录 #34（已置 discarded），其余计数以 DB 为准。
- 面试轮次的契约修复（`interview_coaching` 不再把 application 写入当唯一成功标准）已单独加入，回归 `agent-run-admission`/`agent-policy`/`f-group`/`agent-write-command` 68/68。

## 17. N-36–N-40 根因修复（2026-12-10）

### 17.1 复现与根因（先看证据再改）

- **N-39 / N-40 是同一类路由错误**。`steps/LX-NEGO.json` 与 `steps/LX-DECIDE.json` 的最后一轮 assistant 文本都是“这次事实还没有写入画像……”，说明 Run 被建成了 `profile_update` 并以该契约的 safeMessage 结束：
  - N-39 的“目标 20K×14、底线 19K×13”命中 `hasProfileWriteIntent` 的“底线+数字”规则，`detectExplicitWriteCommand` 返回 `save_profile`，admission 用它覆盖了谈薪任务；
  - N-40 的决定句没有 `offer/录用` 字样（写的是“接受星澜 #7、放弃麦禾 #8”），旧的 `offerDecisionRecord` 不认；备注句又是动词在前、编号在后（“记到投递 #18 的备注里”），旧的备注规则只认“给 #18…加备注”。命令识别为空后，LLM envelope 把它判成 `profile_update`。修好路由后还有第二层根因：句尾“不要新建投递记录”里的“记录”被当成 application 写禁令（`forbiddenWriteDomains=["application"]`），契约 allowedTools 因此被过滤掉 `update_application_status`；复测 Run `08bf699f` 的事件里只有读工具，模型无法写回。
- **N-36**：waiting 的面试 Run 沿用 `interview_coaching` 契约；`agentLoopServer` 只按“契约是面试”进入确定性面试轮，没有看这一句是不是跨领域命令，于是命令被当成回答写进面试状态。
- **N-37**：`classifyInterviewControl` 全部是整句精确匹配（去标点后 `^…$`），“先结束这场面试，给我复盘和练习计划”不匹配控制词，被当成回答走追问→评分→出题完整链路，超过 300s 被取消。
- **N-38**：`trackApplication` 只校验公司/岗位非空；模型把“把刚才两轮面试的反馈写回投递”当公司名也能落库。

### 17.2 修复

| 问题 | 修复 | 回归 |
|---|---|---|
| N-36 active 面试吞掉跨领域命令 | 新增 `command-priority.ts`：只对明确指令（提交/保存简历、登记/状态/备注、最终决定、找岗位、谈薪准备）返回优先任务。引擎在 envelope 之前固定契约（命令优先、跳过面试上下文改回），`agentLoopServer` 的面试 shortcut 再做一层仲裁；叙述型面试回答（“我会把反馈记录到 #18 备注里”）不抢轮 | `lifecycle-interview-command-preemption` 2/2；`lifecycle-command-priority` 15/15 |
| N-37 结束/复盘不收敛 | `classifyInterviewControl` 增加“结束/收尾/终止 + 这场/本场面试 + 后续复盘要求”与“复盘/总结和练习计划”两类形态，仍拒绝叙述句（“上一场面试结束时…”） | `lifecycle-command-priority` |
| N-38 反馈轮误建垃圾投递 | `isPlausibleApplicationIdentity`：公司/岗位不得是句子片段（标点、指令词、中文名含空格、超长），不合法返回 `need_user_input` 且不落库；工具描述明确“指令片段不要调用” | `application-pipeline-workflow` 19/19（含 N-38 DB 用例） |
| N-39 谈薪被路由成 profile_update | `write-command` 增加 `isSalaryNegotiationStatement`（谈薪/谈判/HR + 目标/底线/数字，且没有明确“保存到画像”）；admission 在 offer 语境下把纯薪资参数保留在 `offer_evaluation`；谈薪准备命令直接判 `offer_evaluation` | `lifecycle-command-priority` |
| N-40 最终决定 Run 失败 | 备注命令支持“记到/写到/记在… #N 的备注”（动词在前）；决定识别支持 `#N` + 接受/放弃 + 决定/记录/备注，路由到 `general_chat` 且写范围 `application`，不再落到 `profile_update`；决定句带明确“投递 #N 的备注”时冻结 `update_application_status` 的“只追加备注”写命令（`appendNote`，可省略 status）；`intent-constraints` 不再把“不要新建投递记录”当成 application 写禁令 | `lifecycle-command-priority`、`application-pipeline-workflow`（N-40 append-only 用例） |

### 17.3 验证

- `npx tsc --noEmit` 通过。
- 新增/相关套件：`lifecycle-command-priority` 15、`lifecycle-interview-command-preemption` 2、`application-pipeline-workflow` 20（Postgres 45441；全量跑时 fixture 建库超过默认 10s hook 超时，N-38/N-40 用例用 `--hookTimeout=60000` 单跑通过）、`agent-write-command` 25、`agent-run-admission` 17、`agent-policy` 17、`intent-envelope` 13、`durable-orchestrator-engine` 46、`persist-eval-jd-verified-write` 5、`fix12-job-discovery` 12、`job-discovery-criteria-remediation` 25、`resume-save-guard` 20、`jd-factuality-jd-clause` 16、`fix09-jd-factuality` 21。
- 发现 5 个与本轮改动无关的既有红测（未改，不伪装成通过）：`agent-task-routing`（`career_positioning_guidance` 的 contractPolicy 期望 `guidance`，现实现为 `verified_write`）、`agent-quality-runtime-foundation`（`mine_profile` 未进 action risk audit）、`agent-runtime-regressions`（`validateResumeSectionContent` 占位符判定）、`agent-gate-resume`/`agent-production-chain-regressions`（frozen Gate 调用新增 `approvalId`/`approvalScopeHash`）、`agent-waiting-user-input`（客户端源码切片断言）。

### 17.4 浏览器复测（2026-12-10，账号 lifecycle1208 / 会话 349）

| 场景 | 结果 | 证据 |
|---|---|---|
| N-36 active 面试里的跨领域命令 | **通过** | 先启动新面试并回答一题，Run 停在 `waiting_user`（契约 `interview_coaching`）；随后发送“把 2022 会员复购移到橙海/提交简历”，同一 Run 被改路由为 `resume_query`/agent `resume`，15s 内返回简历归属核对与待补项，明确提示“模拟面试第 1 题还在等你回答”。面试状态保持 `active/intro`、checkpoint 12、answers 0，没有把命令写成回答 |
| N-37 结束面试 + 复盘 | **通过** | “先结束这场面试，给我复盘和练习计划” 6.7s 收敛（此前 >300s 被取消）；`interview_state` 变为 `completed/done`（checkpoint 11），回复给出 1 道回答的平均分 3.0/4 与重点改进，不再走评分/出题长链路 |
| N-39 谈薪路由 | **通过** | 会话仍在面试中时先要求确认切换（“暂停模拟面试并切换到 Offer 评估？”），确认后 Run 为 `offer_evaluation`/agent `offer`；结束面试后再发谈薪请求，30s 返回基于已保存 Offer 的筹码、未发送草稿和 5 种回应预案。全程没有再出现“事实还没有写入画像” |
| N-40 最终决定 | **通过（有残留）** | 新会话 352 发送同一句决定：Run `general_chat`/`commandTool=update_application_status`，22.5s `succeeded`；`applications` 保持 17 条（未新建），`#18` 备注追加“本人最终决定：我决定接受星澜 #7（19K×13），放弃麦禾 #8”（事件 61）。残留：模型在写成功后仍重复调用 4 次同一工具（幂等，备注未重复），最终答复退化为“已执行 5 次工具调用…请先核对”的汇总，不是干净的一句话确认 |
| 浏览器环境 | 已重建 `node_modules/next/dist` 产物与 `build/agent-worker.mjs`，Web :3411 + Worker + Chromium CDP :9336 + Postgres 55440/45441 | 日志：`build-n40d.log`、`web-n40e.log`、`worker-n40e.log`；步骤：`.private/lifecycle-2026-12-08/steps/LX36B-*.json`、`LX37-FINISH.json`、`LX39-CLEAN.json`、`LX40-FINAL.json` |

### 17.5 残留与说明

- N-40 的写回已幂等落库，但模型在成功回执之后仍重复调用同一工具 4 次，导致最终答复被工具次数汇总覆盖。数据没有重复（appendNote 幂等），下一步可在 `update_application_status` 成功回执后强制结束本轮工具循环。
- N-36/N-37/N-39 的浏览器证据来自 N-40 约束修复前的构建；这三个场景的代码路径（面试控制词、命令仲裁、谈薪路由）在最终构建里未再改动，但最终构建只复跑了 N-40。
- 会话 349 的面试已结束；会话 350/351 留有 N-40 首轮复测的 `waiting_user` Run，未清理（不影响新会话）。`applications` 仍为 17 条，#34 等测试垃圾保持 `discarded`。
