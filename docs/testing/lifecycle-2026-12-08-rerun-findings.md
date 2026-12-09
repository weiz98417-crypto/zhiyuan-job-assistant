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
