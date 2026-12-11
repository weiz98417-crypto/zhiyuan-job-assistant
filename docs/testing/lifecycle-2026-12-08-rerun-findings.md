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

- N-40 的写回已幂等落库；模型在成功回执后仍重复调用同一工具 4 次的问题已修：`agentLoopServer` 对 `forced-write-command-*` 的成功回执直接交付工具回执并结束本轮（`isCompletedRequiredWriteCommand`），回归见 `lifecycle-command-priority`。浏览器复测（会话 353，`N40-RESIDUAL2`）：8.8s、1 次工具调用、答复为“已更新投递状态：星澜网络科技有限公司 - 电商数据分析师 => offer，记录 ID 18，事件 ID -”，不再出现工具次数汇总。
- N-36/N-37/N-39 的浏览器证据来自 N-40 约束修复前的构建；这三个场景的代码路径（面试控制词、命令仲裁、谈薪路由）在最终构建里未再改动，但最终构建只复跑了 N-40。
- 会话 349 的面试已结束；会话 350/351 留有 N-40 首轮复测的 `waiting_user` Run，未清理（不影响新会话）。`applications` 仍为 17 条，#34 等测试垃圾保持 `discarded`。

## 18. G 组模拟面试复跑（2026-12-10，会话 354）

环境：最终构建（含 N-40 工具循环停止修复），账号 `lifecycle1208`，新会话 354；用 driver 真实输入，答案均为简历可证内容，不编造量化数字。

### 18.1 结果

- 面试启动 17.3s，返回第 1 题（技术/项目深挖，绑定 JD #24 与当前简历）。
- 共记录 10 条回答，`interview_state` 最终 `completed/done`（checkpoint 13），摘要平均分 **3.2/4**。
- 逐题评分 8/10/8/8/8/8/8/10/8（第 3 题 `score=None`），没有出现整场卡死或重复开场。
- 事实边界：两次追问要求补具体百分比，回答明确“没有可靠记录、不编数字”，面试官接受并继续；没有把未量化结果写成事实。

### 18.2 本轮新发现（G-01–G-05）

| 编号 | 现象 | 证据 | 初步判断 |
|---|---|---|---|
| G-01 | 第 1 题的追问被当成“新的主问题”记成独立回答 | `answers[0]=q_intro_0_1` 是第 1 题；`answers[1]=q_tech_0_2`（followups=0）其实是第 1 题的追问“周报 5 小时→2 小时…”。本应 10 道主问题，实际只问了 9 道主问题 + 1 道追问就成了 10 条 | 追问归属/计数缺陷；与“追问另计、10 主问题为计数单位”的 runbook 不一致 |
| G-02 | 第 3 题评分失败但仍继续 | 助手回复“这一题的评分没跑出来，但不影响继续”；`answers[3].score=None`，摘要按其余 9 题算 3.2/4 | 评分不可用时没有按既定语义停在当前题（对比 `scoreSessionAnswer` 的 paused 分支），而是静默跳过 |
| G-03 | 主题重复：口径对齐连问 3 次 | 第 1、4、6 题都是“先对齐口径/口径分歧”，只是换了场景；同场题间没有去重 | 题库 `recentQuestions` 只按题干去重，语义主题没有覆盖 |
| G-04 | 单题反馈退化/截断 | 第 1 题只回“回答已记录，请继续保持结构化表达”，没有引用答案；第 8 题反馈在“→ 点出‘先发后补’的”处截断 | 评分/反馈投影质量问题：富 rubric 只留在 `answers[].rubric`，`feedback` 字段过短；长文本被截断 |
| G-05 | 终场复盘不是结构化四象限，而是拼接最近 3 条反馈 | 摘要把第 7、8、9 题的反馈原文用“；”拼在一起，非常长，且没有按“答得好/答差 × 准备/没准备”组织 | 复盘投影与 `buildInterviewSummary` 语义偏弱；可读性差 |

补充观察：
- 第 1 题实际是技术题，但 `questionId` 是 `q_intro_0_1`，阶段标签与题型不一致（intro 名下放 tech 题），影响按阶段统计。
- 追问链上限正常（第 5 题追问 2 次后收束），控制词未误触发；结束/复盘未用到（本场跑到自然结束）。

### 18.3 结论

G 组现在可以完整跑完并给出评分，不再是阻断项；但 G-01/G-02 是两个会影响 runbook 判定和成绩可信度的缺陷，G-03/G-04/G-05 是体验/复盘质量问题。下一步优先修 G-01（追问归属与主问题计数），再修 G-02（评分失败必须停当前题），然后处理题目去重与复盘投影。

## 19. F2/G2 + H 续跑（2026-12-10，会话 354）

### 19.1 结果

| 场景 | 结果 | 证据 |
|---|---|---|
| F2 记录真实一面结果与复试安排 | **通过（需纠正）** | 首轮写到重复记录 `#28`（星澜、evaluated）；用户指出后改为 `#28 discarded/重复`、反馈和复试轮次写到 `#18`，状态保持 offer，未新建投递；提醒 #5 取消、`#6` 建到 #18 |
| F2 进展查询 | **通过** | 返回 #18 状态、两轮面试、提醒 #4/#6、会议链接待补，并主动指出“已接受 offer 又在等复试”和轮次日期倒挂两处冲突；陈旧申请结论为无 |
| F2 HR 消息草稿 | **通过** | 草稿明确“未发送”，给出简短版和追加问面试官两个可选调整；同时取消过期提醒 #4 并回读确认 |
| H 双 Offer 比较 | **通过（有措辞瑕疵）** | 星澜 #7 vs 麦禾 #8：确定年现金差 58,500、工作制双休 vs 大小周、底线命中；对“大小周是否触发底线”给出“算”，并追问制度性/临时性 |

### 19.2 新问题（F2-/H-）

| 编号 | 现象 | 证据 | 判断 |
|---|---|---|---|
| F2-01 | 面试轮次先写到重复投递 #28，而不是主记录 #18 | 助手先回“投递 #28…状态 evaluated → interview”，随后自曝“库里星澜有三条记录”，要求用户选；用户纠正后才迁到 #18 | 重复 application 的解析在“记录面试”路径没有复用 N-35 的规范化公司+岗位认领；写入前应先消歧或拒绝 |
| F2-02 | 写复试轮次时覆盖了 #18 原第 2 轮的备注 | 助手主动提示“原来第 2 轮的旧备注被这次写入覆盖了…要不要补回” | 面试轮次写入应追加/合并，不应覆盖既有轮次反馈；数据可恢复但默认行为有损 |
| F2-03 | 轮次日期倒挂未被写入前拦截 | #18 第 1 轮日期 12-15，第 2 轮 12-12；写入成功后才提示 | 写入前应校验轮次时间顺序，至少要求确认；当前是“先写后问” |
| F2-04 | `#18` 已接受 offer 与“一面通过、等复试”状态冲突 | 助手两次主动提问“到底在重走流程还是已接 offer”，没有擅自改状态 | 行为正确（不自动改），但冲突应在记录面试前提示，避免先落一轮再问 |
| F2-05 | 重复投递的提醒漂移 | `#28` 上的 12-13 演练提醒需取消，再在 #18 新建 #6 | 与 F2-01 同源；合并/归档时应迁移未完成提醒 |
| H-01 | 比较结论措辞错误 | “工作制/底线冲突…两项单独看都是加分” | 应为“减分”；结论正确但文字自相矛盾，影响可信度 |

### 19.3 结论

