# Handoff — 求职产品全生命周期总体修复

- 日期：2026-11-28（Asia/Shanghai）
- 用途：新会话冷启动，按依赖顺序修复本轮全生命周期 QA 确认问题。
- 项目：`C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered`
- 版本：0.15.5，HEAD `7320146`，分支 `fix/agent-runtime-reliability`
- 权威报告：`docs/testing/pm-lifecycle-agent-qa-report-2026-11-28.md`
- 回归基线：`.private/qa-pm-lifecycle-20261127/baseline.json`

## 1. 使命与判定

修复 16 个确认问题，使“产品经理候选人从注册建档到 Offer/入职前决策”的主链可连续完成，并保留真实浏览器、API、数据库三层证据。

- 确认问题：16
- P0：1（F-01）
- P1：10（F-02–F-11）
- P2：5（F-12–F-16）
- 领域分布：Agent/Functional 6、Data/Compensation 7、Build 1、UX/Accessibility 2。
- 当前健康评分：61/100；Functional 20/100。Functional 已从 0 调整为 20，因为注册、简历、Tracker、权限等基础链路可用，但 Agent 核心链路仍严重阻断。
- 全生命周期判定：未通过。

## 2. 当前环境状态

本轮测试服务已全部停止：

- Web `127.0.0.1:38085`：停止。
- Chrome CDP `127.0.0.1:39285`：停止。
- PostgreSQL `127.0.0.1:45441`：停止。
- Redis 容器 `qa-pm-lifecycle-redis-20261127`：Exited。
- 专用数据库 `qa_pm_lifecycle_20261127`：保留，含合成测试数据。
- 所有账号、JWT/CSRF secret、模型 key 只在 `.private/qa-pm-lifecycle-20261127/credentials.json` 和 `runtime.env.json`，禁止输出或写入 handoff/截图/日志。
- 产品源码未被本轮 QA 修改；只新增测试文档、私有测试脚本和证据。仓库原有 78 个修改文件、99 个未跟踪文件，修复前先 `git status` 区分既有工作。
- `package.json`/`package-lock.json` 未改；为 e2e 临时安装的 `@ai-sdk/openai-compatible` 仍在 node_modules，Playwright 升至 1.60 并安装 Chromium 1255。新会话不要假设 node_modules 与锁文件一致。

## 3. 修复顺序（依赖图）

### Wave 0：数据保护与可构建性

1. F-11 生产构建失败：不先解决，后续无法用生产包做最终回归。
2. F-01 Offer 评估清空数据：P0，先阻止继续损坏用户数据。
3. F-06/F-16 Offer 输入契约与数值校验：避免脏数据进入评估和比较。

### Wave 1：Agent 会话可继续

4. F-02 `waiting_user` 新任务 409：这是后续画像、JD、面试、谈薪共同的前置阻断。
5. F-03 画像保存授权：Wave 1 完成后重跑真实授权链路。
6. F-04 JD 粘贴解析：与 F-07 薪资解析一起验收。

### Wave 2：面试状态机

7. F-05 答案错绑/丢失/评分缺失：必须在 10 题真实模型链路通过后才能关闭。

### Wave 3：Offer 决策链

8. F-08 Offer 报告 ID 绑定。
9. F-09 工具成功后的最终交付。
10. F-10 面试安排统计。
11. F-12 薪资云端持久化、F-13 JD 关联。

### Wave 4：体验与可诊断性

12. F-14 扫描来源错误可见。
13. F-15 表单可访问标签。

## 4. 问题卡

### F-01 · P0 · Offer 评估清空用户已录入数据

- 实际：手动 Offer 的 `annual_bonus=2`、`other_benefits` 有值；Agent 评估后变 `null/unknown`。
- 影响：compensation 数据丢失，详情与报告矛盾。
- 验收：评估前后原始字段完全一致；报告快照忠实反映奖金和福利；只读评估不得执行破坏性更新。
- 代码：`src/lib/offer-conditions.ts:60-78`、`src/lib/server/offer-agent-service.ts:291-295`、`src/lib/data-repositories.ts:2049-2064`、`src/app/compare/page.tsx:206-225`。
- 根因：文本快照漏识别“额外2个月奖金”；无 offerId 时按公司+岗位 upsert，已有记录用缺省值覆盖；compare 又用快照 null 覆盖数据库有效值。
- 证据：`offer-a.json`、`permissions-isolation.json`、`data-integrity-summary.json`。

### F-02 · P1 · `waiting_user` 新任务 409

