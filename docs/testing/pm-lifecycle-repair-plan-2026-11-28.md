# 修复方案 — 求职产品全生命周期 16 问题（F-01–F-16）

- 日期：2026-11-28（Asia/Shanghai）
- 项目：`C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered`
- 版本：0.15.5，HEAD `7320146`，分支 `fix/agent-runtime-reliability`
- 上游：`docs/testing/pm-lifecycle-repair-handoff-2026-11-28.md`（问题卡与证据索引）
- 权威报告：`docs/testing/pm-lifecycle-agent-qa-report-2026-11-28.md`
- 状态：方案已经用户逐项确认（Q1–Q13），待最终审阅后开工

## 0. 技术栈锚点（2026-11-27 时点，实物核实）

| 项 | 实装 | 声明/lock | 处置 |
|---|---|---|---|
| Next | 16.4.6（Turbopack 默认构建） | 16.4.6 精确 | 不动 |
| React | 19.2.4 | 19.2.4 精确 | 不动 |
| playwright | 1.65.1（要求 Chromium 1243） | ^1.59.1 / lock 1.60.0 / 本机旧缓存 1255 | **pin 1.60.0 + 安装其实际要求的 Chromium 1223**（Q8=A1，实测校正） |
| @ai-sdk/openai-compatible | 3.0.96（幽灵依赖） | 未声明 | 写入 devDependencies 3.0.96 |

关键事实：
- Next 16.4.6 `turbopack` 选项仅 `root/rules/resolveAlias/resolveExtensions/debugIds`，**无目录 exclude**；root 由 lockfile 自动判定（证据：`node_modules/next/dist/docs/.../turbopack.md`）。
- `.private` 被 .gitignore 覆盖，Railway/干净 checkout 无此目录 → **F-11 是纯本地构建环境问题**，不改产品配置。
- `.scratch` 全仓库零引用，可安全迁出；`.private` 约 50 处引用（25 scripts + 26 e2e config + 2 测试），活动文件必须原地保留。
- Offer 前端调用方发 snake_case，benefits 内嵌 camelCase（probationPayRate），evaluate-offer 30+ 字段 → 严格 schema 按真实 payload 设计白名单。
- 脏树：约 54 个产品源码文件 + 25 个测试文件未提交修改，含 F-02/F-09 未验证修补；`inputs/route.ts`、`package.json`、`package-lock.json`、`next.config.ts` 无修改。

## 1. 决议记录（Q1–Q13，用户已确认）

| # | 决策 | 结论 |
|---|---|---|
| Q1 | 脏树基线 | 先按功能域分组提交基线（未验证修补标 unverified），再按 Wave 独立提交 |
| Q2 | F-02 语义 | 切换确认卡；**面试答案永远 continue_current_run，不进切换判定** |
| Q3 | F-01 政策 | 评估 insert-only（D3 细化：已有只读、无匹配才 INSERT）；手动 upsert 非破坏合并（只填 null，不覆盖非 null） |
| Q4 | 校验边界 | 月薪 >0 ≤1,000,000；薪月 1–24 整数；奖金 ≥0、奖金月数 0–24；未知字段严格 400 |
| Q5 | 节奏 | 按 Wave 批量修→批量验→汇报→确认 commit；F-01/F-11 单独先汇报 |
| Q6 | 真实模型预算 | 最少 2 次全链：F-05 修复后 10 题面试 1 次；最终新 owner 全生命周期 1 次 |
| Q7 | F-11 路线 | 迁 `.scratch` + `.private` 保浅层、深层证据原样迁出根；干净 worktree 兜底；**不用 --webpack 回退** |
| Q8 | 依赖漂移 | playwright pin 1.60.0（实测要求 Chromium 1223，已安装）；@ai-sdk/openai-compatible@3.0.96 入 devDep；npm install 对齐 |
| Q9 | 基线粒度 | 4–6 个功能域提交；跨域文件整归主域，不做 hunk 拆分；清单先给用户过目 |
| Q10 | F-05 上限 | 绑定层修复为限；需重写状态机则停手汇报，不擅自扩大 |
| Q11 | F-03 链路 | Gate 驱动：授权意图→候选事实入 Gate→逐条确认→既有写域落库→独立读回 |
| Q12 | F-12 冲突 | 服务端权威；本地缓存写穿透；beforeunload/visibilitychange 强制 flush；读回扩至薪资 |
| Q13 | 细节默认 | 内联确认卡；F-13 单事务；F-14 展开按需请求；useId+htmlFor；green 证据另存；环境按 handoff §6 恢复 |

## 2. Wave 0 — 数据保护与可构建性

### 2.0 基线固化（前置，所有修复之前）

1. `git status` 全量分类（代理清单见附录 A）。
2. 按功能域 4–6 组提交；未验证 agent 修补组 message 标 `unverified`。
3. 不入库：`.private/`、`.scratch/`（**含 prod-deploy-key 私钥，未被 gitignore，chore 提交补忽略规则**）、QA 证据、credentials。入库：新测试 14、新源码 15、新文档 5（QA 计划/报告/交接/修复方案/changes 拆解）。
4. **分组清单先给用户确认，确认后才 commit。**

### 2.1 F-11 生产构建（第一个单独汇报点）

0. **环境恢复**（Q13.6，C01 承接）：按 handoff §6 启动 PG 45441 → Docker/Redis → build:worker → dev/worker/chrome → preflight。
1. 探明 `.private` 内触发 error 1450 的深层历史子目录（已探明：fix01-postgres 46956 文件、spec40 36996、fix22 28680 等 16 个深目录）。
2. `.scratch` 整体迁出仓库根（目标：`C:/Users/Admin/Documents/求职/qa-scratch-archive/`，零引用已核实）。
3. `.private` 归档规则（审计修正 H）：**统一保留各目录浅层 harness 文件（credentials/config/脚本），只打包深层证据子目录移出根**——25 个 scripts + 26 个根 e2e config + 2 个 vitest 测试的引用全部存活；活动 harness qa-pm-lifecycle-20261127 整体原地不动。
4. `npm run build:production` **连续两次**通过为关闭条件。
5. **回归守卫（handoff F-11 回归要求）**：新增 build 前深目录检查（根内忽略目录深度/文件数阈值守卫脚本或干净 worktree 构建门禁），防复发。
6. 兜底：仍失败则干净 git worktree 构建（基线已 commit，worktree 含修复需同步）。
7. 不改 next.config.ts，不用 `--webpack`（与 build:railway 生产管线分叉）。

### 2.2 依赖正式化（Q8=A1，随 F-11 同组提交）