F2/G2 的核心能力（轮次事件、提醒、进展查询、HR 草稿、状态边界）可用，且系统会主动暴露冲突；但**重复投递消歧**和**轮次写入不覆盖旧反馈**是两个需要修的数据完整性问题，优先于 H-01 的措辞。

## 20. G/F2/H 根因分析（第一性原理，先定性再动手）

这一节只做根因，不改代码。方法：把每个问题拆成“事实层（state）— 判定层（judge）— 投影层（presentation）”，看哪一层把不同性质的东西压成了同一种表示。

### 20.1 G-01 追问被记成主问题 / 主问题只有 9 道

**证据**：`answers[0]=q_intro_0_1`（内容却是技术题），`answers[1]=q_tech_0_2`（内容是第 1 题的追问“周报 5 小时→2 小时”，followups=0）；最终 10 条回答里只有 9 道真正的主问题。

**机制链**：
1. `PHASE_QUESTION_COUNTS` 把一场面试定义成 1 intro + 4 tech + 3 behavioral + 2 reverse = 10 个“槽位”；
2. `categoriesForPhase("intro")` 没有 intro 分支，落到默认 `["technical"]`，`questionTypeForPhase("intro")` 也返回 `"tech"` —— 所以第 1 槽本来就是技术题，只是编号叫 `intro`；
3. 第 1 题回答后，`decideFollowUp`（缺口判定 LLM）返回“不需要追问”，引擎于是评分、`advance()` 到下一槽，并调用 `generateSessionQuestion`（下一道主问题生成 LLM）；
4. `generateSessionQuestion` 的上下文包含上一题、上一答和简历，提示词没有“必须换一个主题/新主问题”的约束，模型自然写出了上一题的追问；
5. 引擎用下一槽的 `createQuestionId` 给它编号并记录成一条**主问题回答**。

**根因陈述**：系统没有“问题类型（主问题/追问）+ 归属父问题”的单一事实源。主问题与追问由两次独立 LLM 判定，生成结果不带 `kind/parentQuestionId`；计数按“槽位”而不是按“主问题”语义。槽位的 phase 标签又由调用方按计划推断（`normalizeComposedQuestion(item, phaseHint)`），不是由题目内容决定，所以“intro 槽放 tech 题”不会被发现。

**判定**：与 N-34 同构——**结果语义没有成为状态机的一等字段**，只存在于提示词和调用顺序里。

### 20.2 G-02 评分失败仍推进

**证据**：第 3 题 `score=None`，助手说“这一题的评分没跑出来，但不影响继续”；`interview_state` 仍是 active 并继续下一题。

**机制链**：
1. `scoreAnswerWithRubric` 把三种不同失败都返回 `{unscored:true, reason}`：两次 JSON 解析失败、veto 后仍缺证据、控制词；
2. `scoreInterviewAnswerForAgent` 把 `unscored` 映射成 `scoringStatus:"unscored"`，`scoreSessionAnswer` 再透传；
3. 调用方只在 `scoringStatus === "unavailable"` 时暂停当前题；而 `unavailable` 只在 `scoreSessionAnswer` 的 catch 分支产生（网络/异常），**正常的 rubric 解析失败永远走不到这个分支**；
4. 于是“评分器坏了”和“这题确实没有可引用证据”被压成同一个状态，按 D10 的“未评分仍是有效回答”继续推进。

**根因陈述**：失败分类在 rubric 边界被压平。`unscored` 同时表示“合法但无证据”和“评分链路失败”，调用方无法区分；`unavailable` 是一个几乎不可达的分支。用户文案已经说“评分没跑出来”，状态却按“有效回答”记账——事实层与投影层自相矛盾。

### 20.3 G-03 同一主题连问三次

**证据**：第 1、4、6 题都在问“口径对齐/口径分歧”，只是换了场景和措辞。

**机制链**：
1. `recentQuestions` 是**题干字符串数组**；`composeInterview` 的题库过滤用 `excludeQuestions` 精确排除，LLM 提示词只列最近 6 条“勿重复”；
2. 题库没有 `topic/capability` 字段，计划槽位也没有主题分配；
3. 换一种问法的“口径对齐”题不命中精确排除，仍然合格。

**根因陈述**：去重键是“题干文本”，不是“考察能力/主题”；计划只约束阶段数量，不约束主题覆盖。与 N-15 的“用原始字符串当身份”是同一类错误。

### 20.4 G-04 单题反馈退化/截断

**证据**：第 1 题反馈只有“回答已记录，请继续保持结构化表达”；第 8 题反馈在“→ 点出‘先发后补’的”处截断。

**机制链**：
1. `feedback = review.stateVerdict + review.mainGaps + review.betterStructure`；`review` 是 rubric LLM 的可选自由文本；
2. 三个字段都为空时回落到 `suggestions`，`suggestions` 也为空时用固定句“回答已记录…”；
3. rubric 的必填结构（bands/evidence/states）已经拿到了，但没有被用来生成反馈；
4. 对 LLM 输出只校验 JSON 可解析，不校验字段完整性/句子是否结束；`betterStructure` 被模型截断但仍构成合法 JSON 时，直接落库。

**根因陈述**：反馈的事实源选错了——用可选的自由文本 `review`，而不是必填的结构化 `bands/evidence`；对“内容完整”没有契约，只有“JSON 合法”的结构校验。

### 20.5 G-05 终场复盘是拼接而非复盘

**证据**：摘要把第 7/8/9 题的反馈原文用“；”拼在一起，非常长；没有四象限，也没有全量回答。

**机制链**：`buildInterviewSummary` = 回答数 + 可用评分均值 + `answers.slice(-3).map(feedback).join("；")`。它只取最后 3 条，且把已经 join 过的单题反馈再 join 一次。

**根因陈述**：摘要没有独立的投影模型。复盘的事实源应该是 `answers[].rubric`（全量、结构化），现在却把“单题反馈字符串”当成复盘原料；与 N-34 的“确定性轮结果没有投影”同构。

### 20.6 F2-01 面试记录写到重复投递

**证据**：首轮写到 `#28`（星澜、evaluated），而不是主记录 `#18`；助手随后自己发现“库里星澜有三条记录”并要求用户选。

**机制链**：
1. `save_application_interview.resolveApplicationId` 在没有显式 id 时调用 `getApplicationContext({company, role})`；
2. `findExistingApplication` 先做**原始字符串精确匹配**：“星澜网络科技”与 #28 完全相等，#18 是“星澜网络科技有限公司”不相等，#22 岗位不同，于是 exact 唯一命中 #28；
3. N-35 的 `companyNameKey`（去法律实体后缀）只用于评估持久化，不在面试记录路径。

**根因陈述**：application 身份解析按用例各写一套。面试路径用原始字符串精确匹配，绕开了规范化身份；而账号里历史重复记录仍然存在，重复记录不只是展示噪声，会改变写入目标。

### 20.7 F2-02 第 2 轮备注被覆盖

**证据**：写复试轮次后，助手主动提示“原来第 2 轮的旧备注被这次写入覆盖了”。

**机制链**：`save_interview` 的 upsert 键是 `(application_id, round)`；同一轮已存在时执行 `UPDATE ... SET notes=$8`，`notes` 是单值列；`interview_saved` 事件只保存新备注。重复写同一轮被当成“编辑记录”，不是“追加一条反馈”。

**根因陈述**：轮次反馈被建模成可变单值，而不是事件/追加历史；没有“同一轮多次反馈”的数据模型，也没有 append-only 约束。

