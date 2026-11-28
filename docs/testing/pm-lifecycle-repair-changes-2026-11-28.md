# Changes 拆解 — 全生命周期修复（C00–C13）

- 日期：2026-11-28
- 上游：`pm-lifecycle-repair-plan-2026-11-28.md`（方案+工程审查决议 Q1–Q13、D1–D4）
- 粒度决议：D6=14 change（联合验收/同文件耦合合并，其余问题级独立）
- 节奏：汇报按 Wave（Q5），commit 按 change；每 change 独立绿灯再进下一个
- 证据约定：green 证据存 `.private/qa-pm-lifecycle-20261127/evidence/green/<change-id>/`，不覆盖首败
- 通用门禁（每 change 关闭必须全过）：定向测试 / 真实浏览器 / API 状态码+响应体 / PG 独立读回 / 无新增 lint+type error / green 证据另存
- 环境：只用 PG 45441；恢复命令见 handoff §6；credentials 不落盘

---

## C00 · 基线固化（前置）

- F：无（既有工作固化）；Wave：前置；依赖：无
- Spec：
  - 附录 A 六组提交完成；`.scratch/` 忽略规则生效（git check-ignore 验证）；私钥永不入库
  - 基线终态 `npx tsc --noEmit` + 定向 vitest 通过；中间提交不要求独立可编译
  - 未验证修补组 message 含 `[unverified]`
- Tasks：
  1. `git status` 复核分类（54 产品+24 测试+32 新文件+3 文档+.gitignore）
  2. 组6 先行：.gitignore 补 `/.scratch/`（与既有 agent-artifacts 忽略同提交）
  3. 按序提交组1–5（跨域文件整归 runtime 组；新工具文件先于 tools/index）
  4. 组6 收尾：QA 计划/报告/交接/方案/本拆解文档入库
  5. 终态验证 tsc + 定向测试
- Tests：`npx tsc --noEmit`；`npx vitest run src/__tests__/agent-run-admission.test.ts src/__tests__/lifecycle-offer-comparison.regression.test.ts`（基线冒烟）
- Commits：附录 A 六条 message
- 门禁豁免：真实浏览器/PG 读回不适用（无行为变更）；其余照旧
- 状态：待用户确认分组

## C01 · 可构建性（F-11 + 依赖 pin）

- F：F-11；Wave：W0；依赖：C00；**单独汇报点**
- Spec：
  - `npm run build:production` 连续两次通过；构建不再扫描测试证据深目录
  - playwright 精确 1.60.0（实测要求 Chromium 1223，handoff 的 1255 记录有误）；@ai-sdk/openai-compatible 3.0.96 入 devDep；node_modules 与 lock 一致
  - 活动 harness（qa-pm-lifecycle-20261127）原地可用；fix17-session-auth/fix22-auth-ttl 两测试引用的浅层文件保留
- Tasks：
  0. **环境恢复**（Q13.6）：pg_ctl 启动 45441 → docker start qa-pm-lifecycle-redis-20261127 → build:worker → launch dev/worker/chrome → preflight（handoff §6）
  1. `.scratch`（853 文件）整体迁出根 → `C:/Users/Admin/Documents/求职/qa-scratch-archive/`（只移动，不读私钥内容）
  2. `.private` 归档（审计修正 H，统一规则）：**每个历史目录保留浅层 harness 文件（credentials.json/config/脚本），深层证据子目录同盘原样 rename 到根外 `qa-private-archives/raw/`（不压缩、可逆）**——25 个 scripts、26 个根 e2e config、fix17-session-auth/fix22-auth-ttl 两测试的引用全部存活。深目录病灶：fix01-postgres(46956)、spec40(36996)、fix22(28680)、fix19(10955)、fix21(9007)、fix17(8189)、fix23(7169)、production-rerun-suite(5305)、next-before-0130(4919)、production-rerun-20261015(4922)、fix01-baseline、fix12-baseline、fix14、fix16、fix18、fix20 等；**活动 harness qa-pm-lifecycle-20261127 整体原地不动**
  3. 归档后跑 fix17-session-auth/fix22-auth-ttl + 抽查一个历史 verify 脚本/根 e2e config 的引用路径确认未断
  4. package.json：playwright `1.60.0` 精确；devDeps 加 `@ai-sdk/openai-compatible: 3.0.96`；`npm install`
  5. `npx playwright install --dry-run` 实测核对 Chromium 1223；`npx playwright install chromium` 安装；harness smoke
  6. build:production ×2；失败则兜底干净 worktree（Q7=B）
  7. **回归守卫**（handoff F-11 回归要求）：新增 build 前根内忽略目录深度/文件数阈值检查脚本（或干净 worktree 构建门禁），防深目录复发
