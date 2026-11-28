# 求职产品经理全生命周期 Agent 测试报告

- 报告日期：2026-11-28（Asia/Shanghai）
- 被测项目：`zhiyuan-job-assistant-recovered`
- 被测版本：0.15.5，Git HEAD `7320146`
- 本地构建 ID：`PMVeDsE2TpBa_dXk6b5Wj`（构建时间早于当前工作树；本轮生产构建失败，详见 F-11）
- 测试环境：Windows 10、Next.js 16.4.6 dev、Chrome 160、PostgreSQL 17.10、Redis 7
- 测试数据库：`127.0.0.1:45441/qa_pm_lifecycle_20261127`
- 测试模型：DeepSeek `deepseek-flash`
- 测试方式：真实 Chromium + e2e Agent 驱动 + API + PostgreSQL 独立读回
- 生产环境：未访问、未修改；未向外部招聘平台投递或发送消息

## 1. 总结论

**当前版本不能通过“求职产品经理从冷启动到 Offer/入职前决策”的完整生命周期验收。**

已完成并验证通过的关键链路：

- 注册输入校验、待审批状态、管理员审批、成员登录、退出与重登。
- 简历上传解析、待确认版本、人工激活、当前版本唯一性和刷新持久化。
- JD A/B 后端评估、报告保存、JD 入库、Tracker 申请创建。
- Tracker 状态从已评估到已投递、已回复、面试中，以及跟进提醒和面试轮次。
- 手动 Offer 录入、确定现金/非保证奖金展示、双 Offer 对比。
- 未登录 401、受保护页重定向、跨 owner 读写隔离、成员访问管理路由阻断。
- 数据分析与 AI 周报能生成，但面试安排统计错误。

核心阻断：

1. Agent 在 `waiting_user` 状态下无法接收新任务，界面无可见错误。
2. Agent 无法完成明确授权的求职画像保存。
3. Agent 对粘贴的 JD 文本连续两次回复“读不出”。
4. 模拟面试无法稳定完成 10 题：UI 第二题 409，API 路径出现答案错绑/丢失和评分缺失。
5. Offer 评估会清空用户已录入的奖金与福利字段。
6. Offer API 接受负数、零薪月和负数奖金。
7. JD 薪资区间解析错误。
8. 谈薪工具成功但最终回复错误，用户拿不到决策包。
9. 当前工作树生产构建失败。

## 2. 问题统计

- 确认问题总数：**16**
- P0 Critical：**1**
- P1 High：**10**
- P2 Medium：**5**
- P3 Low：**0**
- 按领域：Agent/Functional 6、Data/Compensation 7、Build 1、UX/Accessibility 2。
- 另有环境观察和未覆盖项，不计入确认问题：Google Fonts ORB、dev 重复会话、Offer 对比成员未持久化、真实岗位搜索 0 结果、完整面试复盘、STAR 故事、Offer 接受/入职、生产包验证。

## 3. 覆盖矩阵