### 20.8 F2-03 轮次日期倒挂

**证据**：#18 第 1 轮 12-15、第 2 轮 12-12，写入成功后才提示。

**机制链**：服务端只校验 `totalRounds >= round` 和单行时间格式；不与既有轮次的 `scheduled_at` 比较；轮次号由模型/用户给定，数据库唯一键只有 `(application_id, round)`。

**根因陈述**：缺少跨轮次不变量（同一申请的时间单调、轮次与时间一致）。单行校验看不到全局冲突。

### 20.9 F2-04 offer 状态下新增复试

**证据**：#18 状态是 offer（已接受 19K×13），但仍写入了第 2 轮复试；助手两次主动询问“在重走流程还是已接 offer”。

**机制链**：`save_interview` 只在状态是 evaluated/applied/responded 时推进到 interview；状态是 offer 时保持 offer 并照常写入轮次。状态线与轮次线没有联合判定。

**根因陈述**：状态机与轮次事实是两条独立的写路径，没有“offer 后是否还允许新增轮次”的联合约束；系统只能在写完后用自然语言提示冲突。

### 20.10 F2-05 提醒随重复投递漂移

**证据**：#28 上的 12-13 演练提醒需要先取消，再在 #18 新建 #6。

**机制链**：`application_reminders` 以 `application_id` 归属；归档/标记重复只改 `applications.status`，不迁移或取消该申请下的 pending 提醒。

**根因陈述**：合并/归档不是一等操作；没有“canonical application + merge”把 interviews/reminders/events 一起重挂。

### 20.11 H-01 比较结论措辞自相矛盾

**证据**：“工作制/底线冲突…两项单独看都是加分”。

**机制链**：比较的数值由工具算出，但“哪个维度更好/更差”的方向由模型用自然语言写；没有结构化的 polarity 字段，也没有生成后的方向一致性检查。

**根因陈述**：比较结论没有结构化方向，把“加分/减分”交给自由文本；数值正确不代表语义方向正确。

### 20.12 共同根因（跨问题）

1. **多判定者没有单一事实源**：主问题 vs 追问、评分成功 vs 失败、状态 vs 轮次，都是两条独立路径各自判断，结果没有一等字段。
2. **用字符串/自由文本当键或事实源**：题干预去重、公司名精确匹配、备注单值、反馈文本、比较措辞。
3. **失败被压平**：`unscored` 吞掉解析失败/缺证据；JSON 合法被当成内容完整。
4. **缺跨实体不变量**：轮次时间、状态×轮次、提醒×合并、申请身份规范化。
5. **投影层直接拼接内部字段**：单题反馈、终场摘要没有面向用户的稳定模型。

### 20.13 修复优先级（先修“事实层”，再修“投影层”）

- **P0（会改变判定/数据正确性）**：G-01 主问题/追问单一事实源；G-02 评分失败分类与暂停；F2-01 面试记录复用规范化身份解析；F2-02 轮次反馈 append-only。
- **P1（会影响复跑一致性与复盘）**：G-03 主题级去重；G-05 从 rubric 聚合的四象限复盘；F2-03 轮次时间不变量。
- **P2（体验/文案）**：G-04 反馈从 bands/evidence 生成并做完整性校验；F2-04 状态×轮次联合提示；F2-05 合并时迁移提醒；H-01 比较方向结构化。

## 21. P0 修复（2026-12-10）

按第 20 节的根因，先修事实层四个 P0：G-01、G-02、F2-01、F2-02，并补上 active 面试里“记录真实面试反馈”被当成回答的同源缺口。

### 21.1 修复

| 问题 | 修复 | 回归 |
|---|---|---|
| G-01 追问被记成主问题 | 新增 `interview/question-guard.ts`：`isFollowUpLikeQuestion` / `isDuplicateQuestion`；intro 槽位改为固定自我介绍题（`questionTypeForPhase`/`categoriesForPhase` 也归为 behavioral，不再落 technical）；主问题生成不再带上一答上下文，并显式要求“新主问题、不追问”；生成结果若像追问或重复，重试一次后用阶段兜底题；`InterviewQuestion.kind="main"` 成为状态一等字段 | `interview-question-guard` 4/4；`agent-interview-context-continuation` 3/3 |
| G-02 评分失败仍推进 | `UnscoredAnswer.failureKind` 区分 `missing_evidence` / `invalid_output` / `control`；`rubricFailureStatus` 只把非法输出判为 `unavailable`，由 `scoreSessionAnswer` 停在当前题；缺证据仍是合法未评分 | `interview-rubric-calibration` 17（1 skipped） |
| F2-01 面试写到重复投递 | 新增 `resolveCanonicalApplication`：`companyNameKey` + 岗位包含，排除 discarded，按状态优先级取唯一主记录，同级多候选返回 ambiguous；`save_application_interview` 无 id 时改用它，并支持 reportNum/jdId | `application-pipeline-workflow` 21/21；`server-agent-application-tools` 7/7 |
| F2-02 同轮备注被覆盖 | `save_interview` 同轮再次写入改为追加备注（规范化去重、相同反馈不重复），空备注不抹旧备注；模型常省略的 contact/location/totalRounds 在追加时保留原值；只有显式 `interviewId` 编辑才覆盖 | `fix19-application-entities` 17/17 |
| F2 同源：active 面试吞真实反馈 | `shouldBypassInterviewShortcut`：真实面试反馈/轮次写入不切换契约，但跳过确定性回答轮，交给面试任务自己的写工具；`shouldPreemptInterviewTurn` 对这类命令返回 null，避免误切 general_chat | `lifecycle-command-priority` 17/17 |

### 21.2 浏览器验证（2026-12-10）

| 场景 | 结果 | 证据 |
|---|---|---|
| G-01 首题与追问归属 | **通过** | 会话 355 首题是固定自我介绍（行为面试/开场自我介绍）；回答后两次追问都挂在该主问题下（`currentQuestion=q_intro_0_1`，phase intro）；追问达到上限后评分并进入 tech，生成 `q_tech_0_4`，`kind=main`、`answers=1`、`currentFollowups=0` |
| G-02 评分失败分类 | **单测通过，未浏览器强制** | `invalid_output → unavailable`、`missing_evidence → unscored` 均有回归；浏览器无法稳定制造评分器解析失败，未写成端到端通过 |
| F2-01 写入目标 | **通过** | 会话 356 用短公司名“星澜网络科技”记录第 2 轮反馈，工具先读到 #28 discarded，随后写入 **#18**（星澜网络科技有限公司，offer），没有写到重复记录 |
| F2-02 备注追加 | **通过** | #18 第 2 轮备注保留原有“上一轮反馈/两轮合并反馈”，并追加“【补充反馈 2026-12-10】二面主要问 Power BI 建模…”；未覆盖旧反馈 |
| F2 同源缺口 | **通过** | 会话 355 仍在 active 面试（tech、answers=1）时发送“记录星澜一面的补充反馈到投递 #18”，面试状态保持 `cp4/tech/answers=1`，没有把反馈当成回答，写入 #18 |

### 21.3 残留

- F2 的写入轮仍出现同一工具调用两次（91 字与 257 字两次 save_interview），最终答复退化为“已执行 5 次工具调用”的汇总；数据最终正确（旧反馈保留、无重复），但这是与 N-40 同类的“模型重复调用”问题，后续可对 `save_application_interview` 加成功回执后的循环终止或更强的单次写入约束。
- 首轮 F2 复测发生在 contact/location 保留修复之前，#18 第 1 轮的联系人/地点被空值覆盖；代码已修，测试账号的这条历史值未回填。
- 本轮只重建了 worker 做浏览器验证；Web 端的 `next build` 产物尚未包含最新 `application-entity-service`（Tracker PATCH 直连路径），提交前需完整构建一次。