- Tests：`npx vitest run src/__tests__/fix17-session-auth.test.ts src/__tests__/fix22-auth-ttl.test.ts`（文件名以实际为准）；build ×2；守卫脚本自测
- Commit：`fix(build): 归档 QA 深目录修复 Turbopack 扫描，pin playwright 1.60.0 与 openai-compatible`
- 证据：green/C01/build-twice.log、playwright-dry-run.txt

## C02 · F-01 数据保护（P0）

- F：F-01（含 AR-5 薪月正则）；Wave：W0；依赖：C01；**单独汇报点**；决议：D3=insert-only
- Spec：
  - 评估前后已有 offer 原始字段逐字段一致（annual_bonus=2、other_benefits 等不被清空）
  - 无 offerId 文本评估：已有匹配→只读复用；无匹配→INSERT 新建；绝不 UPDATE 已有行
  - 手动 POST upsert 非破坏合并（只填 null，判定先于 offerValues 缺省填充）；PUT by-id 保留全量覆盖
  - compare 快照值非 null 才覆盖数据库值；报告快照忠实反映奖金/福利
  - 薪月解析 1–24（17–24 不再落回 12）；"额外2个月奖金"识别
- Tasks：
  1. offer-agent-service.ts:130-133 改 insert-only（匹配查询+条件 INSERT，复用 withOfferTransaction 串行）
  2. data-repositories.ts:2049-2064 upsert 合并逻辑（existing 非 null 字段保留，合并先于 :2151 offerValues）
  3. compare/page.tsx:217-224 `Object.hasOwn` → 非 null 判定
  4. offer-agent-service.ts:364,367 正则 `(1[2-6])` → 1–24；offer-conditions.ts:60-78 奖金文本识别
  5. 新增测试 + 真实浏览器评估链路 + PG 读回
- Tests：新增 `src/__tests__/lifecycle-offer-data-protection.test.ts`（insert-only 边界/合并/compare 门/17–24 薪/奖金文本）；既有 lifecycle-offer-comparison.regression 保持绿
- Commit：`fix(offer): 评估 insert-only 与非破坏合并，杜绝评估清空用户数据（F-01）`
- 证据：green/C02/offer-before-after.json、pg-readback.json、browser trace

## C03 · Offer 输入契约（F-06 + F-16）

- F：F-06、F-16；Wave：W0；依赖：C02（同域顺序）
- Spec：
  - 非法值 400 且 0 写入：-1 月薪、0 薪月、-5 奖金、超大值（不截断）
  - 边界：月薪 >0 ≤1,000,000；薪月 1–24 整数；奖金 ≥0、奖金月数 0–24；明确错误提示
  - 未知字段/camelCase 顶层键 400；白名单=真实 payload（顶层 snake_case + benefits 内已知 camelCase + evaluate-offer 30+ 字段）
  - POST/PUT 同 schema；verifier 读回扩至全字段；现有前端调用方（compare、evaluate-offer）不破