| ID | 范围 | 结果 | 说明 |
|---|---|---|---|
| LC-01 | 未登录鉴权 | pass | 页面重定向，API 401 |
| LC-02 | 注册与审批 | pass | 非法显示名/弱密码拒绝，pending 成员审批后 active |
| LC-03 | 登录恢复 | pass | 登录、退出、重登与身份读回一致 |
| LC-04 | Agent 方向定位 | partial | 能吸收事实并给出方向；首轮多问一个问题 |
| LC-05 | 画像授权保存 | fail | 明确授权后无写入工具、无 Gate，手动设置仅部分字段 |
| LC-06 | 简历管理 | pass | 上传、版本、待确认、激活、刷新与数据库读回通过 |
| LC-07 | 岗位发现 | partial | 扫描完成但 0 岗位、5 来源失败；来源详情不可见 |
| LC-08 | JD 评估 | partial | 后端 A/B 评估通过；Agent 粘贴 JD 失败；薪资解析错误 |
| LC-09 | 定向材料 | blocked | 被画像保存与 Agent 写入能力阻断 |
| LC-10 | 投递/Tracker | pass | 报告、JD、申请、状态事件、提醒、面试轮次通过 |
| LC-11 | HR 回复/跟进 | pass | 状态、提醒、联系人和面试备注通过；无站内 HR 消息能力 |
| LC-12 | Agent 治理 | fail | `waiting_user` 新任务 409；工具成功但最终交付失败 |
| LC-13 | 持久恢复 | partial | 会话正文可恢复；面试 pendingAnswer/currentFollowups 状态不一致 |
| LC-14 | 模拟面试 | fail | 仅 4/10 主答案落库，评分不稳定，无法完成复盘 |
| LC-15 | STAR 故事 | untested | 被面试主线阻断，未单独执行 |
| LC-16 | 单 Offer 评估 | fail | 报告生成但清除原始奖金/福利字段 |
| LC-17 | 双 Offer 比较 | pass/partial | 界面计算正确；对比成员未写入数据库 |
| LC-18 | 谈薪与决策包 | fail | 报告 ID 混淆；工具成功但最终回复错误 |
| LC-19 | 数据分析/周报 | partial |  funnel 基本正确；已安排面试统计为 0 |
| LC-20 | 权限隔离 | pass | 跨 owner 读写与 admin 路由通过 |
| LC-21 | 数据完整性 | fail | Offer 非法值、字段清空、jd_id 空、统计不一致 |
| LC-22 | 渲染/性能 | partial | 关键页面无控制台错误；长任务与构建性能存在问题 |

## 4. 确认问题清单

### F-01 · P0 · Offer 评估清空用户已录入数据

- 预期：评估只读取 Offer，不改变用户录入的奖金、福利和字段。
- 实际：手动创建 Offer A 时 `annual_bonus=2`、`other_benefits` 有值；Agent 评估后 `GET /api/offers` 显示 `annual_bonus=null`、`annual_bonus_unit=unknown`、`other_benefits=null`。报告快照也把奖金记为未知。
- 影响： compensation 决策数据丢失，详情页与报告互相矛盾。
- 复现：录入 40K×14薪 + 额外2个月奖金 → 点击“让 Agent 评估” → 再读 Offer。
- 证据：`.private/qa-pm-lifecycle-20261127/evidence/offer-a.json`、`permissions-isolation.json`、`data-integrity-summary.json`。

### F-02 · P1 · `waiting_user` 状态无法接收新任务

- 预期：用户发送新任务时应创建新 Run，或给出明确的任务切换确认。
- 实际：前端向当前 Run 的 `/inputs` 提交，服务端返回 409；本轮 runtime 界面保持“等待你的回复”，未观察到可见错误。当前静态代码已有错误回填逻辑，需用当前构建确认是否为旧产物或渲染/卸载路径。
- 影响：任何 Agent 提问后，用户可能无法在同一会话切换到下一步任务。
- 证据：`e2e/results/agent-turn-agent-4-*/trace.md`、`e2e/results/interview-answers-*/trace.md`。

### F-03 · P1 · 明确授权后仍无法保存求职画像

- 预期：用户逐条确认事实后，Agent 应生成审批卡或执行写入并读回。
- 实际：Agent 先跳过保存请求去问偏好问题；纠正后表示“没有可用写入工具”；再次确认后仍阻塞。数据库只有手动设置写入的基础字段，没有对话中的工作经历、技能、城市和薪资事实。
- 影响：求职画像主线无法闭环，后续岗位匹配缺少权威画像。
- 证据：`agent-turn-4-1795847316538.json`、`agent-turn-4-1795847483331.json`、`settings-profile.json`。

### F-04 · P1 · Agent 无法解析粘贴的 JD 文本