## 22. P1 修复（2026-12-10）

### 22.1 修复

| 问题 | 修复 | 回归 |
|---|---|---|
| G-03 同一主题连问 | 新增 `interview/question-theme.ts`：每道主问题归一个主主题（口径/复盘/SQL/BI/报表/跨团队/交付压力/动机/自我介绍/其他），同场同主题最多 2 题；生成时把已覆盖主题写进上下文，超限/重复/追问式题目重试一次，仍不合格用“未被超限主题”的兜底题 | `interview-question-theme` 3/3 |
| G-05 复盘是拼接 | `buildInterviewSummary` 改为从 `answers[].rubric` 全量聚合：四象限（准备充分/没准备 × 答得好/答得弱）、维度均分与优先补强项、最低分答案的主要缺口（按自然分句截断）、练习计划、未评分数量；无评分时保留诚实兜底 | `interview-summary` 2/2 |
| F2-03 轮次日期倒挂 | `save_interview` 写入前校验同申请轮次时间单调；冲突返回 409 + `need_user_input`，用户确认后带 `allowOutOfOrder=true` 重试；不再“先写后问” | `fix19-application-entities` 18/18 |

### 22.2 验证

- `tsc --noEmit` 通过；`npm run build:production` 通过。
- 单测：`interview-question-theme` 3、`interview-summary` 2、`interview-question-guard` 4、`lifecycle-command-priority` 17。
- DB：`fix19-application-entities` 18（含 F2-03 用例）、`application-pipeline-workflow` 21。
- 浏览器（会话 357，3 道已评分回答）：
  - 首题自我介绍；回答后正常评分并出下一主问题（口径 → 双11复盘），没有再次出现同一主题连问；
  - 终场复盘输出“共记录 3 道回答；可评分 3 道，平均 2.7/4；四象限：准备充分且答得好 2；准备充分但答得弱 1；…；维度均分：结构 2.7、具体性 2.7、亮点 3.0、时间控制 2.7；优先补 结构、具体性；主要缺口：…；练习计划：…”，不再是最近 3 条反馈的拼接。
- 浏览器（会话 358，1 道未评分回答）：终场复盘走“评分服务暂不可用/缺少可引用证据”的诚实兜底，没有编造分数。

### 22.3 新观察（未修）

| 编号 | 现象 | 证据 | 判断 |
|---|---|---|---|
| G-06 | 面试评分后的“反馈 + 下一题”在 live UI 里可能不出现，刷新后才显示 | 会话 357：回答自我介绍后，Run 事件 66 已有完整 text、session 已推进到 `q_tech_0_2`，但 DOM 只到上一题；`driver state` 仍缺，`refresh` 后完整出现 | 运行事件投影/客户端刷新竞态；数据层已正确落库，属展示层问题 |
| G-04 续 | 单题反馈仍可能截断/空泛 | 第 8 题反馈截断（见 18.2）；本轮未改单题反馈投影 | P2 |

### 22.4 剩余

- P2：G-04 单题反馈从 bands/evidence 生成并做完整性校验；F2-04 状态×轮次写入前联合提示；F2-05 合并时迁移提醒；H-01 比较方向结构化；F2 写回重复调用同一工具、答复退化为工具次数汇总。
- G-06 live 投影竞态需要单独定位客户端刷新/事件回放。

## 23. P2 修复（2026-12-10）

### 23.1 修复

| 问题 | 修复 | 验证 |
|---|---|---|
| G-06 live 投影竞态 | 客户端 observer 不再用 `Math.max(已处理游标, waiting_user notice.eventCursor)` 作为起点；优先从已处理游标续读，让本轮 `text` 事件先落 UI，只有首次加载且无游标时才用 notice 游标 | 浏览器会话 359：回答自我介绍后，“反馈/下一题”实时出现；刷新后仍只有一条，没有重复气泡 |
| G-04 单题反馈空泛/截断 | 新增 `interview/feedback.ts`：有 review 用 review（裁剪掉被截断的尾句、在自然句边界收尾）；review 为空时用必填的 `bands/evidence/suggestions` 生成确定性反馈，不再退回“回答已记录，请继续保持结构化表达” | `interview-feedback` 3/3 |
| F2-04 offer 状态下新增轮次 | `save_interview` 在 offer 阶段新增轮次前返回 409 + `need_user_input`；用户确认后带 `allowAfterOffer=true` 重试 | `fix19-application-entities` 20/20；`application-pipeline-workflow` 21/21 |

### 23.2 验证

- `tsc --noEmit` 通过；`npm run build:production` 通过（`build-p2.log`）。
- 单测/DB：`interview-feedback` 3、`interview-summary` 2、`interview-question-theme` 3、`lifecycle-command-priority` 17、`fix19-application-entities` 20、`application-pipeline-workflow` 21。
- 浏览器：G-06 已验证实时投影与刷新不重复；G-04 的确定性反馈由单测覆盖，待下一次完整 G 复跑作文本证据；F2-04 由 DB 用例覆盖。

### 23.3 仍未修

- **F2-05 合并迁移提醒**：系统没有 application merge 一等操作；把重复记录标 discarded 时，pending 提醒不会迁移到主记录。需要先定 merge 语义（迁移 interviews/reminders/events、保留原备注）。
- **H-01 比较方向措辞**：比较数值由工具给出，但“加分/减分”由模型自由文本写；需要一个结构化 polarity 或生成后方向校验。
- **F2 写回重复工具调用**：模型在同一轮两次调用 `save_application_interview`，最终答复退化为工具次数汇总；数据正确，但需要单次写入/成功回执终止策略。
- 5 个既有红测（见 17.3）仍未处理。

## 24. 完整 G 复跑（2026-12-11，会话 361）

### 24.1 新发现 G-07：首题与 durable 状态不一致

| 项 | 内容 |
|---|---|
| 现象 | 会话 360 开场后，UI 题目卡显示“行为面试 / 双 11 复盘”，但 `sessions.interview_state_json` 的 `currentQuestion` 是自我介绍兜底题。若用户回答卡片上的题，评分会落到另一道题上。 |
| 证据 | 会话 360 run 事件：`start_interview_session`（seq 31）之后同一轮又调用 `generate_interview_questions`（seq 37）；后者独立生成了一道新题并成为 UI 卡片，durable 状态未被更新。`driver state` 与 DB 状态不一致。 |
| 根因 | 教练 overlay 仍指示 `generate_interview_questions`，而 lifecycle 流程用 `start_interview_session`；模型同时调用两个工具，出题工具没有检查 durable 会话，形成两套题目源。前几次会话（357/358/359）模型只调了 `start_interview_session`，所以未暴露。 |
| 修复 | `generate_interview_questions` 在 `executionContext.conversationId` 存在进行中的 durable 面试时，不再生成新题，直接返回该会话当前题（含待回答追问），并在 `llmSummary` 中要求模型只展示这一题、不要再启动会话。新增 `projectDurableInterviewQuestion` / `readDurableInterviewQuestionForAgent`。 |
| 回归 | `interview-durable-question-source` 5/5（durable 命中不生成、无会话走生成、追问优先、completed/abandoned/待复核不投影）；`tsc --noEmit`、`npm run build:production` 通过（`build-g07.log`）。 |