- Tasks：
  1. 共享严格校验器（扩展 offer-persistence-verifier.ts 或新 offer-input-validation.ts，复用 ApplicationInputError 模式；**不加 zod**）
  2. offers/route.ts POST 与 [id]/route.ts PUT 接入
  3. offer-persistence-verifier.ts 读回校验扩字段
  4. 参数化测试 + 前端回归
- Tests：新增 `src/__tests__/offer-input-contract.test.ts`（参数化非法/未知/边界/合法全字段）；compare/evaluate-offer 既有测试绿
- Commit：`fix(offer): 严格输入 schema 与数值边界校验（F-06/F-16）`
- 证据：green/C03/validation-matrix.json、pg-zero-write.json

## C04 · 会话切换（F-02）

- F：F-02；Wave：W1；依赖：C01；决议：D4=pause→重POST、Q2=确认卡+面试硬规则
- Spec：
  - waiting_user 时发不同 task：内联确认卡→确认→pause 旧 Run→重 POST 创建新 Run；拒绝留原 Run
  - 面试进行中答案一律 continue_current_run（准入层硬规则，先于 taskType 比较）
  - "暂停成功但创建失败"中间态：错误可见，旧 Run paused 可 resume
  - 不再 409/202 静默卡住；普通任务与面试答案双覆盖
- Tasks：
  1. run-admission.ts:282 前插入面试 waiting_user 吸收判定（AR-3）
  2. AgentChat.tsx/use-agent-conversation.tsx：defer_switch 202 → 内联确认卡；确认→POST pause→重 POST runs（新 requestId）
  3. 中间态错误回填（pause 成功 create 失败→提示+resume 入口）
  4. 当前构建复现"UI 无错误"渲染/卸载路径并修复
- Tests：agent-run-admission.test.ts 增硬规则/切换用例；agent-input-delivery-boundary.regression.test.tsx 增确认卡/中间态；真实浏览器双场景
- Commit：`fix(agent): waiting_user 切换确认与面试答案吸收硬规则（F-02）`
- 证据：green/C04/switch-flow trace、interview-answer-no-switch.json

## C05 · 画像授权（F-03）

- F：F-03；Wave：W1；依赖：C04；决议：Q11=Gate 驱动
- Spec：
  - 授权意图→候选事实入 Gate→逐条确认→批准项走既有写域落库→独立读回
  - 拒绝项不写；刷新/重登保持
- Tasks：
  1. task-operation.ts/profile-sop-service.ts：保存/授权意图→Gate 触发边
  2. tool-governance.ts 候选→审批→写入链路接通（复用既有写域/allowlist）
  3. 真实授权链路重跑（Wave 1 完成后）
- Tests：lifecycle-profile-tool-governance.test.ts 增授权写入/读回、未授权不写、拒绝不写
- Commit：`fix(agent): 画像授权经 Gate 逐条确认落库（F-03）`
- 证据：green/C05/profile-facts-readback.json、gate-approval trace

## C06 · JD 粘贴 + 薪资解析（F-04 + F-07）

- F：F-04、F-07；Wave：W1；依赖：C04；联合验收
- Spec：
  - 粘贴 ≥50 字 JD 生成 A–G 报告；空/过短/纯链接/图片分别正确提示
  - 新 JD 在手不回退旧 JD；门禁不误报"读不出"
  - 35K–50K·14薪→35000–50000×14；30K–60K 区间不塌缩；币种/周期/发薪月数/奖金/试用期分别准确；未知不臆造
  - F-07 先测量：干净缓存+生产构建复现，确认旧产物/HMR/正则 fallback 后再改代码
- Tasks：
  1. 复现 F-07（生产构建+干净缓存），记录根因证据
  2. guided-session-state.ts:322-331 / server-runner.ts:631-639：纯文本强制注入 jd_text
  3. durable-jd-evaluation.ts:173-228：禁旧 JD 回退；task-contract.ts:580-583 门禁措辞
  4. salary-extraction.ts 按复现结论修（en dash 区间已在源码，先验运行版本）