1. package.json：`playwright` 改精确 `1.60.0`；devDependencies 加 `@ai-sdk/openai-compatible: 3.0.96`。
2. `npm install` 对齐 node_modules 与 lock；`npx playwright install --dry-run` 实测 1.60.0 要求 Chromium 1223（handoff 的 1255 记录有误），执行 `npx playwright install chromium` 安装配套浏览器。
3. 跑一次 harness smoke 确认 e2e 可启动。

### 2.3 F-01 Offer 评估清空数据（P0，第二个单独汇报点）

三层各打各的补丁（落点经 eng-review 取证修正，机制经 D3 批准）：
1. **评估 insert-only**：真实写入点在 `offer-agent-service.ts:130-133`（非 handoff 所引 291-295）。无 offerId 时按公司+岗位匹配：已有 → 只读复用，绝不 UPDATE；无匹配 → INSERT 新建。报告关联（offerReports.insert :2131 回写 latest_report_id）保持。
2. **upsert 非破坏合并**：`data-repositories.ts:2049-2064` 合并判定必须在 `offerValues` 缺省值填充（:2151-2181）之前做，只填 null 空缺，非 null 已有值不覆盖。PUT by-id 保留全量覆盖（用户显式编辑）。
3. **compare 展示**：`compare/page.tsx:217-224` 病灶是 `Object.hasOwn` 键存在即覆盖（null 也覆盖）→ 改快照值非 null 才覆盖数据库值。
4. **解析补全**：`offer-conditions.ts:60-78` 识别"额外2个月奖金"；`offer-agent-service.ts:364,367` 薪月正则 `(1[2-6])` 扩至 1–24（AR-5，与 F-06 边界一致）。

测试：有/无 offerId 两条路径；评估前后原始字段逐字段一致断言；快照忠实性。
门禁：真实浏览器 + API + PG 独立读回 + green 证据另存。

### 2.4 F-06 / F-16 Offer 输入契约（同组验收）

1. 严格 schema（zod 或手写校验，随现有代码风格）：白名单 = 真实前端 payload（顶层 snake_case + benefits 内已知 camelCase 键 + evaluate-offer 30+ 字段）。
2. 边界：月薪 >0 ≤1,000,000；薪月 1–24 整数；奖金 ≥0、奖金月数 0–24；超大值报错不截断。
3. POST `offers/route.ts` 与 PUT `[id]/route.ts` 同 schema；非法/未知字段 400 且 0 写入。
4. `offer-persistence-verifier.ts` 读回校验扩至全 schema 字段。
5. 现有调用方（compare/page.tsx、evaluate-offer.ts）回归不破。

测试：参数化非法值（-1 月薪、0 薪月、-5 奖金、超大值、camelCase 未知键）→ 400 + PG 无写入。

## 3. Wave 1 — Agent 会话可继续

### 3.1 F-02 waiting_user 新任务 409

1. `run-admission.ts:265-307`：defer_switch 判定区分 waiting_user 场景。
2. **硬规则**：面试进行中提交的答案一律 continue_current_run，不进切换判定（保 F-05 主链）。落点：run-admission.ts:282 taskType 比较之前插入"activeRun 为面试且 waiting_user → 吸收"判定（AR-3）。
3. 明确不同 task → 聊天内联确认卡 → **确认后前端编排：POST /runs/[id]/pause 暂停旧 Run → 重 POST /runs 创建新 Run**（D4 批准；已核实 runs/route.ts:94 activeRun 排除 paused，准入零改动自然放行）。拒绝则留在原 Run。
4. `/inputs` route 与前端 `use-agent-conversation.tsx` 协同：不再 409 静默；**补"暂停成功但创建失败"中间态错误回填**（旧 Run 停 paused 可见，用户可 resume）。
5. 用当前构建复现"UI 无错误"的渲染/卸载路径（handoff 注明当前树已有错误回填）。

回归：`agent-run-admission.test.ts:275-286`、`agent-input-delivery-boundary.regression.test.tsx` + 新增切换确认/面试答案硬规则案例。

### 3.2 F-03 画像授权保存（Q11=A）

1. 新增"保存/授权"意图 → Gate 触发边：`task-operation.ts` / `profile-sop-service.ts` 把已积累候选事实送入 tool-governance Gate。
2. 逐条确认 → 批准项走既有写域/allowlist 落库；拒绝项不写。
3. 独立读回验证；刷新/重登保持。

回归：`lifecycle-profile-tool-governance.test.ts` 增授权写入/读回、未授权不写案例。
验收在 Wave 1 完成后重跑真实授权链路。

### 3.3 F-04 JD 粘贴解析 + F-07 薪资解析（联合验收）

F-04：
1. 纯文本 JD ≥50 字强制注入 `jd_text`（与图片附件同等待遇）：`guided-session-state.ts:322-331`、`server-runner.ts:631-639`。
2. 新来源在手时禁止回退旧 JD：`durable-jd-evaluation.ts:173-228`。
3. 门禁措辞修正：来源已在手但评估未完成 ≠ "读不出"。
4. 空/过短/纯链接/图片分别正确提示。

F-07（**先测量后修**）：
1. 干净缓存 + 生产构建精确复现 35K–50K·14薪 塌缩，确认是旧产物/HMR 缓存还是正则 fallback。
2. 确认后再改 `salary-extraction.ts`；区间、币种、周期、发薪月数、奖金、试用期分别提取，未知不臆造。

回归：`jd-image-routing.test.ts` 增"粘贴新 JD＋已存旧 JD"；薪资解析参数化用例。

## 4. Wave 2 — 面试状态机

### 4.1 F-05 答案错绑/丢失/评分缺失（Q10=A 上限）

1. **先控制实验证根因**：requestId 复用 vs finish 分支缺陷，各自隔离验证，不猜。
2. 绑定层修复为限：
   - 答案↔题目绑定不变量（pendingAnswer/currentFollowups 不得并存错挂）；
   - finish 分支必须先评分再保存（`interview-analysis-service.ts:620-661`）；
   - requestId 冲突防护（若实验证实）。
3. **止损线**：若证据要求重写 guided-session-state 状态机，停手向用户汇报，带证据与重写提案。
4. 关闭条件：**真实模型连续 10 主问题**全链通过（预算第 1 次），每题答案/评分/rubric/反馈/当前题一致；刷新/重登/暂停恢复不重复不丢失；最终复盘可生成。

回归：`interview-session-checkpoint.test.ts` 覆盖连续多题、两轮追问、更正、刷新、finish、requestId 冲突。

## 5. Wave 3 — Offer 决策链

### 5.1 F-08 报告 ID 命名空间

`server-runner.ts:333-349`：通用"报告 #N"正则区分 JD reportNum 与 Offer report ID；错误 ID 返回可理解错误，不 failed Run。
回归：JD/Offer 报告号并存路由测试。

### 5.2 F-09 工具成功但交付失败