- 预期：按页面提示粘贴完整 JD 后，Agent 应进行 A–G 评估。
- 实际：新会话发送完整 JD 文本后回复“我暂时没能读出这份 JD”；提供真实换行文本后仍回复同样内容。
- 影响：用户无法从 Agent 完成新 JD 评估，只能绕到后端 API。
- 证据：`agent-turn-5-1795849422655.json`、`agent-turn-5-1795849462639.json`。

### F-05 · P1 · 模拟面试答案错绑、丢失且评分不稳定

- 预期：10 个主问题逐题保存答案、生成评分，最后完成复盘。
- 实际：UI 第二题提交 409；API 路径仅保存 4/10 主答案。第四题回答被并入上一题 followup，第五题进入 `pendingAnswer` 未保存；第 1、2、4 题反馈“评分没跑出来”，只有第 3 题得到 8 分。
- 影响：无法完成真实模拟面试，评分和复盘数据不完整。
- 证据：`interview-start.json`、`interview-answers-7.json`、`interview-api-7.json`、`permissions-isolation.json`。

### F-06 · P1 · Offer API 接受非法金额并入库

- 预期：负数月薪、0 薪月、负数奖金应返回 400 且不写入。
- 实际：以下记录均成功入库：月薪 -1、薪月 0、奖金 -5；超大月薪 1,000,000,000 被静默截断为 1,000,000。
- 影响：脏数据进入比较、评估和谈判链路。
- 证据：`offer-validation.json`、`data-integrity-summary.json`、`screenshots/compare.png`。

### F-07 · P1 · JD 薪资区间和发薪月数解析错误

- 预期：`35K–50K·14薪` 应保留区间和 14 薪；`30K–60K` 应保留区间。
- 实际：D 板块写成 `35000–35000` 和 `30000–30000`，并丢失发薪月数。A/B 总分虽能区分，但 compensation 事实错误。
- 影响：用户可能基于错误薪资做投递和谈判决策。
- 复核：当前源码 `salary-extraction.ts` 已包含 en dash `–` 匹配，静态检查应能解析；需用干净缓存/生产构建复现，确认是否为旧产物或 HMR 缓存。
- 证据：`evaluate-api.json`。

### F-08 · P1 · 谈薪时混淆 JD 报告号与 Offer 报告 ID

- 预期：使用 Offer 报告 `#1`。
- 实际：Agent 把 JD 报告号 `95594` 传给 `read_offer_report`，工具返回“未找到 Offer 报告”，Run failed。
- 影响：首次谈薪请求直接失败。
- 证据：`agent_tool_attempts`（Run `63274b8e-9ff2-4353-8514-4411f4702873`）、`agent-turn-6-1795851484372.json`。

### F-09 · P1 · 谈薪工具成功但最终交付失败

- 预期：生成谈判策略、HR 问询、决策包和入职前行动。
- 实际：`read_offer_report`、`generate_offer_negotiation_strategy`、`generate_offer_hr_question_list` 均 success，但最终回复仍说“我暂时没能读出这份 Offer”，Run 停在 `waiting_user`。用户提供完整原文后仍复现。
- 影响：后台有产物，前台没有完成业务交付。
- 证据：`agent-turn-6-1795851635096.json`、`agent-turn-6-1795851704665.json`、`screenshots/agent.png`。

### F-10 · P1 · 已安排面试统计为 0

- 预期：数据库有 1 条 2026-11-29 的面试轮次，近 7 天“已安排面试”应为 1。
- 实际：`/api/analytics?range=all` 返回 `interviewsScheduled=0`，页面和 AI 周报也显示 0。
- 影响：求职进度和周报被低估。
- 证据：`page--analytics.json`、`analytics-weekly.json`、`data-integrity-summary.json`、`screenshots/analytics.png`。

### F-11 · P1 · 当前工作树生产构建失败

- 预期：`npm run build:production` 成功。
- 实际：Turbopack 扫描历史 `.private/production-rerun-suite/...` 长路径时触发 Windows `os error 1450`，构建中止。Worker 单独构建成功。
- 影响：当前源码无法按标准生产构建发布。
- 证据：`.private/qa-pm-lifecycle-20261127/evidence/build-turbopack-failure.log`。