- 实际：前端向当前 Run `/inputs` 提交，服务端 409，界面无可见错误。
- 验收：提问后发送新任务可创建新 Run 或出现明确切换确认；不得静默卡住；普通任务和面试答案都覆盖。
- 代码：`src/lib/agent/run-admission.ts:265-307`、`src/app/api/agent/runs/[id]/inputs/route.ts:50-54`、`src/components/agent/AgentChat.tsx:240-258,385`、`src/components/agent/use-agent-conversation.tsx:1250-1267`。
- 根因：waiting_user＋不同 task 被 defer_switch，`/inputs` 只接受 continue_current_run，故 409。当前树已有错误回填，“UI 无错误”需用当前构建复现渲染/卸载路径。
- 回归：`src/__tests__/agent-run-admission.test.ts:275-286`、`agent-input-delivery-boundary.regression.test.tsx`。
- 证据：`e2e/results/agent-turn-agent-4-*/trace.md`、`interview-answers-7.json`。

### F-03 · P1 · 画像授权无法保存

- 实际：明确授权后 Agent 表示无写入工具，数据库没有对话事实。
- 验收：逐条确认→Gate/审批→写入→独立读回；拒绝项不写；刷新/重登保持。
- 代码：`src/lib/agent/task-operation.ts:17-22,72-78`、`src/lib/agent/tool-governance.ts:919-990`、`src/lib/server/profile-sop-service.ts:78-94`。
- 根因：写域/allowlist 存在，但 `mine_profile complete` 只保存已展示的来源 artifact；`remember_fact` 只生成候选。普通“保存画像”不会自动弹 Gate。
- 回归：`lifecycle-profile-tool-governance.test.ts` 增授权写入/读回与未授权不写案例。
- 证据：`agent-turn-4-1795847316538.json`、`agent-turn-4-1795847483331.json`。

### F-04 · P1 · JD 粘贴解析失败

- 实际：完整 JD 文本两次回复“读不出”。
- 验收：粘贴≥50字 JD 后生成 A–G 报告；空/过短/纯链接/图片分别有正确提示。
- 代码：`src/lib/agent/guided-session-state.ts:322-331`、`src/lib/agent/loop/server-runner.ts:631-639,714-720`、`src/lib/server/durable-jd-evaluation.ts:173-228`、`src/lib/agent/task-contract.ts:580-583`、`src/lib/agent/runtime/durable-orchestrator-engine.ts:1392-1413`。
- 根因：纯文本没有像图片附件一样被强制注入 `jd_text`；模型漏传时回退旧 JD；来源已在手但评估未完成时门禁误报“读不出”。
- 回归：`jd-image-routing.test.ts` 或 `agent-production-chain-regressions.eval.test.ts` 增“粘贴新 JD＋已存旧 JD”。
- 证据：`agent-turn-5-*.json`。

### F-05 · P1 · 面试答案错绑/丢失/评分缺失

- 实际：仅 4/10 主答案；pendingAnswer/currentFollowups 并存；第1/2/4题无评分。
- 验收：真实模型连续完成 10 主问题，每题答案、评分、rubric、反馈、当前题一致；刷新/重登/暂停恢复不重复不丢失；最终复盘可生成。
- 代码：`src/lib/server/interview-analysis-service.ts:620-661,1152-1157`、`src/lib/agent/guided-session-state.ts`、`src/lib/agent/runtime/durable-orchestrator-engine.ts`。
- 根因：finish 分支直接保存 pendingAnswer 不评分；QA 出现答案错挂追问和 pending。requestId 复用可能触发旧结果恢复，但尚未证明唯一因果。
- 回归：`interview-session-checkpoint.test.ts` 覆盖连续多题、两轮追问、更正、刷新、finish、requestId 冲突。
- 证据：`interview-start.json`、`interview-answers-7.json`、`interview-api-7.json`。

### F-06 · P1 · Offer 非法金额入库

- 实际：-1 月薪、0 薪月、-5 奖金成功入库；超大值静默截断。
- 验收：非法值 400 且 0 写入；边界值有明确上限和提示。
- 代码：`src/app/api/offers/route.ts:22-45`、`src/app/api/offers/[id]/route.ts:31-58`、`src/lib/data-repositories.ts:2151-2181`。
- 根因：POST/PUT 只校验公司/岗位，repository 无领域校验；回读校验只证明“存进去等于传进去”。
- 证据：`offer-validation.json`、`data-integrity-summary.json`。

### F-07 · P1 · JD 薪资解析错误