1. 验证当前树已有的 query/source-bound 未提交修补（基线已固化，可独立评估）。
2. `task-contract.ts` Offer 合同：读取/策略/HR 工具成功后产物必须进入最终回复/卡片；门禁用"读不出 Offer"覆盖模型正文的路径修正。
3. 组合请求（策略+HR 问询同 Run）验收。

回归：`task-operation-runtime.test.ts:126-147` + 组合工具成功交付测试。

### 5.3 F-10 面试统计窗口

`analytics-snapshot.ts:59-65,108-113`：已安排面试独立未来窗口 `[now, now+7d]`；其他阶段事件仍 asOf 截止。
回归：`fix20-analytics.test.ts`、`analytics-weekly-report.postgres.test.ts` + 跨 owner/时区/边界。

### 5.4 F-12 薪资云端持久化（Q12=A）

> 执行注记（D6）：与 F-15 同文件合并为 C10，整体在 W4 执行（F-12 无下游依赖，移后无损）。

1. 服务端权威：加载时服务端值覆盖本地缓存预填（`settings-profile-sync.ts:38-56`）。
2. 800ms 去抖期间 beforeunload/visibilitychange 强制 flush。
3. 读回校验扩至薪资字段。

回归：fake timer 800ms；服务端 0/0 冲突；新会话/新浏览器预填 25/30。

### 5.5 F-13 申请关联 JD

`report/save/route.ts:58-89`：单 PG 事务包 JD 插入→返回 ID 传 trackApplication→报告保存；失败整体回滚；删除/重建约束。事务复用 `withApplicationTransaction` 可注入 transactionClient 模式（data-repositories.ts:1444-1460），reports/jds repository 按此模式扩展注入支持。
**纳入 reportNum 碰撞修复（D2 批准）**：:45 `Date.now() % 100000` 每 100 秒循环撞号覆盖报告 → 改用户内 `MAX(report_num)+1`，事务内分配（复用 applications num 模式 :1507，FOR UPDATE 串行化）。
回归：Postgres 集成断言 `applications.jd_id === jds.id` + **编号碰撞回归用例**。

## 6. Wave 4 — 体验与可诊断性

### 6.1 F-14 扫描来源诊断

`discover/page.tsx` + `scan-data.ts`：历史卡可展开，展开时按需请求 `/api/scan/status?scanId=...`，展示 attempted/parsed/matched/inserted/error/duration；不再转换为 `companies: []` 丢错误。
回归：`fix13-scan-scope.postgres.test.ts` + 新增 `discovery-source-diagnostics.test.tsx`。

### 6.2 F-15 设置页可访问标签

> 执行注记（D6）：与 F-12 合并为 C10（同 settings/page.tsx），W4 执行。

`settings/page.tsx:483-561`：统一 `useId()+htmlFor`。
回归：`fix22-settings-ui.test.tsx` 加 `getByLabelText`；保留 compare/tracker 标签回归（原报告对这两项判断已撤回，不重复修）。

## 7. 最终验收

1. 生产构建（F-11 修复后）起服务，**新建 owner** 从注册→建档→JD→面试 10 题→Offer 决策包连续跑通（预算第 2 次真实模型全链）。
2. 数据审计：无非法 Offer、无字段清空、无 JD/申请断链、面试统计一致。
3. 健康评分按相同覆盖口径重算，记录 delta（基线 61/100，Functional 20/100）。
4. F-01–F-16 全部 green 证据齐备，首败证据未被覆盖。

## 8. 验证门禁（每问题关闭必须全过）

> 适用性注记：C00（基线固化）与 C13（验收证据）无产品行为变更，真实浏览器/PG 读回门禁按适用性豁免（C00 跑 tsc+定向测试，C13 本身即全链浏览器+PG 审计）；F-01–F-16 各 change 六道门禁不打折。

1. 定向单元/集成测试通过
2. 真实浏览器操作通过
3. API 状态码与响应体正确
4. PostgreSQL 独立读回正确
5. 无新增 lint/type error
6. 首败证据保留，green 证据另存

命令：`npx tsc --noEmit` / `npx eslint src` / `npx vitest run <targeted>` / `npm run build:worker` / `npm run build:production` / `npx e2e run --config .private/qa-pm-lifecycle-20261127/e2e.config.ts <targeted> --trace on`

## 9. 执行节奏与汇报

- 按 Wave 推进：Wave 内全修完→批量验证→一次汇报→用户确认该 Wave commit 分组→下一 Wave。
- 例外：F-11、F-01 单独先汇报（决定后续可跑性）。
- 基线提交清单（附录 A）先给用户过目。
- 用户"继续"= 连续执行到下一个汇报点。

## 10. 约束与陷阱（继承 handoff §9）

- 不碰主库 5432，只用 45441；环境恢复按 handoff §6。
- 不读/不漏 credentials/runtime secret；不落盘到文档/截图/日志。`.scratch/` 内 prod-deploy-key 私钥同样禁止 stage/输出/迁移时泄露（迁出归档仅移动，不读内容）。
- 不做破坏性 git 操作；commit/push 需用户确认分组。
- dev 通过不算生产通过；生产构建修复前不用生产包做回归结论。
- Google Fonts ORB、SerpAPI npm 404、Baidu Map 缺 key 是环境噪声，不算修复成果。
- HR 站内信、外部自动投递、接受 Offer/入职实体为 unsupported/external，不伪造成功。
- F-05 止损线（Q10）：需重写状态机即停手汇报。

## 附录 A — 基线提交分组清单（代理核实，待用户确认后执行）

总量：79 修改 + 102 未跟踪；src 产品修改 54 个（+2321/−186），测试修改 24 个。
复核确认：package.json、package-lock.json、next.config.ts、scripts/ 均无未提交修改；根目录仅 .gitignore 有修改。

**安全警示**：`.scratch/`（约 70 项）**未被 .gitignore 覆盖**，内含部署脚本、e2e 证据、**prod-deploy-key 私钥**。全部不入库；chore 提交中追加 `/.scratch/` 忽略规则；任何情况下不 stage、不输出私钥内容。`.private/` 已被 .gitignore:134 覆盖（check-ignore 验证）。

**应入库的未跟踪文件（32 个）**：新测试 14、新源码 15（offer-decision/correction 工具+服务、base-draft 工具+服务、application-entities、get-scan-status、offer-report-model-context）、新文档 3（QA 计划/报告/交接）。

**跨域文件处理**：server-runner.ts、task-routing、run-admission、tools/index 跨 offer+resume+interview，hunk 交织互相引用，不做 `git add -p`，整文件归 runtime 组；新工具文件先提交保证 import 可解析。

### 六提交提案（按序）