### F-12 · P2 · 设置页薪资跨会话丢失

- 预期：用户保存 25K–30K 后，新会话/新设备应读回相同薪资。
- 实际：同一浏览器刷新显示 25/30；服务端 `profiles.data_json` 和新浏览器截图显示 0/0。
- 影响：本地显示与云端画像不一致。
- 复核：当前 payload/PUT 已支持薪资；仍需验证本地缓存预填、服务端读回和 800ms 去抖刷新丢失问题。
- 证据：`settings-profile.json`、`data-integrity-summary.json`、`screenshots/settings.png`。

### F-13 · P2 · 报告保存后申请未关联 JD

- 预期：`actions.saveJD=true` 且 `addToTracker=true` 时，申请应关联对应 JD。
- 实际：JD 已入库，但 `applications.jd_id=null`。
- 影响：报告、JD、申请之间的血缘不完整。
- 证据：`report-save-application.json`、`permissions-isolation.json`。

### F-14 · P2 · 岗位扫描失败不可诊断

- 预期：0 结果时展示每个来源的失败/超时原因。
- 实际：18 家公司完成，0 岗位，5 家失败；“扫描源”只有静态分类，具体错误只在数据库，历史页仅显示失败数量。
- 影响：用户无法判断是筛选过严、来源封锁还是网络问题。
- 证据：`discover-sources-history.json`、`data-integrity-summary.json`。

### F-15 · P2 · 设置页表单缺少可访问标签

- 预期：所有输入框可通过 label/aria-label 被辅助技术识别。
- 实际：设置页多个 `<label>` 未通过 `htmlFor` 关联输入框，职业故事和薪资字段无法通过 `getByLabel` 定位。复核后确认 Offer 录入使用包裹式 label、跟进提醒已有 `aria-label`，原报告对这两项的判断已撤回。
- 影响：键盘和读屏用户难以完成设置页操作。
- 证据：`page--settings.json`、`src/app/settings/page.tsx:483-522,543-561`。

### F-16 · P2 · Offer API 静默接受未知字段

- 预期：错误字段契约应返回 400。
- 实际：使用 camelCase 字段提交时，API 成功创建月薪 0、薪月 12 的空 Offer。
- 影响：集成方容易静默写入脏数据。
- 证据：`data-integrity-summary.json` 中 `QA 边界-*` 记录。

## 5. 数据一致性审计摘要

- 用户：主候选人 1、第二候选人 1、管理员 1。
- 报告：2；JD：2；申请：1；Offer：10（其中 4 条为非法边界测试数据）。
- 申请 `jd_id` 为空，但存在同公司/同岗位 JD。
- Offer A 在评估后奖金与福利字段被清空。
- 面试轮次：1；提醒：1；统计分析未计入面试。
- 扫描：1 次 done/0 岗位/5 来源失败，1 次 failed/浏览器缺失。
- Agent Run：存在 1 个 failed Run；多个 `waiting_user` Run 无法正常收尾。
- 画像信号：存在 candidate 信号，但没有完成对话事实的 confirmed 写入。
- 面试：4 个主答案、1 个评分、 pendingAnswer 与 currentFollowups 并存。

完整数据：`.private/qa-pm-lifecycle-20261127/evidence/data-integrity-summary.json`。

## 6. 前端与控制台

- 关键页面截图：Agent、Tracker、Offer、数据分析、面试准备、个人设置。
- 最终截图采集期间控制台错误：0。
- 开发环境存在 Google Fonts `ERR_BLOCKED_BY_ORB`，属于外部字体访问问题，不计为产品 JS 错误。
- 页面视觉风格统一，未发现明显布局破裂；主要问题集中在状态反馈、表单标签和数据展示。

## 7. 不支持或外部能力