- 实际：35K–50K·14薪→35000–35000；30K–60K→30000–30000。
- 验收：区间、币种、周期、发薪月数、奖金、试用期分别准确提取；未知不臆造。
- 代码：`src/lib/server/salary-extraction.ts:30-35,104-109`、`src/lib/server/jd-evaluation-service.ts:79-89`。
- 注意：当前源码正则已包含 en dash `–`，静态检查应能解析；本轮 runtime 仍出现塌缩。先用干净缓存/生产构建精确复现，确认是旧产物、HMR 缓存还是正则 fallback，再改代码。
- 证据：`evaluate-api.json`。

### F-08 · P1 · 谈薪报告 ID 混淆

- 实际：JD reportNum 95594 被当 Offer report ID。
- 验收：工具参数类型和命名空间隔离；错误 ID 返回可理解错误且不 failed Run。
- 代码：`src/lib/agent/loop/server-runner.ts:333-349`。
- 根因：通用正则把任意“报告 #N”强制转换为 `read_offer_report(offerReportId=N)`，未区分 JD reportNum。
- 证据：Run `63274b8e-9ff2-4353-8514-4411f4702873` 的 `agent_tool_attempts`。

### F-09 · P1 · 谈薪工具成功但交付失败

- 实际：策略和 HR 问询工具 success，最终回复仍说读不出 Offer。
- 验收：同一 Run 内工具产物必须进入最终回复/卡片；不得工具成功但业务失败。
- 代码：`src/lib/agent/task-contract.ts:150-155,466-477,588-594`、`src/lib/agent/runtime/durable-orchestrator-engine.ts:1392-1413`、`src/lib/agent/task-operation-runtime.test.ts:126-147`。
- 根因：默认 Offer 合同要求评估/持久化/读回；读取、策略、HR 工具成功后仍不满足来源标准，门禁用“读不出 Offer”覆盖模型正文。当前树已有未提交 query/source-bound 修补，需验证组合请求。
- 证据：`agent-turn-6-1795851635096.json`、`agent-turn-6-1795851704665.json`。

### F-10 · P1 · 已安排面试统计为 0

- 实际：数据库读取正确，但面试被放入过去 7 天窗口 `[now-7d, now]`；2026-11-29 的未来面试被 `<=end` 过滤。
- 验收：已安排面试使用独立未来 7 日窗口 `[now, now+7d]`；其他阶段事件仍以 asOf 截止；跨 owner、时区、边界有测试。
- 代码：`src/lib/analytics-snapshot.ts:59-65,108-113`；`src/lib/server/analytics-service.ts:65`。
- 回归：`src/__tests__/fix20-analytics.test.ts:122-129`、`src/__tests__/analytics-weekly-report.postgres.test.ts:55-89`。
- 证据：`page--analytics.json`、`analytics-weekly.json`。

### F-11 · P1 · 生产构建失败

- 实际：Turbopack 递归扫描项目根内被忽略的 `.private` 历史深目录，触发 Windows error 1450；报错指向 `export-artifact-service.ts` 不是模块根因。
- 验收：`npm run build:production` 连续两次通过；构建不扫描测试证据目录。
- 代码：`next.config.ts:11-19`、`.gitignore:134`；优先把 `.private`/`.scratch` 迁出项目根或在干净 checkout 构建，不扩大 `turbopack.root`。
- 回归：Windows 干净工作树构建门禁；本地用根目录外深路径 fixture。
- 证据：`build-turbopack-failure.log`。

### F-12 · P2 · 设置薪资跨会话丢失

- 实际：同浏览器 25/30，服务端和新浏览器 0/0。
- 验收：保存后 API、数据库、新会话、新浏览器均为 25/30；本地与云端冲突策略明确。
- 代码：`src/app/settings/page.tsx:50-65,121-137`、`src/lib/settings-profile-sync.ts:38-56`。
- 注意：当前 payload/PUT 已支持薪资，历史“云端0”可能来自旧版或本地缓存。仍需修复本地缓存阻断服务端预填、读回只校验姓名/城市、800ms 去抖期间刷新可丢保存。
- 证据：`settings-profile.json`、`screenshots/settings.png`。

### F-13 · P2 · 申请未关联 JD

- 实际：JD 已保存，`applications.jd_id=null`。
- 验收：报告保存后申请、JD、报告三者关联完整；删除/重建有约束。
- 代码：`src/app/api/report/save/route.ts:58-89`。
- 根因：先 `trackApplication` 且未传 jdId，后插入 JD 又丢弃返回 ID；多步写入缺事务。
- 证据：`report-save-application.json`。

### F-14 · P2 · 扫描失败不可诊断