| # | commit message | 范围 |
|---|---|---|
| 1 | `feat(offer): 新增 offer 决策/纠正工具链与评估域增强` | offer 新工具+服务 6、offer 域修改 7、compare/page.tsx |
| 2 | `feat(resume): base-draft 读写修订应用工具链与 ATS/实体服务` | resume 新工具+服务 9、ATS/cv/实体修改 6 |
| 3 | `feat(agent-runtime): 准入/合同/编排与工具治理修补 [unverified]` | runtime 22 + intent 5 + types/data-repositories/tool-display-names/surface-projection |
| 4 | `feat(domains): interview/JD/scan 修补与 agent UI 卡片` | interview/JD/scan 9 + UI 3 + get-scan-status |
| 5 | `test: 同步回归测试并新增 14 个覆盖用例` | 24 修改 + 14 新测试 |
| 6 | `chore/docs: 忽略 agent 产物与 scratch，归档 QA 计划/报告/交接` | .gitignore（含新增 /.scratch/）+ 5 文档（QA 计划/报告/交接/修复方案/changes 拆解） |

注：中间提交不保证独立可编译（如 AgentDomainCards 依赖新 offer 类型），基线只验证终态整体（tsc + 定向测试）；基线是 checkpoint 不是 bisect 目标，后续每个 Wave 的修复提交独立绿灯。若要求每提交可编译，可合并 3+4（默认不合并）。

## 附录 B — 环境恢复命令

见 handoff §6（PG 45441 → Docker/Redis → build:worker → dev/worker/chrome/preflight）。
生产构建在 F-11 关闭后方可用。

## Engineering Review Record（plan-eng-review，2026-11-28，降级模式：gstack 基础设施未安装）

Target: 本方案文件。技术栈锚点：Next 16.4.6 / React 19.2.4 / vitest 4.1.6 / e2e 0.19.0 / playwright 1.60.0（pin 后）。

### Scope record（D1 已答）

feature answers: 无削减，F-01–F-16 全保留（Q1–Q13 已批准）；structure: A（Original arrangement，D1 答复）；accepted scope: 原五 Wave 结构不变；pending remedies: R1（reportNum 碰撞）、R2（F-01 写入机制）、R3（F-02 切换机制）。

### Scope Challenge 发现

- SC-1 [P2] (confidence: 9/10) src/app/api/report/save/route.ts:45 — `const reportNum = Date.now() % 100000;` 每 100 秒循环，相隔 100 秒保存的两份报告编号碰撞，reports.upsert 覆盖无关报告。处置：R1 待决。
- SC-2（事实更正，直接应用）F-01 代码落点修正：真实破坏性写入在 offer-agent-service.ts:130-133（无 offerId 时 snapshotToRow→offers.upsert）+ data-repositories.ts:2056-2063 全字段 UPDATE；291-295 是纯快照解析。compare 层病灶 :217-224 `Object.hasOwn` 键存在即覆盖（null 也覆盖）。
- SC-3（复用裁定，无需决策）F-06/F-16 校验复用 ApplicationInputError/applicationInteger 模式，手写严格 schema，**不加 zod（未安装）**；F-13 事务复用 withApplicationTransaction 可注入 transactionClient 模式（data-repositories.ts:1444-1460）；F-02 复用现有 pause/cancel/resume 端点。

### Decision ledger

#### R1: reportNum 碰撞是否纳入本轮 F-13 修复
Finding: SC-1, P2, 9/10, src/app/api/report/save/route.ts:45, eng-review
Plan baseline: F-13 单事务包 JD→申请→报告（Q13 已批准）；reportNum 生成不在原方案内
Runtime evidence: `const reportNum = Date.now() % 100000;`（:45，已读）；reports.upsert 按 report_num 匹配（:47-56）
Comparison grid:
| 选择 | 当前 | A 纳入 | B 延后 |
|---|---|---|---|
| reportNum 生成 | Date.now()%100000 碰撞 | 用户内 MAX(report_num)+1，F-13 事务内分配 | 不变 |
| F-13 事务 | Q13 已批准 | 不变，含编号分配 | 不变 |
| 碰撞回归测试 | 无 | 新增 PG 集成用例 | 无 |
Question D2:
D2 — reportNum 碰撞修复纳入本轮还是延后？
Project/branch/task: zhiyuan / fix/agent-runtime-reliability / F-13 申请关联 JD 修复。
ELI10: 报告编号用"当前毫秒时间戳除以 10 万取余"生成，每 100 秒转一圈。两份报告隔 100 秒保存就撞号，后一份直接覆盖前一份。修 F-13 时正好重写这个文件的保存事务，顺手把编号改成"查当前用户最大编号+1"（申请编号已经这么做，data-repositories.ts:1507），成本极低。
Stakes if we pick wrong: 延后则已知数据覆盖漏洞继续存在，用户丢报告；纳入则 F-13 diff 略大。
Recommendation: A because 同一文件同一事务内顺手修，复用 applications 的 MAX+1 既有模式，边际成本约 10 分钟。
Completeness: A=9/10, B=3/10
Pros / cons:
A) 纳入 F-13 (recommended)
  ✅ 消除已证实的报告覆盖漏洞，编号分配与 JD/申请写入同事务，原子性免费获得
  ✅ 复用 applications num 的 MAX+1 模式（data-repositories.ts:1507），无新发明
  ❌ F-13 范围略扩，需补一个碰撞回归用例（human: ~1h / CC: ~10min）
B) 延后记 TODO
  ✅ F-13 diff 保持最小，严格贴合原批准范围
  ❌ 已知数据覆盖漏洞留到未来，且未来修复要再动一次同一文件（human: 0 / CC: 0，债务留存）
Net: 边际成本极低的顺手修 vs 范围纯洁性。
Header: reportNum 碰撞
Options:
A) 纳入 F-13 (recommended) — 编号改用户内 MAX+1，事务内分配，补碰撞回归
B) 延后记 TODO — 本轮不动，写入 TODOS.md

State: approved
Actual answer: A（D2 答复，2026-11-28）
Accepted scope: F-13 事务内 reportNum 改用户内 MAX(report_num)+1 分配；新增碰撞回归 PG 集成用例；其余 F-13 范围不变
History: 无

### Section 1 — Architecture 发现