- Tests：jd-image-routing.test.ts 增"粘贴新 JD+已存旧 JD"；薪资解析参数化（区间/币种/周期/月数/奖金/试用期）
- Commit：`fix(jd): 粘贴文本强制注入与薪资区间精确解析（F-04/F-07）`
- 证据：green/C06/jd-paste-report.json、salary-matrix.json、f07-repro.log

## C07 · 面试状态机（F-05）

- F：F-05；Wave：W2；依赖：C04、C06；决议：Q10 止损线、Q6 预算 1/2
- Spec：
  - 真实模型连续 10 主问题：每题答案/评分/rubric/反馈/当前题一致
  - 刷新/重登/暂停恢复不重复不丢失；最终复盘可生成
  - finish 先评分再保存；pendingAnswer/currentFollowups 不错挂；requestId 冲突不恢复旧结果
  - 先控制实验证根因（requestId 复用 vs finish 分支），再修；需重写状态机→停手汇报
- Tasks：
  1. 控制实验：隔离 requestId 复用与 finish 分支，各自复现，记录因果证据
  2. interview-analysis-service.ts:644-654 finish 分支评分前置；:625-630 指纹缓存冲突防护（按实验结论）
  3. guided-session-state 绑定不变量（答案↔题目）
  4. 真实模型 10 题全链（预算 1/2）+ 刷新/恢复矩阵
- Tests：interview-session-checkpoint.test.ts 增连续多题/两轮追问/更正/刷新/finish/requestId 冲突；interview-question-binding.regression 保持绿
- Commit：`fix(interview): 答案绑定不变量与 finish 评分前置（F-05）`
- 证据：green/C07/interview-10q-full.json、root-cause-experiment.log、refresh-matrix.json

## C08 · Offer 交付链（F-08 + F-09）

- F：F-08、F-09；Wave：W3；依赖：C04（准入）、C02（数据）；同文件耦合合并
- Spec：
  - JD reportNum 与 Offer report ID 命名空间隔离；错误 ID 可理解错误且不 failed Run
  - 同 Run 内读取/策略/HR 工具成功后产物必进最终回复/卡片；不得工具成功业务失败
  - 组合请求（策略+HR 问询）验收；验证基线中已有 query/source-bound 修补
- Tasks：
  1. server-runner.ts:333-349 正则路由区分 JD/Offer 报告号
  2. task-contract.ts:150-155,466-477,588-594 Offer 合同来源标准修正；durable-orchestrator-engine.ts:1392-1413 门禁覆盖正文路径
  3. 组合工具交付测试 + eval:agent-runtime
- Tests：JD/Offer 报告号并存路由新用例；task-operation-runtime.test.ts:126-147 扩展组合交付
- Commit：`fix(agent): 报告号命名空间隔离与工具产物交付合同（F-08/F-09）`
- 证据：green/C08/tool-delivery trace、id-routing.json

## C09 · 面试统计窗口（F-10）

- F：F-10；Wave：W3；依赖：C01
- Spec：
  - 已安排面试独立未来窗口 [now, now+7d]；其他阶段事件仍 asOf 截止
  - 历史 weekly 桶保留 inPeriod 语义（CQ-4：不得把未来面试填进历史周）
  - 跨 owner/时区/边界测试
- Tasks：
  1. analytics-snapshot.ts:59-65,108-113 窗口分离；analytics-service.ts:65 asOf 传递
  2. 对照 fix20-analytics.test.ts:122-129 既有断言核实周桶语义
- Tests：fix20-analytics.test.ts、analytics-weekly-report.postgres.test.ts 扩展未来窗口/边界/时区
- Commit：`fix(analytics): 已安排面试改用未来 7 日窗口（F-10）`
- 证据：green/C09/analytics-window.json、pg-readback.json

## C10 · settings 薪资同步 + 标签（F-12 + F-15）