- 实际：状态接口已返回 `source.error`，但刷新后历史记录被转换为 `companies: []`；来源页只剩静态分类。
- 验收：历史卡可展开并请求 `/api/scan/status?scanId=...`，展示 attempted/parsed/matched/inserted/error/duration。
- 代码：`src/app/discover/page.tsx:211-213,784-814,851-853`；`src/lib/scan-data.ts:273-283,355-378`。
- 回归：`src/__tests__/fix13-scan-scope.postgres.test.ts:159`；新增 `discovery-source-diagnostics.test.tsx`。
- 证据：`discover-sources-history.json`。

### F-15 · P2 · 设置页表单缺少可访问标签

- 实际：设置页多个 `<label>` 未通过 `htmlFor` 关联输入框。复核确认 Offer 和 Tracker 表单已有可访问名称，原报告对这两项的判断已撤回。
- 验收：设置页统一 `useId()+htmlFor`，所有输入可通过 label 定位。
- 代码：`src/app/settings/page.tsx:483-522,489-501,543-561`。
- 回归：`src/__tests__/fix22-settings-ui.test.tsx` 加 `getByLabelText`；保留 `fix19-compare-page.test.tsx`、`fix19-tracker-page.test.tsx`。
- 证据：`page--settings.json`。

### F-16 · P2 · Offer API 静默接受未知字段

- 实际：camelCase 字段被忽略并创建 0 值 Offer。
- 验收：未知字段/错误类型返回 400；严格 schema 校验后再持久化。
- 代码：`src/app/api/offers/route.ts:25-36`、`src/lib/offer-persistence-verifier.ts:55-85`。
- 根因：无严格 schema；repository 忽略未知键并默认月薪0/薪月12；verifier 只检查已知 snake_case 字段。
- 证据：`data-integrity-summary.json` 中 `QA 边界-*` 记录。

## 5. 代码落点

| ID | 主要根因/入口 | 回归测试 |
|---|---|---|
| F-01 | `src/lib/offer-conditions.ts:60-78`；`src/lib/server/offer-agent-service.ts:291-295`；`src/lib/data-repositories.ts:2049-2064`；`src/app/compare/page.tsx:206-225` | Offer 文本评估保留奖金/福利；有/无 offerId 两条路径 |
| F-02 | `src/lib/agent/run-admission.ts:265-307`；`src/app/api/agent/runs/[id]/inputs/route.ts:50-54`；`src/components/agent/AgentChat.tsx:240-258,385` | `agent-run-admission.test.ts:275-286`；`agent-input-delivery-boundary.regression.test.tsx` |
| F-03 | `src/lib/agent/task-operation.ts:17-22,72-78`；`src/lib/agent/tool-governance.ts:919-990`；`src/lib/server/profile-sop-service.ts:78-94` | `lifecycle-profile-tool-governance.test.ts` |
| F-04 | `src/lib/agent/guided-session-state.ts:322-331`；`src/lib/agent/loop/server-runner.ts:631-639,714-720`；`src/lib/server/durable-jd-evaluation.ts:173-228`；`src/lib/agent/task-contract.ts:580-583` | `jd-image-routing.test.ts` 或 `agent-production-chain-regressions.eval.test.ts` |
| F-05 | `src/lib/server/interview-analysis-service.ts:620-661,1152-1157`；`src/lib/agent/guided-session-state.ts` | `interview-session-checkpoint.test.ts`；`interview-question-binding.regression.test.ts` |
| F-06 | `src/app/api/offers/route.ts:22-45`；`src/app/api/offers/[id]/route.ts:31-58`；`src/lib/data-repositories.ts:2151-2181` | POST/PUT 参数化非法值测试 |
| F-07 | `src/lib/server/salary-extraction.ts:30-35,104-109`；`src/lib/server/jd-evaluation-service.ts:79-89` | 35K–50K·14薪精确解析；先核对运行版本 |
| F-08 | `src/lib/agent/loop/server-runner.ts:333-349` | JD/Offer 报告号并存路由测试 |
| F-09 | `src/lib/agent/task-contract.ts:150-155,466-477,588-594`；`src/lib/agent/runtime/durable-orchestrator-engine.ts:1392-1413` | `task-operation-runtime.test.ts:126-147`；组合工具成功交付测试 |
| F-10 | `src/lib/analytics-snapshot.ts:59-65,108-113`；`src/lib/server/analytics-service.ts:65` | `fix20-analytics.test.ts:122-129`；`analytics-weekly-report.postgres.test.ts:55-89` |
| F-11 | `next.config.ts:11-19`；`.gitignore:134`；项目根 `.private`/`.scratch` | Windows 干净工作树生产构建门禁 |
| F-12 | `src/app/settings/page.tsx:50-65,121-137`；`src/lib/settings-profile-sync.ts:38-56` | fake timer 800ms；服务端0/0冲突；新会话预填 |
| F-13 | `src/app/api/report/save/route.ts:58-89` | Postgres 集成断言 `applications.jd_id === jds.id` |
| F-14 | `src/app/discover/page.tsx:211-213,784-814,851-853`；`src/lib/scan-data.ts:273-283,355-378` | `fix13-scan-scope.postgres.test.ts:159`；新增来源诊断 UI 测试 |
| F-15 | `src/app/settings/page.tsx:483-522,489-501,543-561` | `fix22-settings-ui.test.tsx`；保留 compare/tracker 标签回归 |
| F-16 | `src/app/api/offers/route.ts:25-36`；`src/lib/offer-persistence-verifier.ts:55-85` | camelCase 未知字段 400 且不写入 |