- AR-1 [P1] (confidence: 9/10) src/lib/server/offer-agent-service.ts:130-133 — 评估无 offerId 时 `snapshotToRow → offers.upsert`，配合 data-repositories.ts:2056-2063 全字段 UPDATE 构成 F-01 主病灶；但 offerReports.insert（:2131）依赖 offer 行回写 latest_report_id，纯只读会断链。处置：R2 待决。
- AR-2 [P1] (confidence: 9/10) src/app/api/agent/runs/route.ts:151-156 — defer_switch 返 202+旧 Run，POST 路径不会创建新 Run；F-02"确认后创建新 Run"需要显式机械（pause→重 POST，或准入新开关）。处置：R3 待决。
- AR-3（实现指引，无需决策）F-02 面试答案硬规则落点在准入层：activeRun 为面试且 waiting_user 时，输入一律按 continue_current_run 吸收，不进 taskType 比较（run-admission.ts:282 之前插入判定）。
- AR-4（策略澄清，引用 Q3 批准，无需决策）非破坏合并只约束 upsert（公司+岗位匹配路径）；PUT by-id 是用户显式编辑，保留全量覆盖语义。合并判定必须在 offerValues 缺省值填充（:2151-2181）之前做，否则 null 已被 ?? 默认值替换。
- AR-5 [P2] (confidence: 9/10) src/lib/server/offer-agent-service.ts:364,367 — parseOfferText 薪月正则 `(1[2-6])` 只认 12–16 薪，17–24 薪静默落回 12，与 F-06 批准的 1–24 边界矛盾。处置：并入 F-01 快照忠实性修复（已批准契约的必要证明，不另问）。

#### R2: F-01 评估写入机制细化（Q3 的具体化）
Finding: AR-1, P1, 9/10, src/lib/server/offer-agent-service.ts:130-133, eng-review
Plan baseline: Q3=A"评估路径完全只读；手动 upsert 非破坏合并"（已批准）
Runtime evidence: evaluateOfferForAgent :130-133 无 offerId 即 upsert；offerReports.insert :2131 回写 offers.latest_report_id；resolveOfferSnapshot :265-298 为纯函数
Reopen reason: 具体代码证据表明"完全只读"与"文本评估自动建档+报告关联"结构性冲突；验收原文"只读评估不得执行破坏性更新"针对的是破坏性更新，未禁止新建。需用户裁定细化。
Comparison grid:
| 选择 | 当前 | A insert-only | B 严格只读 |
|---|---|---|---|
| 评估对已有 offer | 全字段覆盖 | 只读，绝不 UPDATE | 只读 |
| 评估无匹配 offer | upsert（含覆盖） | INSERT 新建，不触碰他行 | 不建，报告 offer_id=null |
| 报告↔offer 关联 | 有 | 保持 | 断链，需改 compare/analytics/reconcile |
| 手动 POST upsert | 全字段覆盖 | 非破坏合并（只填 null） | 非破坏合并 |
| PUT by-id | 全量覆盖 | 不变（显式编辑） | 不变 |
| compare null 覆盖 | Object.hasOwn 即覆盖 | 改非 null 才覆盖 | 同 |
Question D3:
D3 — F-01 评估写入机制：insert-only 还是严格只读？
Project/branch/task: zhiyuan / fix/agent-runtime-reliability / F-01 P0 数据保护。
ELI10: 现在 Agent 评估一份文本 Offer 时，会顺手把解析结果写进 offers 表，解析不出的字段就用 null/默认值把用户手填的数据冲掉——这就是 P0。修法有两种：A 是"只建不改"：库里已有这家公司的 Offer 就只读不动，没有才新建一条，绝不 UPDATE 已有行；B 是"评估一个字都不写"：报告可以没有 offer 关联，但比较页、统计、报告 reconciliation 都要跟着改来容忍无关联报告。
Stakes if we pick wrong: A 若实现成"匹配后仍 UPDATE"则 P0 复发；B 改动面波及 compare/analytics/reconcile 多处，回归风险大且丢自动建档体验。
Recommendation: A because 验收"评估前后原始字段完全一致"对已有数据成立，新建不属破坏性更新，报告关联与自动建档体验完整保留，改动面最小。
Completeness: A=9/10, B=6/10
Pros / cons:
A) insert-only 评估 (recommended)
  ✅ 已有 offer 字段零触碰，直接满足 F-01 验收；新建路径保留文本评估自动建档
  ✅ 报告关联（latest_report_id）、compare、reconcile 全部不用动，blast radius 最小（human: ~2h / CC: ~20min）
  ❌ "评估只读"语义带一个例外（无匹配时 INSERT），需在代码注释与测试中明示边界
B) 严格只读评估
  ✅ 语义最纯：评估路径零写入，审计最简单
  ❌ 报告 offer_id=null 断链，compare/analytics/reconcile 需连锁修改，文本评估不再自动建档（human: ~1d / CC: ~1.5h）
Net: 数据保护强度相同， traded off 语义纯洁性 vs 改动面与体验保留。
Header: F-01 写入机制
Options:
A) insert-only 评估 (recommended) — 已有只读、无匹配才 INSERT、手动 upsert 非破坏合并、compare 非 null 才覆盖
B) 严格只读评估 — 评估零写入，报告可无 offer 关联，连锁改 compare/analytics/reconcile

State: approved
Actual answer: A（D3 答复，2026-11-28）
Accepted scope: 评估 insert-only（已有 offer 只读绝不 UPDATE；无匹配才 INSERT）；手动 POST upsert 非破坏合并（offerValues 缺省填充前判定）；PUT by-id 保留全量覆盖；compare 改非 null 才覆盖；parseOfferText 薪月正则扩至 1–24（AR-5）；补 insert-only 边界测试
History: Q3 原文"评估路径完全只读"（2026-11-28 grill 批准）；因 :130-133/:2131 代码证据细化重开 → D3 批准 insert-only

#### R3: F-02 切换确认后的新 Run 创建机械
Finding: AR-2, P1, 9/10, src/app/api/agent/runs/route.ts:151-156, eng-review
Plan baseline: Q2=B 切换确认卡 + 面试答案硬规则（已批准）；创建机械未指定
Runtime evidence: defer_switch 返 202+旧 Run（:151-156）；activeRun 排除 paused（:94，已读）；pause/cancel/resume 端点存在；requestId 幂等重放（:80-86）
Comparison grid:
| 选择 | 当前 | A pause→重POST | B 准入原子切换 |
|---|---|---|---|
| 确认后创建路径 | 无（202 卡住） | 前端 pause 旧 Run→重 POST，准入自然放行 | body.confirmSwitch→准入新 kind→runtime 原子 pause+create |
| 准入逻辑改动 | — | 零（仅面试硬规则 AR-3） | 新 kind + 分支 |
| 原子性 | — | 非原子（pause 成功/create 失败→旧 Run 停 paused，可 resume） | 原子 |
| 回归面 | — | 现有端点组合 | 准入+runtime 新表面 |
Question D4:
D4 — F-02 切换机械：前端 pause→重POST 还是后端原子切换？
Project/branch/task: zhiyuan / fix/agent-runtime-reliability / F-02 waiting_user 409。
ELI10: 用户在 Agent 等回答时发了个新任务，现在服务端默默拒绝（409/202），界面卡住。已批准要弹确认卡。确认后怎么开新任务？A：前端先调已有的"暂停"接口把旧任务挂起，再正常发新任务——准入代码一行不改（已核实 paused 不算活跃，暂停后自然放行）。B：给准入加个"确认切换"开关，后端一次性暂停+创建，原子但要在本就脆弱的准入逻辑上开新表面。
Stakes if we pick wrong: A 的失败窗口（暂停后创建失败）用户可见可恢复；B 若准入新分支有 bug，会波及所有任务类型的准入判定。
Recommendation: A because 准入已有 +53 行未验证修补，不再叠加新表面；pause/resume 端点已存在且 paused 排除已核实；失败可恢复且可见，符合 boring-by-default。
Completeness: A=8/10, B=9/10
Pros / cons:
A) pause→重POST (recommended)
  ✅ 准入零改动（除已批准的面试硬规则），复用现有 pause/resume 端点与 requestId 幂等重放
  ✅ 失败窗口可见可恢复：create 失败旧 Run 停 paused，用户可 resume，不丢数据（human: ~3h / CC: ~25min）
  ❌ 非原子：两次请求之间存在中间态，需前端错误回填覆盖"暂停成功但创建失败"场景