### 24.2 完整 G 组结果（10 主问题，真实浏览器）

- 首题是自我介绍，且与 durable `currentQuestion` 一致；开场不再出现平行题目。
- 10 道主问题主题：自我介绍、指标口径、SQL 复购、大促复盘、日报异常、催急排期、IT 协同、业务方不一致、主动推动、反问；按 `question-theme` 分类每类 ≤1（另有 4 题落 `general`），无同主题连问。
- 追问归属主问题：`answers[].followups` 数量依次为 2/1/0/2/0/2/1/0/0/0，追问答案累积在对应主问题下，未另起主问题。
- 终场复盘：`共记录 10 道回答；可评分 10 道，平均 3.1/4`，四象限、维度均分（结构 3.2、具体性 3.2、亮点 3.3、时间控制 3.0）、主要缺口、练习计划齐全；无评分时另有诚实兜底。
- G-06：每轮“反馈 + 下一题”实时出现；刷新后线程完整、无重复气泡；终场复盘只出现一次。
- 分支面：G-04 两种反馈格式均出现（review 文本；以及 `本题评分：结构 4/4…` + 关键证据的确定性反馈），无“回答已记录，请继续保持结构化表达”空话术。

### 24.3 本轮新观察（未修）

| 编号 | 现象 | 判断 |
|---|---|---|
| G-08 | 主题分类器召回偏低：`双 11`（带空格）、`别的团队配合`、`不认可`（单独出现）等表述落到 `general`，配额约束对这类题不生效 | 正则过窄，属 P2；可补充模式或改语义分类 |
| G-09 | 面试完成后刷新，页面会短暂只显示欢迎语，随后恢复完整线程 | 投影加载时序，数据未丢、无重复；P2 |

### 24.4 仍未修

- F2-05 合并迁移提醒（merge 语义未定）。
- H-01 比较方向措辞（需要结构化 polarity 或生成后方向校验）。
- F2 写回重复工具调用（单次写入/成功回执终止策略）。
- 6 个既有红测（见 17.3）。

## 25. F2/G2 与 H/LX 复跑（2026-12-11，会话 362–370）

### 25.1 F2-06：写前确认被当成“可恢复故障”

| 项 | 内容 |
|---|---|
| 现象 | `save_application_interview` 因轮次时间冲突或 offer 阶段新增轮次返回 409 + `need_user_input` 时，用户只收到“工具连续失败/本次任务未成功完成/这次处理还没有完成”的通用话术；模型在同一轮重复调用 3 次，确认问题本身没有到达用户。 |
| 根因 | 三层都把 `need_user_input` 当成可恢复失败：① `governed-tool-attempt` 对任何失败都返回 `run_directive: recover`；② durable orchestrator 对可恢复 `tool_error` 一律设置 `pendingRecoverableFailure` 并中断整轮；③ 契约未满足时用通用 `safeMessage` 覆盖本轮正文。 |
| 修复 | ① 写前确认失败返回 `continue` 而不是 `recover`；② orchestrator 不再把 `need_user_input` 计入可恢复失败，并记录该问题文本；③ 模型空回复时用工具返回的确认问题作为答复，且契约不再用通用文案覆盖；④ loop 的 `degradeToUser` 对 `need_user_input` 直接交付错误文本并结束本轮。 |
| 回归 | `governed-tool-attempt` 16/16（新增“确认问题不重试/永久失败仍走恢复”2 例）；`f-group-root-causes` 7/7；`agent-write-command` 25/25；`lifecycle-command-priority` 17/17；`server-agent-loop-gate/recovery` 15+2；共 132 例通过。 |
| 浏览器 | 会话 370：发送“记录面试轮次：#18 第 2 轮，2026-12-13 10:00”后，用户收到“轮次时间与已有记录冲突：第1轮 2026-12-15…；第3轮 2026-12-11…。请确认哪个时间/轮次是正确的”；回复确认后真实写入并回读。 |

### 25.2 F2-07：明确的轮次写入被路由成只读会话

- “#18 再加一轮终面…”与“把 #18 第 3 轮终面的时间改一下…”都被判为 `general_chat/query`（`writeScope: []`），本轮没有写工具，模型只能给出草稿。
- 修复：`write-command` 补 `新增/添加/再加/补录/补上/修改/调整/改成/改到/改为/改一下` 等动词，并支持“名词在前”的“第 3 轮终面的时间改一下”；提醒从备注分支改回生命周期命令（既有 `f-group-root-causes` 的提醒断言此前在 HEAD 上为红，现一并恢复）。
- 新增回归：`f-group-root-causes` 的“F2-07 adding or re-dating an interview round”。

### 25.3 新观察 F2-08：确认标志仍由模型自行设置

`allowOutOfOrder` / `allowAfterOffer` 是模型可写布尔值：会话 364 中用户只说“记录面试轮次…#18 第 3 轮…”，模型就同时传了 `allowAfterOffer: true` 与 `allowOutOfOrder: true`，服务端守卫被直接绕过。当前守卫只能防止“模型没有意识到冲突”的情况；要做到真正的“必须用户确认”，需要服务端签发确认凭据（与 Run Gate 同构），而不是信任模型参数。属 P2 架构项。

### 25.4 F2/G2 实测结果

- 进展查询：识别出 #18 同时是 offer 且挂着旧轮次、#22/#28 重复建档、无 7 天外陈旧申请，并把两个分支都摆给用户，未擅自改数。
- 真实反馈写回：追加到 #18 第 2 轮备注，原有备注（含复试时间、10 号补充反馈）完整保留，回读校验通过。
- 轮次：第 3 轮终面写入（面试记录 ID 8）；第 2 轮时间改正后，第 1 轮旧日期被标记为待确认，未擅自删除。
- 提醒：取消 #6（12-11 12:00 演练）；新建 #7 `2026-12-13T00:00Z`（北京时间 08:00，面试前 2 小时），DB 回读正确。
- HR 消息：明确“草稿、未发送”，并指出日期与“终面/复试”措辞不一致。

### 25.5 H + LX 实测结果

- 双 Offer 比较（会话 370）：星澜 #7 3.9/5 vs 麦禾 #8 3.4/5；确定年现金差 58,500 元；麦禾大小周直接命中底线排除项，没有当成可权衡加分项。
- 谈薪：只使用 JD 原文、6 年经验、面试官反馈三类可证事实；主动指出系统里已有“接受星澜 19K×13”的决定记录，草稿按“签字前细节确认”定位并标注未发送。
- 最终决策包（LX-05）：`export_file` 真实生成 md + pdf 共 3 组（命名 `终版/v3_定稿/最终版`），逐一校验文件 sha256 与元数据一致：
  - md `7eba9c9b…`（6,894B）、pdf `a8735800…`；
  - md `e0728575…`、pdf `80ef4b69…`；
  - md `7ac6f7be…`、pdf `9ce50562…`。
  - 包内含源 ID（Offer #7/#8、报告 #14/#15、投递 #18/#19、JD #13）、金额、未知项（13 薪是否无条件）、版本说明与最终决定。
- 回顾（LX-06）：只列真实产物（报告 #14 + 两份导出），明确其余内容只在对话/DB，不把一般建议说成已安排。

### 25.6 仍未修