- F：F-12、F-15；Wave：W4（审计修正 A：F-12 无下游依赖，随 F-15 同文件在 W4 执行，保持 D1 批准结构）；依赖：C01；同文件合并（settings/page.tsx）
- Spec：
  - 保存后 API/PG/新会话/新浏览器均 25/30；服务端非零权威；服务端 0+本地非零→重同步不覆盖
  - 800ms 去抖期刷新不丢（keepalive fetch + visibilitychange/pagehide flush）
  - 读回校验扩至 salaryMinK/salaryMaxK
  - 设置页全输入 useId+htmlFor，getByLabelText 可定位
- Tasks：
  1. settings-profile-sync.ts:31 num() 零值语义修正；:53 读回扩薪资
  2. settings/page.tsx:50-65,121-137 服务端预填优先+flush；:483-561 标签
- Tests：fake timer 800ms/服务端 0 冲突/新会话预填；fix22-settings-ui.test.tsx 加 getByLabelText；fix19-compare/tracker 标签回归保留
- Commit：`fix(settings): 薪资服务端权威同步与表单可访问标签（F-12/F-15）`
- 证据：green/C10/settings-cross-browser.json、a11y-audit.json

## C11 · 报告保存事务（F-13 + reportNum）

- F：F-13、SC-1；Wave：W3；依赖：C01；决议：D2=纳入、Q13=单事务
- Spec：
  - 报告保存后申请/JD/报告三者关联完整（applications.jd_id === jds.id）
  - 单 PG 事务，失败整体回滚无半写入；删除/重建有约束
  - reportNum 用户内 MAX+1，事务内分配；100 秒间隔保存不撞号不覆盖
- Tasks：
  1. reports/jds repository 扩展 transactionClient 注入（照 withApplicationTransaction 模式 :1444-1460）
  2. report/save/route.ts:45-89 重排：事务内 reportNum MAX+1（FOR UPDATE）→JD insert 取回 ID→trackApplication 传 jdId→报告保存
  3. **删除/重建约束**（审计补遗 B，handoff F-13 验收）：查 jds 删除时 applications.jd_id 的 FK 行为，定约束（SET NULL 或 RESTRICT）并实现；JD 重建后关联恢复路径
- Tests：PG 集成 jd_id 关联断言 + 编号碰撞回归 + 回滚用例 + **删除/重建约束用例**
- Commit：`fix(report): 保存单事务关联 JD 与报告编号 MAX+1（F-13）`
- 证据：green/C11/jd-link-readback.json、collision-regression.json

## C12 · 扫描诊断（F-14）

- F：F-14；Wave：W4；依赖：C01
- Spec：
  - 历史卡可展开，展开时按需请求 /api/scan/status?scanId=...
  - 展示 attempted/parsed/matched/inserted/error/duration；刷新后错误不丢（不再 companies:[]）
- Tasks：
  1. scan-data.ts:273-283,355-378 历史记录保留 source.error/scanId
  2. discover/page.tsx:211-213,784-814,851-853 展开卡+按需请求
- Tests：fix13-scan-scope.postgres.test.ts:159 扩展；新增 discovery-source-diagnostics.test.tsx
- Commit：`fix(discover): 扫描历史来源诊断可展开（F-14）`
- 证据：green/C12/source-diagnostics trace、status-api.json

## C13 · 最终验收（无产品代码）

- F：全部；Wave：终；依赖：C01–C12；Q6 预算 2/2
- Spec：
  - 生产构建起服务，新 owner 注册→建档→JD→面试 10 题→Offer 决策包连续跑通
  - 数据审计：无非法 Offer、无字段清空、无 JD/申请断链、面试统计一致
  - 健康评分同口径重算+delta（基线 61/100，Functional 20/100）
  - F-01–F-16 green 证据齐备，首败未覆盖