## 6. 环境恢复命令

```bash
# 1) 专用 PostgreSQL
"C:/Program Files/PostgreSQL/17/bin/pg_ctl.exe" -D "C:/Users/Admin/pg-test-45441" -l "C:/Users/Admin/pg-test-45441.log" -o "-p 45441 -h 127.0.0.1" -w start

# 2) Docker Desktop 若未运行，先启动；再启动隔离 Redis
docker start qa-pm-lifecycle-redis-20261127

# 3) Worker 构建
npm run build:worker

# 4) 当前生产构建已知失败；修复 F-11 后再用
npm run build:production

# 5) 开发模式 Web（临时回归用）
node .private/qa-pm-lifecycle-20261127/launch.mjs dev

# 6) Worker
node .private/qa-pm-lifecycle-20261127/launch.mjs worker

# 7) Chrome CDP
node .private/qa-pm-lifecycle-20261127/launch.mjs chrome

# 8) 预检
node .private/qa-pm-lifecycle-20261127/launch.mjs preflight
```

模型 smoke 与 e2e 配置：

- `.private/qa-pm-lifecycle-20261127/e2e.config.ts`
- `.private/qa-pm-lifecycle-20261127/e2e.auth.config.ts`
- `.private/qa-pm-lifecycle-20261127/tests/`
- `.private/qa-pm-lifecycle-20261127/evidence/`

## 7. 数据与账号

- 主候选人用户名：`qa_pm_fresh_mwz3o46c`
- 第二候选人：`qa_pm_secondary_mwz3o46c`
- 管理员：`qa_pm_admin_mwz3o46c`
- 密码只在 `credentials.json`，不复制。
- 当前主候选人已有：2 JD、2 报告、1 申请、10 Offer（4 条非法测试数据）、1 面试、1 提醒、多个会话/Run。
- 修复回归可使用现有合成数据，但最终验收应新建 owner，避免脏数据掩盖问题。

## 8. 验证门禁

每个问题关闭必须同时满足：

1. 定向单元/集成测试通过。
2. 真实浏览器操作通过。
3. API 状态码和响应体正确。
4. PostgreSQL 独立读回正确。
5. 无新增 lint/type error。
6. 原始失败证据保留，修复后另存 green evidence，不覆盖首败。

推荐命令：

```bash
npx tsc --noEmit
npx eslint src
npx vitest run <targeted-tests>
npm run build:worker
npm run build:production
npx e2e run --config .private/qa-pm-lifecycle-20261127/e2e.config.ts <targeted.e2e.ts> --trace on
```

## 9. 约束与陷阱

- 不碰主库 5432，只用 45441 专用实例。
- 不读/不漏 `.env`、credentials、runtime secret；只在当前会话内使用。
- 不做破坏性 git 操作；commit/push 需用户确认分组。
- 生产构建失败前，不要把 dev 通过当作生产通过。
- Playwright 1.60 与 Chromium 1255 是临时安装结果；锁文件未改，重装依赖可能回退。
- Google Fonts ORB、SerpAPI npm 404、Baidu Map 缺 key 是环境噪声，不能当产品修复成果。
- 产品无 HR 站内信、外部自动投递、接受 Offer/入职实体；这些是 unsupported/external，不伪造成功。

## 10. 完成定义

- F-01–F-16 全部有 green 证据。
- 新 owner 从注册到 Offer 决策包连续跑通。
- 面试 10 题、评分、复盘完整。
- 数据审计无非法 Offer、无字段清空、无 JD/申请断链、面试统计一致。
- 生产构建通过。
- 健康评分按相同覆盖口径重算，并记录 delta。