- 企业/HR 站内消息：产品无此实体和 API。
- 外部招聘平台自动投递：产品不代投。
- 接受 Offer、发送邮件、日历邀请、入职办理：由外部系统执行，产品只做决策支持和行动清单。
- 这些项目不记为 bug，但全生命周期报告必须明确标注，不能声称已自动完成。

## 8. 环境与未覆盖项

- 真实岗位搜索返回 0 岗位，无法验证“发现→评估→投递”的真实岗位数据闭环。
- 生产构建失败，无法验证生产包与 dev 行为差异。
- 78 张生命周期卡未全部完成；主链在画像保存和面试阶段阻断。
- STAR 故事、完整面试复盘、Offer 接受/入职前行动未完成。
- 多设备、真实邮件/短信、真实 HR 回复、真实外部投递未测。

## 9. 健康评分（临时）

| 类别 | 分数 | 依据 |
|---|---:|---|
| Console | 100 | 最终关键页面无 JS 错误 |
| Visual | 90 | 风格统一，无明显布局破裂 |
| Functional | 20 | 基础注册/简历/Tracker/权限可用，但 Agent 核心链路存在多个 P0/P1 阻断 |
| UX | 40 | 错误反馈和状态恢复差 |
| Performance | 60 | 扫描 6 分钟、评估/面试长等待、构建失败 |
| Content | 50 | 薪资解析、统计和 Agent 回复事实错误 |
| Accessibility | 80 | 关键表单缺少标签 |

Links 未系统测试，不参与加权。加权得分约 **61/100**，仅代表本轮覆盖范围。Functional 不再使用 0 分：0 分容易掩盖已通过的基础能力，20 分表示“基础链路可用、核心 Agent 链路仍严重阻断”。

## 10. 证据索引

- 计划：`docs/testing/pm-lifecycle-agent-qa-plan-2026-11-27.md`
- 注册与登录：`.private/qa-pm-lifecycle-20261127/evidence/auth-foundation.json`
- Agent 定位：`.private/qa-pm-lifecycle-20261127/evidence/agent-positioning.json`
- 画像授权：`.private/qa-pm-lifecycle-20261127/evidence/agent-turn-4-*.json`
- 简历：`.private/qa-pm-lifecycle-20261127/evidence/cv-import.json`、`cv-activate.json`
- 岗位发现：`.private/qa-pm-lifecycle-20261127/evidence/page--discover.json`、`discover-sources-history.json`
- JD 评估：`.private/qa-pm-lifecycle-20261127/evidence/evaluate-api.json`
- 报告/申请：`.private/qa-pm-lifecycle-20261127/evidence/report-save-application.json`
- Tracker：`.private/qa-pm-lifecycle-20261127/evidence/tracker-*.json`
- Offer：`.private/qa-pm-lifecycle-20261127/evidence/offer-*.json`
- 面试：`.private/qa-pm-lifecycle-20261127/evidence/interview-*.json`
- 权限：`.private/qa-pm-lifecycle-20261127/evidence/permissions-isolation.json`
- 统计：`.private/qa-pm-lifecycle-20261127/evidence/page--analytics.json`、`analytics-weekly.json`
- 数据库审计：`.private/qa-pm-lifecycle-20261127/evidence/data-integrity-summary.json`
- 截图：`.private/qa-pm-lifecycle-20261127/evidence/screenshots/`
- 构建失败：`.private/qa-pm-lifecycle-20261127/evidence/build-turbopack-failure.log`

## 11. 最终判定

- 注册/审批/登录：通过。
- 简历管理：通过。
- 手动 Tracker 与面试安排：通过。
- 手动 Offer 录入与比较：通过，但评估会破坏数据。
- Agent 画像保存：失败。
- Agent JD 评估：失败。
- Agent 谈薪交付：失败。
- 模拟面试：失败。
- 数据统计：部分失败。
- 权限隔离：通过。
- 生产构建：失败。
- 全生命周期：**未通过**。