B) 准入原子切换
  ✅ 单请求原子完成暂停+创建，无中间态，语义最干净
  ❌ 准入新增 kind 与分支，回归面覆盖所有 taskType；与 F-02 本身的准入修复叠加，定位复杂度上升（human: ~6h / CC: ~50min）
Net: 原子性 vs 准入表面稳定；失败可恢复时前者溢价不高。
Header: F-02 切换机械
Options:
A) pause→重POST (recommended) — 前端编排现有端点，准入零改动，补中间态错误回填
B) 准入原子切换 — confirmSwitch 新 kind，runtime 原子 pause+create

State: approved
Actual answer: A（D4 答复，2026-11-28）
Accepted scope: 前端编排 pause→重POST（准入零改动，除 AR-3 面试硬规则）；补"暂停成功但创建失败"中间态错误回填与测试；复用 requestId 幂等重放
History: 无

### Section 2 — Code Quality 发现

- CQ-1（同 AR-4，R2 已覆盖）合并判定先于 offerValues 缺省填充。
- CQ-2 [P2] (confidence: 9/10) src/lib/settings-profile-sync.ts:31,53 — `num(s.salaryMinK, prev.salaryMinK)` 接受服务端 0 覆盖本地有效值；读回校验只查 fullName/location。处置：并入已批准的 F-12/Q12 范围——服务端非零权威；服务端 0 且本地非零 → 触发重同步而非覆盖；读回扩至 salaryMinK/salaryMaxK。已批准契约的必要证明，不另问。
- CQ-3（共享代码裁定，无需决策）Offer 严格校验器有两个已核实第一方调用方：offers/route.ts:26-34 与 offers/[id]/route.ts:40-50 → 单一共享校验模块（扩展 offer-persistence-verifier.ts 或新 offer-input-validation.ts），两路由共用。属已批准 F-06/F-16 的常规实现机械。
- CQ-4 [P2] (confidence: 6/10, medium confidence, verify this is actually an issue) src/lib/analytics-snapshot.ts:111-113 — weekly() 的 interviewsScheduled 若一律改未来窗口，会在历史周桶里填入未来面试数。实现指引：未来窗口 [now,now+7d] 用于当前快照统计；历史 weekly 桶保留 inPeriod 语义。实现时对照 fix20-analytics.test.ts:122-129 既有断言核实。

### Section 3 — Test review

框架：vitest 4.1.6（package.json:15）+ e2e 0.19.0 runner；AGENTS.md 无 Testing 节，自动检测 node/vitest。

```
CODE PATHS                                              USER FLOWS
[+] offer-agent-service.ts                              [+] Offer 评估保数据
  ├── evaluateOfferForAgent :117-159                      ├── [GAP→R2] 已有 offer 评估后字段不变 [→E2E]
  │   ├── [GAP→R2] insert-only：已有只读/无匹配 INSERT    ├── [GAP→R2] 文本评估自动建档+报告关联
  │   └── [★★★ TESTED] 比较路径零 upsert                └── [GAP→R2] compare 页 null 不覆盖
  │        lifecycle-offer-comparison.regression:43,133 [+] 任务切换
  ├── parseOfferText :363-392                             ├── [GAP→R3] 确认卡→pause→新 Run [→E2E]
  │   └── [GAP→AR-5] 17–24 薪解析                        ├── [GAP→R3] pause 成功 create 失败→可 resume
  └── offers.upsert :2049-2076                            └── [GAP→Q2] 面试答案永不触发切换
      └── [GAP→R2] 合并在缺省填充前                  [+] 面试 10 题
[+] run-admission.ts :265-307                             ├── [GAP→handoff] 连续 10 题+评分+复盘 [→E2E][→EVAL]
  ├── [★★ TESTED] clarify/同 task 续跑                 ├── [GAP→handoff] 刷新/重登/暂停恢复
  │    agent-run-admission.test.ts:275-286                └── [GAP→handoff] requestId 冲突不恢复旧结果
  └── [GAP→AR-3] 面试 waiting_user 吸收硬规则      [+] 报告保存
[+] interview-analysis-service.ts :615-661                ├── [GAP→R1] 编号碰撞不覆盖 [→PG集成]
  ├── [GAP→handoff] finish 先评分再保存 :644-654          └── [GAP→Q13] 事务回滚无半写入
  └── [GAP→handoff] turnFingerprint 缓存恢复 :625-630 [+] 设置薪资
[+] report/save/route.ts :45-89                           ├── [GAP→Q12] 800ms 去抖刷新不丢（fake timer）
  ├── [GAP→R1] reportNum MAX+1                            └── [GAP→Q12] 新浏览器预填 25/30 [→E2E]
  └── [GAP→Q13] 单事务 jd_id 关联                    [+] 扫描诊断/可访问性
[+] offers/route.ts + [id]/route.ts                       ├── [GAP→handoff] 历史卡展开按需诊断 [→E2E]
  └── [GAP→Q4] 参数化非法值/未知字段 400 零写入           └── [GAP→handoff] getByLabelText 全输入
[+] analytics-snapshot.ts :59-65,111-113
  └── [★★ TESTED→扩展] 未来窗口 fix20/analytics-weekly

COVERAGE: 既有 ★★★:1 ★★:2 | GAPS: 17（全部映射到已批准契约 R1–R3/Q2/Q4/Q12/Q13/handoff）
[→E2E]: 6 | [→EVAL]: F-04/F-09 合同/提示变更后跑 eval:agent-runtime + agent-production-chain-regressions.eval
```

新增测试均为已批准行为的必要证明（Decision procedure 规则 2），无新的可选深度选择，本节无 D 问题。
真实模型预算：Q6 已批准 2 次全链（F-05 后 10 题 1 次 + 最终新 owner 1 次）。