- **F2-05** 合并迁移提醒（merge 语义未定）。
- **F2-08** 确认标志需服务端凭据，模型可自证。
- **H-01** 比较方向措辞仍依赖模型文本（本轮“大小周排除”表述正确，但未结构化）。
- **LX-05 重复导出**：同一请求生成了 3 组命名不同的包，建议成功后终止或复用同 artifact。
- 6 个既有红测（见 17.3）。

## 26. 遗留项收口（2026-12-11）

### 26.1 既有红测根因与修复

| 文件 | 根因 | 修复 |
|---|---|---|
| `agent-quality-runtime-foundation` | `mine_profile` 仍在审计表/治理表/提示词里，但注册表漏注册；审计与注册表不一致 | 在 `tools/index.ts` 注册 `mine_profile`（旧名薄适配，保留给历史 Run/外部调用） |
| `agent-task-routing` | 定位任务策略在 6a04531 从 `guidance` 改为 `verified_write`（同一 Run 内 preview→确认→save_profile），测试仍按旧 PRD 断言 | 更新断言并注明策略变更原因 |
| `agent-runtime-regressions` | 英文占位指令（`**Projects** -> replace with:`）未命中占位检测，半成品内容能通过写入校验 | 在 `PLACEHOLDER_PATTERNS` 增加 `replace with/fill in/insert here/keep original` 尾部指令 |
| `agent-gate-resume` / `agent-production-chain-regressions` | 审批续跑会带 `approvalId/approvalScopeHash`（fix11 的绑定信息），测试用严格 `toEqual` | 改为 `toMatchObject`，断言冻结参数本身 |
| `agent-waiting-user-input` | 源码文本断言未跟上 `blocked` 状态的加入 | 断言改为 `waiting_user || blocked` 的实际不变量 |

### 26.2 F2-05：重复投递合并成为一等操作

- **根因**：把重复记录标 discarded 没有迁移子实体，pending 提醒、面试轮次和状态事件留在废弃记录上。
- **语义**：`merge_application(id → targetId)` 在同一事务内——同轮面试把来源备注并入目标同轮并删除重复行，其余轮次改挂目标；提醒与事件全部改挂目标；来源标记 discarded 并在备注写明“已合并到 #目标”（保留原备注）；目标追加合并事件；重复合并幂等。目标已废弃时拒绝。
- **接入**：`merge_applications` 工具（需用户本轮明确“合并到”意图）、`PATCH action=merge_application`、写命令识别（冻结来源/目标 ID）、Run Gate 审批。
- **回归**：`fix19-application-entities` 新增合并用例（轮次迁移/同轮备注合并/提醒迁移/幂等/目标状态保留）；`f-group` 新增命令与契约用例。
- **浏览器**：`#28 → #18` 迁移 1 轮（备注并入）、1 条提醒、5 条事件；`#22 → #18` 迁移 2 条事件；两次都返回回执并读回。

### 26.3 F2-08：确认凭据由服务端签发

- **根因**：`allowOutOfOrder/allowAfterOffer` 是模型可写布尔值，模型可自证。
- **实现**：守卫触发时写 `agent_write_confirmations`（token、会话、工具、冻结参数、过期时间），并取消同会话旧的待确认；兑换要求 ① 存在待确认且未过期/未使用；② 会话一致；③ 不是签发轮次；④ **本轮用户原话是明确确认**（拒绝词优先）。用户确认轮次可由服务端直接兑换“本会话最新待确认”，不依赖模型记住 token；写入使用签发时冻结的参数。工具参数改为 `confirmationToken`。
- **回归**：`write-confirmation`（肯定/拒绝话术）、`fix19`（token 轮次绑定、跨会话、重放、最新待确认兑换）。
- **浏览器**：冲突→确认问题；拒绝轮不写入且待确认保留；下一轮“确认”写入 2026-12-14 并标记 consumed。

### 26.4 H-01：比较方向结构化

- **根因**：工具只给数值差，方向由模型自由文本写；且摘要用“首选”而非公司名，模型无法确定方向。
- **实现**：`compareOfferPolarity` 输出四维（确定年现金/月到手/工作制/综合评分）的 `better`（left/right/equal/unknown）与 `higherIsBetter`；`llmSummary` 明确“优势方=公司名（数值对比）”，并声明禁止反向表述。
- **回归**：polarity 单测（工作制越低越好、缺数据 unknown）、工具摘要命名优势方。
- **浏览器**：对比回复中星澜 247K > 麦禾 188.5K，方向与工具一致。

### 26.5 LX-05：一次请求只产出一个包

- **根因**：模型在同一轮反复“换名字再导一次”，每次内容/文件名不同都会生成新 artifact。
- **实现**：`export_file` 按 `runId + 格式` 复用首份产物；复用结果保留 size/sha256/readBackVerified（否则高风险写校验会判失败）；下一轮可重新导出。
- **回归**：`export-file-run-dedupe` 3 例。
- **浏览器**：同一请求 3 次 `export_file` → 仅 1 个 md artifact（后两次 `reused:true`），sha256 与文件一致。

## 27. 截断 JD 截图真实上传测试（2026-12-11）

素材：两张 BOSS 直聘截图（字节跳动 · AI产品经理-豆包，20-40K·15薪）。第一张到“职位要求”标题为止，第二张从“职位要求”第 1 条开始，第 2 条被“查看更多”截断，底部含公司地图与竞争力分析（数字被打码）。

### 27.1 结果

| 会话 | 结果 |
|---|---|
| 375（首次） | 图片识别路由到 `evaluate_jd`；`evaluate_jd_full` 连续两次失败：`JD 报告事实核对失败：贡献：协助或团队成果不能改写为本人主导、独立负责。`，未保存报告；用户只收到该错误 |
| 376（复测） | 成功：报告 #11（字节跳动 · AI产品经理-豆包，1.8/5）。结论明确“不建议投”，B 板块逐条用“材料未记载”对应 AI/PRD 经验；E/F 明确不编造 AI 经历；G 写明“JD 要求部分被截断”，并在回复里追问是否有未写进简历的 AI 项目、请补全截断的要求后重评；JD 已保存 |

截断处理符合预期：没有把被截断的“职位要求”补造成硬性条件，评分与结论都带上了“要求被截断、评分偏低”的说明。

### 27.2 发现

| 编号 | 现象 | 判断 |
|---|---|---|
| IMG-01 | 同一张图首次评估因为报告里出现“主导/独立负责”措辞被事实门拦下，重试后通过；错误信息原先不含原文，无法定位 | 事实门行为正确（CV 只有“协助/参与/负责”，没有“主导”），属模型措辞波动；已把报告原文片段加入错误消息，便于定位与重试 |
| IMG-02 | 保存的 JD 正文混入截图非 JD 元素：公司地图 POI（“保利国际大厦/国权路”等）、“你的竞争力分析”“你与竞争者PK情况”“立即沟通” | P2：图片转写未做 UI 噪声清洗，会影响 JD 正文质量与关键词抽取 |

### 27.3 未改

- IMG-02 的 OCR 清洗需要先定“保留哪些页面元素”的规则（招聘者活跃、薪资、地址属于有效信号），暂不改写转写逻辑。

### 27.4 按“先补全、再评估”的复测（2026-12-11 18:00）

产品要求：截断时应先要求补全；用户执意才按现有内容评估；多图要区分是否同一 JD。复测与修复：