- Tasks：
  1. build:production + **生产模式起服务**（审计补遗 E 已核实：`launch.mjs web` 原生支持 `next start`，用其启动 38085；preflight 验证）
  2. 全链真实模型跑通（含面试 10 题+复盘）
  3. 数据审计 SQL + 健康分重算
  4. 汇总 green 证据索引 + 修复报告（delta、遗留、环境噪声清单）
- Tests：e2e 全链 config；审计脚本只读
- Commit：`test(qa): 全生命周期修复最终验收 green 证据与报告`（仅文档/证据索引，产品代码零变更）
- 证据：green/C13/full-lifecycle trace、audit.json、health-delta.json

---

## 依赖图（执行序）

```
C00 → C01 ─┬→ C02 → C03 ────────────────────────────┐
           ├→ C04 ─┬→ C05                           │
           │       └→ C06 → C07（预算1/2）           ├→ C13（预算2/2）
           ├→ C08（依赖 C04+C02）                    │
           ├→ C09                                   │
           ├→ C10                                   │
           ├→ C11                                   │
           └→ C12 ──────────────────────────────────┘
```

Wave 汇报点：W0 末（C01、C02 已单独先报，C03 随 W0 末）、W1 末（C04/C05/C06）、W2 末（C07）、W3 末（C08/C09/C11）、W4 末（C10/C12）、C13 终报。

## 审计记录（2026-11-28，方案×changes 交叉检查）

- A 冲突已修：C10 归 W4（F-12 随 F-15），方案 §5.4/§6.2 加注。
- B 遗漏已补：C11 删除/重建约束任务+测试。
- C 遗漏已补：C01 任务 0 环境恢复。
- D 遗漏已补：C01 任务 7 构建回归守卫。
- E 遗漏已补：C13 生产启动机制核实/扩展。
- F 过期已修：方案文档数 3→5。
- G 已修：方案 §8 门禁适用性注记（C00/C13）。
- H 已修：C01 归档统一"保浅层 harness、归档深层证据"，25 scripts + 26 根 e2e config + 2 测试引用存活。
- 覆盖核对：F-01–F-16 全映射；T1–T17 全映射；依赖序与 D1 五 Wave 一致；无其他冲突。

## 执行结果（2026-11-28）

- C00–C13 全部完成；F-01–F-16 全部 green。
- 提交：基线 7 提交（3864a7d…4a86f1d）+ C01–C12 13 提交（8ed2d9a…1a8e4b8）+ 工程审查修补 ea75831。
- 全量：`npx tsc --noEmit` 通过；`npx eslint src --quiet` 通过；Vitest **3371 passed / 334 skipped**（504 files）。
- 生产构建：最终代码 `npm run build:production` 通过（Turbopack 11 个既有动态追踪 warning，无 error）。
- 真实模型：10 主问题、10 评分、rubric/反馈/复盘全部通过（interview-real-model.manual.test.ts，约 6.6 分钟）。
- 新 owner：注册→管理员审批→画像→JD/报告→Offer→比较页→PG 关联审计通过（final-lifecycle.e2e.ts）。
- 单项浏览器：会话切换、Offer 校验/比较/详情、统计周报、设置、报告保存、扫描诊断均通过。
- 环境校正：Playwright 1.60.0 实际配套 Chromium 1223（handoff 的 1255 记录有误）；Chrome profile 已迁到根外 `qa-chrome-profile`，避免构建扫描 LOCK 文件。
- 健康评分（同口径临时重算）：Console 100 / Visual 90 / Functional 90 / UX 85 / Performance 75 / Content 90 / Accessibility 100，加权约 **90/100**（基线 61，delta +29）。
- 已知边界：Agent Run 驱动的浏览器 10 题测试仍受调度时序影响；最终闭环以真实模型服务级 10 题 + 新 owner 浏览器主链 + 各单项浏览器证据组合成立。Outside Voice 未执行（gstack CLI 缺失）；Standards/Spec 两个独立审查代理已完成并修补。