**Test Plan Artifact（QA 面向；gstack-slug 助手缺失，辅助路径不可用，此处呈现为 not persisted）**
- 受影响页面/路由：/compare、/settings、/discover、/analytics、Agent 聊天、/api/offers、/api/report/save、/api/agent/runs*
- 关键交互：Offer 评估前后字段一致；切换确认卡全流程；面试 10 题连续；报告保存三关联；薪资跨浏览器
- 边界：-1/0/超大薪资、camelCase 未知键、17–24 薪、100 秒间隔报告编号、未来 7 日面试窗口、去抖期刷新
- 关键路径：新 owner 注册→建档→JD→面试→Offer 决策（生产构建）
- Pending Decisions: none

### Section 4 — Performance review

No issues found.（offers.list 按用户有界；F-14 展开按需请求；窗口过滤 O(n) 无新增热路径。）

### Outside Voice

Preflight：gstack bin/claude-bin.ts 不存在 → CODEX_MODE: not_installed。Native fallback 需要 TaskOutput 能力，本 host 工具集无 TaskOutput → unavailable path。
**Outside voice unavailable. Continuing to planning decisions and Approval readiness.**
outside_status: unavailable（provider=claude-code 未执行；native fallback 能力缺失）。review-log 持久化助手缺失 → 记录字段呈现为 not persisted：
`{"skill":"codex-plan-review","status":"unavailable","source":"none","outside_provider":"claude-code","outside_status":"unavailable","phase":"plan-review","commit":"7320146"}`

### NOT in scope

- 历史损坏数据修复：本轮只保合成 QA 数据，最终验收用新 owner；生产数据迁移另议。
- `.private` 整体迁出+改 50 处引用：Q7 已否。
- `next build --webpack` 回退：Q7 已否（与生产管线分叉）。
- guided-session-state 状态机重写：Q10 止损线，需证据+用户批准。
- zod 等新校验依赖：SC-3 复用裁定。
- HR 站内信/外部投递/接受 Offer 实体：unsupported/external（handoff §9）。

### What already exists（复用清单）

- withApplicationTransaction + transactionClient 注入模式（data-repositories.ts:1444-1460）→ F-13。
- applications num MAX+1 + FOR UPDATE（:1500-1507）→ reportNum。
- ApplicationInputError/applicationInteger（application-validation.ts）→ F-06/F-16 手写严格校验。
- pause/cancel/resume 端点 + activeRun 排除 paused（runs/route.ts:94）+ requestId 幂等重放（:80-86）→ F-02。
- tool-governance Gate/写域/allowlist → F-03。
- lifecycle-offer-comparison.regression.test.ts:43,133（比较路径零 upsert 断言）→ F-01 测试基线。

### Failure modes（新路径 × 生产故障）

| 路径 | 现实故障 | 覆盖 | 用户可见性 |
|---|---|---|---|
| F-01 insert-only | 并发双评估竞争 INSERT | withOfferTransaction 用户级串行（既有）+ 边界测试 | 重复行可见可删 |
| F-01 解析缺失 | 新 offer 字段 unknown | 快照忠实性测试 | 可见可编辑，非静默 |
| F-02 pause→create | create 失败留 paused | R3 中间态测试+错误回填 | 可见可 resume |
| F-13 事务 | 中途失败半写入 | 回滚集成测试 | 明确 500，无半数据 |
| reportNum MAX+1 | 并发撞号 | FOR UPDATE 串行+碰撞测试 | 无覆盖 |
| F-12 unload flush | beforeunload fetch 被取消 | 实现用 keepalive:true + visibilitychange；fake timer+真实刷新测试 | 失败有错误提示 |

Critical gaps: 0（每个故障模式均有测试或错误处理，无静默失败）。

### Worktree parallelization strategy

Sequential implementation, no parallelization opportunity.（各 Wave 共享 agent runtime 与 data-repositories 模块，依赖串行；W4 理论上可并行但与 Q5 汇报节奏冲突，保持单线。）

## Implementation Tasks

Synthesized from this review's findings. Each task derives from a specific finding above.

- [ ] **T1 (P1, human: ~2h / CC: ~20min)** — git 基线 — 按附录 A 六组提交基线（用户确认后）
  - Surfaced by: Q1/Q9 + SC-1 安全警示（.scratch 私钥）
  - Files: .gitignore、54 产品文件、24 测试、32 新文件、3 文档
  - Verify: npx tsc --noEmit + 定向 vitest 终态绿灯
- [ ] **T2 (P1, human: ~3h / CC: ~30min)** — 构建 — F-11 迁 .scratch + 归档 .private 深目录
  - Surfaced by: handoff F-11 + Q7
  - Files: .scratch/、.private/ 历史子目录（只移动/打包，不读私钥）
  - Verify: npm run build:production 连续两次
- [ ] **T3 (P1, human: ~30min / CC: ~5min)** — 依赖 — playwright pin 1.60.0 + openai-compatible 3.0.96 devDep
  - Surfaced by: Q8 + 1243/1223 实测配套校正
  - Files: package.json、package-lock.json
  - Verify: npm install 后 e2e harness smoke + Chromium 1223 配套
- [ ] **T4 (P0, human: ~4h / CC: ~40min)** — offer — F-01 insert-only + 非破坏合并 + compare 非 null 门 + 薪月正则 1–24
  - Surfaced by: AR-1/AR-5/R2（D3）
  - Files: src/lib/server/offer-agent-service.ts、src/lib/data-repositories.ts、src/app/compare/page.tsx、src/lib/offer-conditions.ts
  - Verify: 新增 insert-only/合并/compare 测试 + 真实浏览器 + PG 读回
- [ ] **T5 (P1, human: ~3h / CC: ~25min)** — offer API — F-06/F-16 共享严格校验器 + 边界
  - Surfaced by: Q4 + SC-3/CQ-3
  - Files: src/app/api/offers/route.ts、src/app/api/offers/[id]/route.ts、src/lib/offer-persistence-verifier.ts
  - Verify: 参数化非法值 400 零写入 + 前端调用方回归
- [ ] **T6 (P1, human: ~5h / CC: ~45min)** — agent 准入 — F-02 面试硬规则 + 确认卡 + pause→重POST + 中间态回填
  - Surfaced by: AR-2/AR-3/R3（D4）
  - Files: src/lib/agent/run-admission.ts、src/components/agent/AgentChat.tsx、src/components/agent/use-agent-conversation.tsx
  - Verify: admission 回归 + 切换/中间态/硬规则新用例 + 真实浏览器
- [ ] **T7 (P1, human: ~4h / CC: ~35min)** — 画像 — F-03 授权意图→Gate 触发边
  - Surfaced by: Q11 + handoff F-03
  - Files: src/lib/agent/task-operation.ts、src/lib/agent/tool-governance.ts、src/lib/server/profile-sop-service.ts
  - Verify: lifecycle-profile-tool-governance 增授权写入/读回/拒绝不写