| 场景 | 会话 | 结果 |
|---|---|---|
| 同一 JD 的两张续页截图（要求部分截断） | 378 | 识别为同一岗位（公司名“字节跳动 / 北京字跳网络技术有限公司”视为同一雇主，且第二张从“职位要求”续页），路由 `clarify_intent`，回复“JD 截图不完整（缺少职位要求的后续内容），先补全再评估…如果现在就要按现有内容评估，回我‘按现有内容评估’”，未生成报告 |
| 用户执意不补全 | 378 | 发送“按现有内容评估，不用补了”后直接进入评估并保存报告；回复明确说明“职位要求正文基本为空，D/G 因此 0 分，分数偏低有一部分是信息缺失造成” |
| 两张不同 JD（字节 AI产品经理 + 星澜 电商数据分析师） | 379 | 路由 `clarify_intent`，回复“这两张截图看起来不是同一个岗位：1. 字节跳动 · AI产品经理-豆包；2. 星澜网络科技 · 电商数据分析师。你要先评估哪一个？”，未擅自合并评估 |

实现：

- 新增 `jd-image-completeness.ts`：`detectJdTruncation`（查看更多/展开、要求标题后正文为空或结尾省略号）、`detectJdImageGrouping`（续页信号优先；公司全称与品牌名归一化，如 字跳→字节跳动；岗位名一致视为同岗）、`userInsistsIncompleteEvaluation`；
- 图片路由：JD 图片先判“是否同一岗位”，再判“是否完整”；不完整且未执意 → `clarify_intent`；执意 → `evaluate_jd` 并带 `jdAnalysis`；
- `evaluate_jd_full` 增加服务端完整性守卫：截断文本未获用户执意时返回 `need_user_input`，用户本轮原话命中“按现有内容评估/不补了”则直接放行（不依赖模型传参）；
- 编排层把本轮用户原话写入 `executionContext.latestUserInput`，工具用它做确定性判定；
- 澄清回复不再附带整段 OCR 预览，避免追问被淹没；同时记录 `perImage` 的公司/岗位/首尾文本用于分组判断。

回归：`jd-image-completeness` 8 例、`jd-image-routing`/`server-image-intake`/`image-thumbnail-guard` 共 32 例通过。

备注：OCR 仍会把地图 POI、“竞争力分析”等页面元素写进 JD 正文（IMG-02），目前不影响截断/分组判断，仍是 P2。

## 28. 招聘 App 分享链接（真实链接）测试（2026-12-11）

素材：`https://m.zhipin.com/mpa/html/weijd/weijd-job/def9b8e1de110a4f0nN82d-7EFZW?...`（BOSS 直聘 App 内分享链接）。

### 28.1 结果

| 会话 | 行为 |
|---|---|
| 380（修复前） | `fetch_jd_content` 连续 3 次返回“JD URL 未返回足够的职位正文”，随后 `evaluate_jd_full` 也失败，用户只收到“本次任务未成功完成” |
| 381（修复后） | 只调用一次 `fetch_jd_content`，直接返回“服务器读不到这个链接的职位正文；这看起来是招聘 App 的分享链接，网页端通常需要登录或只能在 App 内打开。请把岗位详情截图发我，或复制岗位文字粘贴过来。”，run 以 waiting_user 结束，无重试、无报告 |
| 381（用户粘贴文字） | 用户粘贴完整 JD 文字后正常评估（2.7/5）并保存报告 |

### 28.2 根因与修复

- 根因：`fetchJDTextFromUrl` 对 App-only/JS 渲染页面只抛普通 `Error`，工具按 `transient` 处理，模型反复重试同一个链接，最后退化为通用失败；人机验证页也走同一路径。
- 修复：新增 `JDUrlUnavailableError`，覆盖 HTTP 401/403/404/429、人机验证页、正文 <50 字；`fetch_jd_content` 对其返回 `need_user_input`（不可重试）并给出截图/粘贴指引；`evaluate_jd_full` 的 URL 分支把它转成输入错误（同样需要用户补材料）。招聘站点域名（zhipin/liepin/51job/lagou）附加“App 分享链接”说明。
- 回归：新增 `jd-url-unavailable` 3 例（App 外壳、403、可读页面正常抓取）。

### 28.3 观察（未改）

- 粘贴文本里已含“20-40K·15薪”，但报告 D（薪资）仍为 0 分，回复解释为“没抓到实质内容”。这与本次链接问题无关，属 D 板块的薪资来源判定，列为 P2 待核。

### 28.4 产品结论

BOSS/猎聘等 App 分享链接在服务端无法稳定取得正文（需要登录/JS/App 环境），当前策略是**不猜测、不编造**，直接要求用户发截图或粘贴文字；这与“截断先补全”的策略一致。

## 29. 用户实测反馈：重复记录与“截断未要求补全”（2026-12-11）

### 29.1 两个生成记录

用户在会话 382 只发了一次“帮我评估一个JD：”，报告库出现 #13、#14 两条字节跳动记录。核查：

- #14（10:43:30）来自用户这次请求，run 内只有一次 `evaluate_jd_full`，对应 JD #28，没有重复生成；
- #13（10:20:54）来自上一轮复测时在会话 381 粘贴文字做的测试，对应 JD #27。
- 因此是测试数据与用户数据混在同一账号，不是一条消息生成两份；两组“报告 + JD”分别来自两次不同会话。

### 29.2 截断未被要求补全

用户的 JD 截图 OCR 结果末尾是：

```
职位要求：

立即沟通
```

（“立即沟通”是页面按钮，被 OCR 带进正文。）旧规则只看“要求标题后是否为空/省略号/标点”，这段有 4 个字，所以判定为完整并直接评估。

修复：

- `detectJdTruncation` 先剥离截图 UI 噪声（立即沟通/查看更多/收藏/分享/投递简历等），要求标题后的有效正文 <10 字即视为截断；
- 新增用例覆盖这段真实文本，路由改为 `clarify_intent`，回复“先补全…如果现在就要按现有内容评估，回我‘按现有内容评估’”。

### 29.3 模型自行放行不完整评估

修复过程中发现模型会自己给 `evaluate_jd_full` 传 `allow_incomplete=true`，绕过补全要求。已改为：

- 工具忽略模型传入的 `allow_incomplete`，只依据**本轮用户原话**（`executionContext.latestUserInput`）是否明确要求“按现有内容评估”；
- 从工具参数表移除该字段，避免诱导模型传参。

### 29.4 后台执行路径的 need_user_input

`evaluate_jd_full` 是后台执行工具，`finishBackground`/`failBackground` 对失败一律返回 `recover`，导致补全问题在 run 内被重试并最终被 stop-guard 覆盖成“任务未完成”。现改为：后台结果带 `need_user_input` 时返回 `continue`，由 loop 直接把问题交给用户。

### 29.5 复测

- 会话 386：同样文本 → “这份 JD 截图不完整（缺少：职位要求的后续内容。），先补全再评估更准确。请补发剩余截图或把缺的部分粘贴过来；如果你现在就要按现有内容评估，回我“按现有内容评估”。”；回复“按现有内容评估”后正常评估（1.9/5）。
- 回归：`jd-image-completeness` 9 例、图片/路由相关 81 例通过。

## 30. 撤销横幅增加关闭按钮（2026-12-11）

- 现象：`最近简历修改可撤销` 横幅只有“撤销”，没有关闭入口，会一直占在对话上方。
- 实现：`RollbackProposalBanner` 增加可选 `onDismiss`，渲染 X 按钮（aria-label「关闭撤销提示」）；`useAgentConversation.dismissRollbackProposal` 把提案 id 写入
  `localStorage: zhiyuan:rollback-banner-dismissed:v1` 并清空当前横幅；刷新/切会话时若最新提案仍是同一条则不再弹回，出现新提案会重新提示。
- 浏览器验证（会话 388）：横幅出现、X 按钮存在 → 点击后消失 → 刷新后仍不出现，localStorage 记录 `rep_8e8bacb9…`。
- 回归：`agent-dual-canvas-ui` 13 例通过（新增 X 关闭用例）。

## 31. 同一会话里同一请求显示两条（2026-12-11）

用户反馈：一个会话里出现两条一模一样的“帮我评估一个JD：”用户消息。核查会话 382：`agent_run_inputs` 只有 1 条、run 只有 1 个，落库请求确实只有一次；两条气泡是**前端渲染层**产生的（刷新后只剩一条）。定位到两个渲染层原因：

1. **乐观消息与服务端 transcript 未对账**：带图片的发送会先本地插入一条用户消息（无 itemId、带原图）；服务端落库的 transcript 可能不存图片或重新编码。`mergeServerTranscript` 的用户消息匹配要求图片字节完全一致，满足不了就保留两份。
2. **重复提交失败留下“幽灵”气泡**：在进行中的任务上再次提交同一条消息，如果写入失败，代码刻意保留乐观用户消息，于是和已落库的上一条并排显示；刷新后消失。

修复：

- `transcript-merge`：用户消息在“内容相同 + 时间相近”时，图片被服务端剥离或重新编码也视为同一条（图片条数一致即可）；不同内容仍然保留两条。
- `sendMessage`：任务进行中重复提交完全相同的消息直接忽略并提示“上一条相同消息还在处理中”，不再产生第二条气泡；追加到进行中任务失败、或运行尚未创建成功时，移除未落库的乐观气泡。

回归：新增 `agent-conversation-transcript-merge` 3 例（图片被剥离、图片重编码、不同请求不误合并）；`agent-dual-canvas-ui` 13 例通过。

## 32. 事实门误杀“如实说明非…主导”（2026-12-11）

- 现象：用户按现有内容评估后失败：`JD 报告事实核对失败：贡献：协助或团队成果不能改写为本人主导、独立负责（报告原文：“4. 产品全流程 → 如实说明非产品全流程主导”）`。
- 根因：这句话是**提醒用户不要冒充主导**的“白名单表述”，但 `deniesLeadership` 的否定规则要求否定词紧邻“主导/独立负责”（如“非主导”），
  中间夹着“产品全流程”时识别不到；另外带“4.”列表前缀时，句首否定/建议规则也失效。
- 修复：`deniesLeadership` 先剥离 `4.`/`-`/`•` 列表前缀，并允许否定词与“主导/负责”之间最多 12 个非标点字符
  （“非产品全流程主导”“不是本人独立负责”都能识别），仍不允许把“协助改写成主导”的建议放行。
- 回归：`fix09-jd-factuality` 22 例通过（新增“如实说明非产品全流程主导”用例）。

## 33. 截断截图复测与后台工具上下文（2026-12-11 19:5x）

素材：用户的两张 BOSS 截图（`1af4…png` 114KB / `85f2…png` 157KB），会话 424。

### 33.1 复测结果

| 步骤 | 结果 |
|---|---|
| 上传两张截图，问“帮我用这两张截图评估” | 路由 `clarify_intent`，回复“这份 JD 截图不完整（缺少：职位要求的后续内容。），先补全再评估更准确…如果现在就要按现有内容评估，回我‘按现有内容评估’”，未生成报告 |
| 回复“按现有内容评估，不用补了。” | 评估成功，报告 **#18**（字节跳动 · AI产品经理-豆包，1.7/5）；回复明确“JD 正文被截断（职位要求只到第 2 条）…D/G 只能给最低分”，并给出待确认项 |

证据文件：`.private/lifecycle-2026-12-08/steps/RETEST-SCREENSHOTS-2026-12-11.json`、`UPLOAD-424-*.json`。

### 33.2 复测中发现并修复

- 第一次“按现有内容评估”仍被要求补全：`evaluate_jd_full` 是后台执行工具，后台 job 的 handle 没有携带本轮用户原话，
  工具里 `context.latestUserInput` 为空，服务端无法确认“用户执意”。
- 修复：`governed-tool-attempt` 创建后台 job 时写入 `latestUserInput`，`background-tool-handlers` 执行时传回
  `ToolExecutionContext.latestUserInput`；同轮再回复“按现有内容评估”即正常评估。
- 另修复事实门对“如实说明非产品全流程主导”的误杀（见第 32 节）。

### 33.3 结论

截断 → 先补全 → 用户执意 → 带缺失说明评估，这条链路在真实截图上传下已跑通。

## 34. 两张截图只识别到一张（演示险些翻车）根因（2026-12-11）

### 34.1 事实证据

演示会话 382 的 `agent_run_inputs` 里只有 **1 张图**（base64 152KB，对应 114KB 的 `1af4…png`），第二张 157KB 的
`85f2…png` 没有进入服务端；而 UI 显示了两个用户气泡、每个带一张图。所以问题不在 OCR/合并，而是**第二张在客户端就没发出去**。

### 34.2 三个客户端原因

1. **附件是异步读成 base64 的**：`addFiles` 把文件读入草稿是异步队列；用户选完图立刻回车时，
   `submitMessage` 只看到已经转换完的附件（通常只有第一张），第二张在发送后才落进草稿。
2. **任务进行中加附件被静默丢弃**：`addFiles` 在 `isRunning || sending` 时直接 return，没有提示，
   用户以为图已加上。
3. **本地 Run 状态滞后**：run 在服务端已结束、本地 notice 还是“运行中”，第二条消息提交进已终止的 run 会失败；
   旧逻辑又保留乐观气泡（已在前一提交修复），于是出现“两张图、两条一样的气泡，但只识别一张”。

### 34.3 修复

- `submitMessage` 发送前 `await fileQueue.current`，等所有附件转换完成再读取附件（无附件时立即 resolve）；
- `addFiles` 在任务进行中/发送中不再静默丢弃，明确提示“附件未添加；请等这轮回复结束后再上传”；
- 提交到进行中 run 前先 `getDurableAgentRunClient` 刷新状态：服务端已终止则清掉本地 notice，走新建 run，
  不再把新消息提交进已结束的 run。

### 34.4 复测

- 会话 426/427：选两张图后 **50ms 内回车**（故意制造竞态），用户气泡两张图齐全，识别状态“图片: 2 张”，
  `agent_run_inputs` 记录 images=2。

## 35. “最近简历修改可撤销”横幅长期悬挂（2026-12-11）

- 现象：横幅从 2026-12-09 的修改一直挂到 12-11，重启/切会话/换浏览器都会出现。
- 根因：横幅数据源是“用户最新一条 applied 的 resume_edit_proposal”，**没有时间窗口**；
  X 关闭只写浏览器 localStorage（换浏览器/清 storage 即回来），所以历史修改会永久占位。
- 修复：
  - 只展示 **最近 2 小时**内应用的修改（`ROLLBACK_BANNER_TTL_MS`）；历史提案不再出现。
  - 会话内消息变化时也刷新一次，刚改完能即时出现“撤销”。
  - 保留 X 关闭（按提案 id 记忆），X 只是收起入口，不影响去简历页撤销。
- 浏览器验证（会话 429）：
  - 12-09 的旧提案 → 横幅不出现；
  - 把该提案 `updated_at` 临时改为 now → 横幅出现，点击 X 后消失；
  - 恢复原时间戳后再次加载 → 不出现。