- [ ] **T8 (P1, human: ~5h / CC: ~45min)** — JD — F-04 jd_text 强制注入 + 禁旧 JD 回退；F-07 先测量后修
  - Surfaced by: handoff F-04/F-07
  - Files: src/lib/agent/guided-session-state.ts、src/lib/agent/loop/server-runner.ts、src/lib/server/durable-jd-evaluation.ts、src/lib/server/salary-extraction.ts
  - Verify: 粘贴新 JD+旧 JD 回归 + 薪资参数化 + 干净构建复现记录
- [ ] **T9 (P1, human: ~1d / CC: ~2h)** — 面试 — F-05 控制实验证根因→绑定层修复（止损线 Q10）
  - Surfaced by: handoff F-05 + :644-654/:625-630 取证
  - Files: src/lib/server/interview-analysis-service.ts、src/lib/agent/guided-session-state.ts
  - Verify: checkpoint 回归 + 真实模型 10 题全链（预算 1/2）
- [ ] **T10 (P1, human: ~2h / CC: ~20min)** — 路由 — F-08 JD/Offer 报告号命名空间隔离
  - Surfaced by: handoff F-08
  - Files: src/lib/agent/loop/server-runner.ts:333-349
  - Verify: 并存路由测试 + 错误 ID 不 failed Run
- [ ] **T11 (P1, human: ~4h / CC: ~40min)** — 合同 — F-09 工具产物进入最终交付
  - Surfaced by: handoff F-09
  - Files: src/lib/agent/task-contract.ts、src/lib/agent/runtime/durable-orchestrator-engine.ts
  - Verify: task-operation-runtime 回归 + 组合工具交付 + eval:agent-runtime
- [ ] **T12 (P1, human: ~2h / CC: ~20min)** — 统计 — F-10 未来 7 日窗口（CQ-4 周桶语义核实）
  - Surfaced by: handoff F-10 + analytics-snapshot:111 取证
  - Files: src/lib/analytics-snapshot.ts、src/lib/server/analytics-service.ts
  - Verify: fix20 + analytics-weekly 回归 + 跨 owner/时区/边界
- [ ] **T13 (P2, human: ~3h / CC: ~25min)** — 设置 — F-12 服务端权威 + keepalive flush + 薪资读回
  - Surfaced by: CQ-2 + Q12
  - Files: src/app/settings/page.tsx、src/lib/settings-profile-sync.ts
  - Verify: fake timer + 服务端 0 冲突 + 新浏览器预填
- [ ] **T14 (P2, human: ~3h / CC: ~30min)** — 报告保存 — F-13 单事务 + reportNum MAX+1
  - Surfaced by: SC-1/R1（D2）+ Q13
  - Files: src/app/api/report/save/route.ts、src/lib/data-repositories.ts
  - Verify: PG 集成 jd_id 关联 + 碰撞回归 + 回滚
- [ ] **T15 (P2, human: ~3h / CC: ~25min)** — 扫描 — F-14 历史卡展开按需诊断
  - Surfaced by: handoff F-14
  - Files: src/app/discover/page.tsx、src/lib/scan-data.ts
  - Verify: fix13 回归 + discovery-source-diagnostics.test.tsx
- [ ] **T16 (P2, human: ~1h / CC: ~10min)** — 可访问性 — F-15 useId+htmlFor
  - Surfaced by: handoff F-15
  - Files: src/app/settings/page.tsx
  - Verify: fix22 getByLabelText + compare/tracker 标签回归保留
- [ ] **T17 (P1, human: ~4h / CC: ~1h)** — 验收 — 新 owner 生产构建全链 + 数据审计 + 健康分 delta
  - Surfaced by: handoff §10 + Q6（预算 2/2）
  - Files: .private/qa-pm-lifecycle-20261127/tests/（只增 green 证据）
  - Verify: 全链真实模型 + 审计无非法/清空/断链 + build:production

JSONL artifact：jq/gstack-slug 助手不可用 → not persisted（/autoplan 聚合缺位，任务清单以本节 markdown 为准）。

### Unresolved decisions that may bite you later

无。R1/R2/R3 均已批准，Q1–Q13 先前批准全部引用在案。

### Suppressed findings（confidence ≤4，附录审计用）

- （无低置信发现被压制；CQ-4 以 6/10 带 caveat 列于正文。）

### Approval readiness

Approval readiness: PASS — R1（D2=A）、R2（D3=A）、R3（D4=A）、scope（D1=A）；其余工作引用 Q1–Q13 精确批准。无 pending。

### Completion summary

- Step 0: Scope Challenge — scope accepted as-is（结构 A，无削减）
- Architecture Review: 5 issues found（AR-1–5；2 经 R2/R3 解决，2 实现指引，1 并入 F-01）
- Code Quality Review: 4 issues found（CQ-1–4；均映射已批准范围）
- Test Review: diagram produced, 17 gaps identified（全部为已批准契约的必要证明）
- Performance Review: 0 issues found
- NOT in scope: written
- What already exists: written
- TODOS.md updates: 0 items（reportNum 已纳入，无延后项）
- Failure modes: 0 critical gaps flagged
- Unresolved decisions: 0 in this review
- Outside voice: unavailable（claude-code CLI 缺失；native fallback 缺 TaskOutput 能力）
- Parallelization: 0 lanes, 17 sequential tasks
- Lake Score: 3/3 = 10/10 coverage choices answered（D2/D3/D4；D1 为 kind 选择排除）
- 降级说明：gstack 助手（review-log/decision-log/learnings-log/telemetry/slug）全部缺失，相关持久化呈现为 not persisted；审查本体与决议已持久化于本文件。

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | /plan-ceo-review | Scope & strategy | 0 | — | — |
| Outside Review | claude-code（未执行） | Independent 2nd opinion | 0 | unavailable | CLI 缺失 + native fallback 能力缺失 |
| Eng Review | /plan-eng-review | Architecture & tests (required) | 1 | ISSUES OPEN (PLAN, log not persisted) | 18 issues, 0 critical gaps（全部映射已批准任务） |
| Design Review | /plan-design-review | UI/UX gaps | 0 | — | — |
| DX Review | /plan-devex-review | Developer experience gaps | 0 | — | — |

**OUTSIDE COVERAGE:** provider=claude-code, phase=plan-review, completion=unavailable（gstack CLI 未安装；native fallback 需 TaskOutput，本 host 无此能力）, findings=0（无审查者完成）。
**VERDICT:** ENG REVIEW COMPLETE — 18 项发现全部映射到已批准任务（R1–R3 + Q1–Q13），无未决决策；按方案 Wave 0 开工已获用户批准链覆盖。
NO UNRESOLVED DECISIONS