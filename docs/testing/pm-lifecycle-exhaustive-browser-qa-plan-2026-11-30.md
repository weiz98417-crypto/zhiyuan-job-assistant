# 纸鸢求职全量穷举式真实浏览器验收方案

- 日期：2026-11-30（Asia/Shanghai）
- 项目：`zhiyuan-job-assistant-recovered`
- 基线分支：`fix/agent-runtime-reliability`
- 基线 HEAD：`3efc895`
- 当前状态：F-01–F-16 / C00–C13 已本地提交；未 push、未部署
- 方案性质：测试方案与落地设计；本轮不执行测试、不修改产品代码、不 push、不部署
- 核心原则：**真实浏览器是业务输入的唯一验收通道；API/PostgreSQL 只做独立读回；Vitest、服务级测试、模型自评、HTTP 200、工具 success、卡片存在均不能替代浏览器业务闭环。**

## 1. 目标与“穷举”的定义

### 1.1 目标

把过去“挑必要流程跑一遍”的全生命周期测试，升级为可审计、可重放、可判定、可进入永久门禁的全量浏览器验收：

1. 覆盖全部用户可见入口：28 个 page 路由、导航、命令面板、弹窗、抽屉、内联确认卡、移动端入口、管理后台。
2. 覆盖全部冻结验收 ID：78 个主线/终局、177 个分支子例、392 个基础规范、279 个扩展模板，共 **926 个唯一验收 ID**。
3. 覆盖 12 类用户任务 × 16 类流程的适用性矩阵、55 个静态工具及启动后动态 MCP 工具 manifest。
4. 覆盖正常、异常、边界、权限、并发、刷新、断流、中断恢复、故障注入、真实设备、真实模型、真实外部来源。
5. 把 F-01–F-16 修复沉淀为永久浏览器回归，而不是仅靠服务级测试或一次性 `.private` 证据。
6. 专项解决 Agent Run 驱动的浏览器 10 题面试时序问题：不再以“答案落库”或“输入框可用”作为下一题提交条件。

### 1.2 穷举不是无限自然语言枚举

“穷举”指对产品可观测的有限维度做全展开：

- 路由、入口、角色、权限、对象归属。
- 业务状态、状态迁移边、终态、非法迁移。
- 输入等价类、材料格式、数值/日期/单位边界。
- 审批/拒绝/取消/过期/陈旧/重复/并发窗口。
- 刷新、重登、离开返回、多标签、晚到事件、SSE 断连、Worker 接管。
- 视口、缩放、主题、键盘、IME、真实设备、 reduced-motion。
- 下载格式、文件解析、来源版本、ACL。
- 故障点：模型空响应/限流/超时、工具读回失败、事务中途失败、DB/Redis/MCP 不可用、lease/fencing 竞态。

自然语言改写无法无限枚举，使用固定语义变异集：直接请求、含约束、否定、纠正、指代、第三方陈述、助手复述、注入指令、空/模糊、重复、多意图、超长、中英混合。每个任务至少覆盖其规范声明的语义类，不以“换个说法再试到绿”制造覆盖。

### 1.3 不做的事

- 不用 API seed、SQL 补建、复制数据库来冒充冷启动主线业务前置。
- 不用 `browser.evaluate(fetch(...))` 代替被测业务 UI 操作；API 只允许用于独立读回、认证前置或明确标注的 API-INTEGRATION 项。
- 不用 mock 整个 Web/API/Worker/DB 后声称浏览器闭环通过。
- 不在生产停 Worker、断库、改全局配置、删真实用户、注入故障。
- 不真实投递、不联系 HR、不发送邮件、不接受外部 Offer、不触发外部承诺。
- 不把 `blocked`、`unsupported`、`not_run`、`N/A`、skip 折算为 pass。
- 不把历史生产观察、旧 runner 通过、Vitest 通过自动升级为当前版本通过。

## 2. 当前基线与旧覆盖缺口

### 2.1 已验证基线

来自 `zhiyuan-pm-lifecycle-handoff-2026-11-30.md` 与当前仓库核对：

- `npx tsc --noEmit` 通过。
- `npx eslint src --quiet` 通过。
- Vitest 全量 3371 passed / 334 skipped。
- `npm run build:production` 通过，仍有 11 个既有 Turbopack 动态追踪 warning。
- 真实模型服务级 10 题面试通过。
- 新 owner 浏览器主链、若干单项浏览器证据通过。
- 临时健康分约 90/100，不是全量发布评分。

### 2.2 旧浏览器测试为什么只是抽样

| 缺口 | 证据 | 后果 |
|---|---|---|
| `npm run e2e:agent` 实为 Vitest 收集器 | `scripts/run-agent-e2e-suite.mjs:6-19` 只收集 `src/__tests__/*.test.tsx?` | 名字像 E2E，实际不含真实浏览器 |
| 最终主链用 API 捷径跳过中段 UI | `.private/qa-pm-lifecycle-20261127/tests/final-lifecycle.e2e.ts:48-64` 在 `browser.evaluate` 内 fetch 画像 PUT、报告保存、Offer POST | 画像 Gate、报告保存 UI、Offer 录入 UI 未被主链实证 |
| 面试 UI 测试只等答案数量增长 | `.private/qa-pm-lifecycle-20261127/tests/interview-answers.e2e.ts:49-59` 等 composer enabled 后发送，poll answers 数；activeOnly poll 接受 failed/cancelled | `/inputs` 409 可被静默吞掉；逐题绑定/评分未断言 |
| 服务级 10 题绕过 HTTP/Run/UI | `src/__tests__/interview-real-model.manual.test.ts` 直接调用面试服务函数 | 不能证明浏览器准入、调度、waiting_user、渲染、恢复 |
| 永久浏览器测试无视口矩阵 | `tests/**/*.e2e.ts` 未设置 viewport；多视口只在独立脚本 | 375×812、320×568、缩放、软键盘未进入永久门禁 |
| 一次性现场测试不可重跑 | `.private/.../run-switch.e2e.ts` 硬编码 sessionId/runId | 修复后无法作为永久回归 |
| 926 个冻结 ID 大多仍 planned | `docs/testing/lifecycle-coverage-inventory-2026-11-06.md`、三份 CSV、279 扩展索引 | 不能用局部 green 宣称全量完成 |

### 2.3 本方案必须纠正的验收口径

- “新 owner 注册→审批→画像→JD/报告→Offer→比较页→PG 审计通过”只是主链抽样，不是全生命周期通过。
- “真实模型服务级 10 题 + 浏览器主链 + 单项浏览器证据”是组合证据，不是 Agent Run UI 10 题稳定绿灯。
- 全量完成必须逐 ID、逐参数、逐层级、逐证据关闭；首败永久保留，重跑成功只能标 flaky，不能抹掉首败。

### 2.4 代码权威偏差与新增必测面

功能文档与当前代码存在偏差，执行时以代码为准，并追加 `EXH-UI-*` / `EXH-COMB-*` 用例，不占用旧 ID 通过记录：

| 当前代码事实 | 证据 | 方案处理 |
|---|---|---|
| 外壳为 WorkbenchShell，AuthGate 主动 `/api/users/me` 鉴权并做同浏览器 owner 隔离/storage reload | `src/components/shell/AuthGate.tsx:26-81,95`、`src/components/shell/WorkbenchShell.tsx:73-98` | 测多账号切换 reload、本地缓存隔离、验证失败重试、logout 失败仍跳转 |
| 移动底部 tab 仅前 5 项；完整导航在移动 Sheet；管理员抽屉安全审计仅 superadmin | `src/components/shell/WorkbenchShell.tsx:102,530-579` | 测 5-tab 外页面可达性、Sheet 焦点、admin/superadmin 差异 |
| `/memory` 用户私人记忆页存在但全站无导航链接 | `src/app/memory/page.tsx`，无入站 href | 直 URL 必测；导航缺失记 UX/能力缺口，不假装已有入口 |
| `/evaluate` 是纯 hub，新 JD 评估只能经 Agent | `src/app/evaluate/page.tsx:73` | 不测不存在页面评估表单；测 hub 跳转 Agent 上下文 |
| 简历提案创建/应用/丢弃/回滚 UI 仅在 AgentChat，`/cv` 无提案列表 | `src/components/agent/AgentChat.tsx`、`src/components/agent/use-agent-conversation.tsx`；`src/app/cv/page.tsx` 仅导入/版本/优化/PDF | 提案全生命周期走 Agent；测 Agent 提案与 `/cv` 手动编辑并发 hash 冲突 |
| durable resume 已实现 | `src/app/api/agent/runs/[id]/resume/route.ts:14` | pause→resume 为必测真实路径，不再按旧文档标 unsupported |
| tracker/analytics 已服务端化 | `src/app/tracker/page.tsx:144`、`src/app/analytics/page.tsx:214` | 以 API/PG 为权威；测 500 条上限、乐观更新回读、range 校验 |
| settings 清除仅当前账号本地；CLI 导入有归属校验+读回不一致回滚 | `src/app/settings/page.tsx:216,329,369,666` | 测清除范围提示、云端保留、导入回滚无残留 |
| scan_portals 已升级确认卡+真实 POST /api/scan+scanId read-back | `src/lib/agent/tools/action/scan-portals.ts:58,110,161-176` | 测 Chat 确认卡→取消/调整→创建→运行→结果→评估写回 |
| Agent 跨页 handoff URL 参数自动建会话并消费后清 URL | `src/components/agent/use-agent-conversation.tsx:485-523,938-943` | 测 jdId/offerId/offerReportId/applicationId/intent、重复消费、缺 id、刷新 |
| Agent 回滚横幅 24h、定位保存横幅、定位恢复按钮依赖标题正则 | `src/app/agent/page.tsx:22-28,261-291` | 测过期/dismiss/跨会话、标题不匹配时入口缺失 |
| AnalystCanvas 双面画布、VoiceCoachBar、Ctrl+V 截图、最多 5 文件含 PDF | `src/app/agent/page.tsx:293-345`、`src/components/agent/AgentChat.tsx:38,169,190-207` | 测拖宽/最大化/关闭/键盘、语音文本并发、粘贴混合、格式/数量边界 |
| profile 候选编辑使用 window.prompt；memory 敏感 purpose 确认、409 自动重载 | `src/app/profile/page.tsx:217-245`、`src/app/memory/page.tsx:76-101` | 自动化必须处理原生 dialog；测取消/确认/并发 409 |
| admin/agent-traces 抽屉无链接、security-events API 要求 superadmin | `src/components/shell/WorkbenchShell.tsx:537-579`、`src/app/api/admin/security-events/route.ts:3,12` | 直 URL 必测；admin 访问 security-events 403；trace 正文不入库只存 metadata |

新增必测组合至少包括：同浏览器多账号切换 × 各本地缓存页；Agent 写入 × 目标页面手动编辑并发；durable run × 刷新/断网/双 tab；Gate × 参数变更重批；移动 Sheet × 旅程栏 portal；superadmin/admin/member × 直 URL；所有成功提示 × 独立读回。

## 3. 全量分母、计数与状态规则

### 3.1 唯一验收 ID 分母

| 来源 | ID 族 | 数量 | 说明 |
|---|---|---:|---|
| `docs/testing/lifecycle-handoff/mainline-72.md` | LF-01–LF-72 | 72 | 连续主线，同一 owner/conversation |
| `docs/testing/lifecycle-handoff/finale-6.md` | LX-01–LX-06 | 6 | 谈薪、决定、决策包、回顾 |
| `docs/testing/lifecycle-handoff/branches-40.md` | LB-01.1–LB-40.5 | 177 | 40 个父族展开的子例；父族不重复计数 |
| `docs/testing/agentchat-e2e-spec.md` | AC-* | 222 | AgentChat 基础规范 |
| `docs/testing/other-pages-e2e-spec.md` | PG-* | 170 | 页面基础规范 |
| `docs/testing/e2e-0133-agentchat-expansion-2026-10-14.md` | XAC-* | 79 | AgentChat 补充穷举 |
| `docs/testing/e2e-0133-collaboration-runtime-expansion-2026-10-14.md` | XCR-* | 90 | 协作/Runtime/Gate/隔离补充 |
| `docs/testing/e2e-0133-other-pages-expansion-2026-10-14.md` | XPG-* | 110 | 页面/跨页补充 |
| **合计** |  | **926** | 唯一基础验收 ID，不是最终运行次数 |

另有：

- 118 个父项行（78 LF/LX + 40 LB 父族）只做汇总，不与子例重复算通过率。
- 12 任务 × 16 流程 = 192 个适用性审查格；N/A 必须给理由，不计 pass。
- 55 个静态工具映射 + 启动后动态 MCP manifest；注册数不等于可调用数，更不等于已测数。
- 28 个 page 路由、147 个 API 路由文件作为入口盘点；API-only 能力单独记 API-INTEGRATION，不计浏览器 UI 完成数。
- F-01–F-16 修复回归映射到上述 ID；无法映射的新增缺口使用 `EXH-*` 新 ID，不占用已有通过记录。

### 3.2 运行实例计数

最终运行数由 manifest 生成：

```text
运行实例数 = Σ(适用 case_id × variant_id × 必需 layer × target × repeat_index)
```

- 每个 ID 的规范声明参数必须展开为 variant，不只跑最容易样本。
- BROWSER-LIVE 核心语义至少独立执行两次；两次业务结论一致，不要求逐字相同。
- Agent Run UI 10 题时序专项至少 3 次连续独立新 owner 全链通过。
- FAULT 注入后必须另有浏览器恢复验收；故障脚本 exit 0 不等于 UI 恢复通过。
- DEVICE 项必须真实设备/媒体/键盘证据；viewport 模拟不能替代。
- 跨族高风险组合追加 `EXH-COMB-*`，例如“多 tab + 断流 + 重复批准”，不能复用单族 pass。

### 3.3 状态字段

统一使用四组字段，避免把能力缺口、适用性和执行结果混在一起：

| 字段 | 取值 | 含义 |
|---|---|---|
| `implementation_status` | planned / implemented | 测试是否已落地 |
| `execution_status` | not_run / running / pass / fail / blocked | 本次执行结果 |
| `capability_status` | supported / unsupported / out_of_scope | 产品能力是否存在；unsupported 是缺口，不是 pass |
| `applicable` + `na_reason` | true / false + 理由 | N/A 是适用性，不是执行通过 |
| `flaky` + `first_failure` | boolean + 证据路径 | 重跑成功保留首败 |

`blocked` 必须填缺失环境/前置/规则及 blocking_ids。`unsupported` 必须填产品缺口与用户影响。`out_of_scope` 必须由用户/产品明确确认，不能由 QA 自行降级。

### 3.4 执行层级

| 层级 | 路径 | 能证明 | 不能替代 |
|---|---|---|---|
| BROWSER-MOCK | 真浏览器 → 真 Web/API → 真 Worker → 隔离 PG；仅模型/第三方受控 | UI、协议、审批、持久化、刷新、跨页 | 真实模型语义、真实第三方可达 |
| BROWSER-LIVE | 同上，真实产品模型/声明供应商 | 指定模型/prompt/样本下的理解与交付 | 数值、ACL、幂等、事实的机械验收 |
| FAULT + BROWSER-RECOVERY | 隔离故障注入 + 真实浏览器恢复 | 接管、fencing、对账、恢复预算 | 正常用户操作本身 |
| DEVICE | 真机/真实麦克风/软键盘/读屏 | 设备权限、媒体、原生交互 | 桌面 viewport 模拟 |
| CANARY | 部署后隔离账号有限安全路径 | 实际 release、反代、Worker、鉴权 | 部署前全量验收 |
| API-INTEGRATION | 真实鉴权 HTTP → 服务 → 隔离 DB，无 UI 入口 | 服务鉴权/归属/副作用 | 浏览器 UI 完成数 |
| REPORT-AUDIT | runner/trace/manifest 审查 | 证据诚实一致 | 被审查用例本身通过 |

## 4. 环境、安全与前置门禁

### 4.1 隔离环境

- PostgreSQL：仅使用 `127.0.0.1:45441` 专用测试实例/库；执行前校验预期数据库名与 test tenant。**禁止触碰主库 5432。**
- Redis：使用专用 QA 容器，例如 `qa-pm-lifecycle-redis-20261127`；不复用生产 Redis。
- Web/Worker：候选生产构建启动；记录 Web build ID、Worker build ID、运行目录、模式、schema 版本。
- Chrome：真实 Chromium/Chrome CDP；profile 位于仓库外 `C:/Users/Admin/Documents/求职/qa-chrome-profile`，不得移回仓库根。
- 输出：`.private/full-browser-<runId>/` 或 `.e2e/full-browser-<runId>/`；首败证据不覆盖。
- 凭据：只从本机忽略配置/secret store/env 注入；不写入文档、CSV、截图、日志、trace、handoff。
- `.scratch/` 历史内容含部署私钥，禁止读取内容、stage、输出或迁移时打开。`.private/` 禁止入库。

### 4.2 Preflight 清单

执行任何业务用例前必须通过：

1. Git SHA、工作树 diff hash、VERSION、build ID 记录。
2. `npm run build:production` 成功；Web/Worker 均启动且 readiness 真实。
3. PostgreSQL 预期库名、迁移版本、只读核验账号可用。
4. Redis 可用；限流/安全子系统不绕过。
5. Worker 心跳、claim、lease、outbox 健康。
6. 模型最小请求探测；区分产品模型与测试驱动模型。
7. 路由清单、静态工具 manifest、动态 MCP manifest 快照。
8. fixture manifest SHA、人物/文件 hash、clock/timezone。
9. 浏览器版本、视口、CDP、下载目录、媒体权限。
10. 故障注入开关显式启用且校验预期数据库名；未知库立即拒绝。

### 4.3 停止规则

- 用户停止服务、拒绝工具调用、中断进程：立即停手待命，不自动重启。
- 首个 P0/P1 阻断：保留现场，停止依赖它的下游链；独立 charter 可继续。
- 同一问题无有效交付时最多一次自然恢复验证；仍失败即停，不反复补材料制造覆盖。
- 常规页面准备 ≤60s；普通模型轮次 ≤180s；长研究/导出 ≤300s；后台扫描 ≤10min 且必须有状态证据。
- 超限记录事件/DOM/原因，不无限等、不盲重发、不用固定 sleep 推定完成。

## 5. 角色、人物与 fixture 矩阵

### 5.1 角色

| 角色 | 用途 | 隔离要求 |
|---|---|---|
| 公共访客 | 未登录访问、鉴权、CSRF/Origin | 无 cookie 独立 context |
| pending / rejected / disabled | 注册审批、登录拒绝、旧 token 失效 | 独立账号，不进入业务 |
| member A | 主候选人、连续主线 | 全新 owner、零业务数据、同一 conversation |
| member B | 跨 owner 越权、缓存隔离、团队参考 | 独立 owner，与 A 无共享私有实体 |
| N 新空成员 | 缺材料澄清、不读 A 缓存 | 已批准但业务为空 |
| R 只读任务成员 | 服务端 read scope、禁写继承 | 测试别名，不是新产品角色 |
| admin | 审批、用户管理、运行审查 | 不参与候选人业务数据 |
| superadmin | 首注册、角色 step-up、最后管理员保护 | 独立空库测试 |
| forced-password | 重置后临时登录、强制改密 | 旧 token 失效验证 |

### 5.2 人物与材料

- 主线人物：沿用 `fixtures.md` PERSON-01 林澄，事实台账只在测试人员手中，按真实问题逐步披露。
- 分支人物：应届无任职、非应届无工作经验/照护空档、运营支持转产品；不得沿用主线工作经验。
- 第三方参考：陈予/陈沐参考简历，主体、学历、公司、成果与本人完全不同；只借结构，不移植事实。
- JD：A 高匹配、B 低匹配/转岗、C 非法/超长/空白；真实搜索优先，合成补充必须标 synthetic/user_provided，原搜索失败保留。
- Offer：A v1/v2/v3、B v1；固定现金、非保证奖金、未知项、单位/币种/周期/税前税后分开。
- 文件：TXT/MD/DOCX/文本 PDF/扫描 PDF/PNG/JPG/WEBP；空/损坏/加密/超限/伪 MIME/中文文件名/缺页/模糊/注入样本。
- 语音：固定 WAV、静音、超限、损坏、易混词纠正；真实麦克风权限与 ASR/TTS 依赖记录。
- 受控站点：成功、空结果、重复、登录墙、验证码、重定向、超时、部分失败；真实外站只做有限在线检查。

### 5.3 时钟与日期

- 页面确定性 fixture 使用冻结业务时钟，例如 `2026-10-12T10:00:00+08:00`，显示时区 Asia/Shanghai。
- 生命周期未来提醒/面试若已过期，执行前把完整外部事件序列按同一整周偏移平移，manifest 冻结全部 ISO 时间与偏移；不能只改一条，不改服务器时钟。
- 日期边界：当天、过去、未来 1/2/7/8 天、更新距今 3/4 天、评估距今 7/8 天、月底、年底、跨午夜、洛杉矶浏览器时区。
- deadline 等于 clock 的 `<`/`<=` 规则未确认时记 blocked，不自选答案。

### 5.4 分支前缀策略

- 互斥分支必须独立合成账号/会话，经正常 UI 完成指定 LF 前缀。
- 允许预建账号、认证、公共基础设施；不允许 SQL/API seed 业务产物后声称从零闭环。
- 前缀可用永久 UI setup 测试回放，但必须真实浏览器、真实 Web/Worker/DB；D 层可用受控模型，L 层必须真实模型。
- 不得把主线已失败且缺产物的前缀接给分支；不得把不同会话分散结果拼成整链通过。

## 6. 功能域穷举矩阵

以下每个域都必须生成逐 ID variant manifest。表中“参数展开”是最低要求，规范原文声明的分支不得删减。

### 6.0 28 个 page 路由总表

| 路由 | 入口性质 | 主测域 |
|---|---|---|
| `/login` | 公共认证 | D01 |
| `/register` | 公共认证 | D01 |
| `/forgot-password` | 公共认证 | D01 |
| `/change-password` | 认证/强制改密 | D01 |
| `/` | 今日手账 | D02 |
| `/agent` | Agent 工作台 | D03/D04/D05/D12/D13 |
| `/explore` | 重定向 `/agent?tab=explore` | D02/D03 |
| `/profile` | 求职画像 | D06 |
| `/memory` | 私人记忆（当前无导航入口，直 URL） | D08 |
| `/cv` | 简历工作台 | D07/D08 |
| `/discover` | 岗位发现/扫描历史 | D09 |
| `/evaluate` | JD/报告 hub（新评估经 Agent） | D10 |
| `/evaluate/jds` | JD 库 | D10 |
| `/evaluate/reports` | 报告库 | D10 |
| `/evaluate/history` | 评估历史 | D10 |
| `/tracker` | 投递追踪 | D11 |
| `/interview` | 面试资产/历史/复盘/故事 | D12 |
| `/compare` | Offer 档案/评估/比较 | D13 |
| `/analytics` | 数据分析/周报 | D14 |
| `/settings` | 设置/数据管理 | D15 |
| `/changelog` | 版本更新 | D02/D18 |
| `/admin/users` | 用户管理 | D16 |
| `/admin/security-events` | 安全审计（superadmin） | D16 |
| `/admin/memory` | 团队参考/候选治理 | D16 |
| `/admin/insights` | 管理洞察 | D16 |
| `/admin/agent-runs` | Run 监控/治理 | D04/D16 |
| `/admin/agent-traces` | 调用追踪（直 URL） | D04/D16 |
| `/admin/agent-reviews` | 复盘/评测候选 | D16 |

### D01 认证、账户与准入

- 入口：`/login`、`/register`、`/forgot-password`、`/change-password`、`/admin/users`。
- 状态：visitor、pending、rejected、disabled、active、forcedPassword；token 有效/过期/撤销；member/admin/superadmin。
- 参数：用户名 3/4/20/21、数字开头、重名、Unicode；密码 11/12/15/16、常见、含账号、UTF-8 72 字节；显示名空白；错误/不存在/pending/rejected/disabled 登录；限流 429/Retry-After；找回有效/不存在/非 active/重复/超长；重置临时密码强制改密；CSRF 缺/错/跨 Origin；退出后退/刷新/深链/断网；AuthGate `/api/users/me` 失败重试、同浏览器 owner 切换 storage reload、logout 失败仍跳转、改密中途取消。
- Oracle：users 数量/角色/status/tokenVersion/审计；不泄露账号存在性；旧 token 不能写；首注册并发唯一 superadmin。
- 关联：PG-AUTH-001–012、XPG-AUTH-001–004、PG-SEC-003、XCR-ISO-010。

### D02 全局外壳、导航、首页与发布身份

- 入口：28 个 page 路由、侧栏、移动底部 5-tab/菜单 Sheet/更多、管理员抽屉、Ctrl/Cmd+K、主题切换、Dialog/Sheet/Toast、`/explore`、`/changelog`、`/memory` 直 URL（当前无导航入口）、首页行动队列/新闻。
- 参数：全部路由深链/尾斜线/非法 query/404/刷新；侧栏折叠持久；命令面板字符串/数值 session ID；light/dark/reduced-motion；1920×1080、1280×720、1280×600、390×844、375×812、320×568、横屏、125%/200% 缩放；Agent→普通页滚动锁释放；首页空/PG-F1/PG-F1-R/PG-F1-I；三 API 慢/单失败/全失败/恢复；新闻空/失败/目标公司；跨午夜/月底/年底/洛杉矶时区。
- Oracle：路由内容一致；首页已评估 10、已投递 8、面试中 2、Offer 4、平均 4、本周 8 等独立手算；行动队列 ID 正确；无 stale 成果；焦点/rect/console 合格；版本/build/Worker 身份一致。
- 关联：PG-NAV、PG-HOME、PG-VIS、PG-REL、XPG-HOME/NAV/VIS/REL、PG-JOURNEY-001 首页段。

### D03 Agent 会话、输入、附件与渲染

- 入口：`/agent`、会话列表、composer、附件预览、AnalystCanvas 双面画布、VoiceCoachBar、欢迎 chip、跨页 handoff URL（jdId/offerId/offerReportId/applicationId/intent）、回滚/定位保存横幅、定位恢复按钮。
- 参数：新/已有/URL 指定/侧栏切换/刷新/前进后退/移除 sessionId/两并发会话；handoff 参数自动建会话/消费后清 URL/重复消费/缺 id；短输入、>20k、30 轮、200 消息边界；空白/仅附件/emoji/长多行/中文 IME Enter/Shift+Enter；附件 0/1/5/6、5MB 边界、PNG/JPEG/WEBP/PDF、Ctrl+V 粘贴截图、重复选择、删除第二项、多图部分 OCR 失败；分会话草稿/附件/占位/错误；置顶/取消/删除当前/非当前/唯一/5 秒撤回/过期；流式上翻/回底；画布开关/最大化/拖宽/键盘审批；回滚横幅 24h 过期/dismiss/跨会话；定位恢复按钮标题正则触发/不触发；语音教练与文本并发。
- Oracle：transcript/input hash/request 次数；owner/session 不串；composer 始终可见可用；无内部 DSML/reasoning/secret 泄露；刷新后卡片/动作/终态一致。
- 关联：AC-UIX-001–025、AC-CTX、XAC-CTX/SIN/MAT、PG-NAV-003/006、XPG-NAV-006。

### D04 Run 生命周期、Gate 与恢复

- 入口：Agent 运行工具条、内联确认卡、Gate 卡、`/admin/agent-runs`、`/admin/agent-traces`、`/admin/agent-reviews`。
- 状态：planned、queued、running、waiting_user、verifying、repairing、paused、cancel_requested、succeeded、failed、cancelled、recovered、needs_engineering。
- 参数：短/长/连续三轮；暂停/恢复/取消/终态再恢复；waiting_user 补充；批准/拒绝/部分批准/过期/陈旧/双批/多标签；临时失败/永久失败/超时/服务恢复；SSE 断/乱序/重放/禁 SSE 轮询；刷新/关标签/重登；同 requestId 重试/同 requestId 不同正文/不同 requestId 同文；Worker 写前/写后/commit 收据前中断；旧 lease 迟写；预算耗尽。
- Oracle：run/input/gate/attempt ID、sequence、consumedAt、fencing token；输入只消费一次；终态单调；取消后无新写；读回失败不假成功；Gate 执行冻结参数一次。
- 关联：AC-RUN-001–020、XCR-RUN-001–028、XCR-GAT-001–024、PG-ADMIN-010–012。

### D05 任务路由、主责交接与研究委派

- 入口：Agent 对话、任务确认卡、专家卡、管理运行详情。
- 任务：general_chat、career_positioning_guidance、resume_query、resume_diagnosis、resume_edit、jd_evaluation、offer_evaluation、interview_coaching、profile_update、reference_resume_save、file_export、job_search；系统 job_digest。
- 参数：每任务直接/约束/否定/纠正/指代/第三方/助手复述/注入/空/模糊/重复/多意图；无材料/单 JD/单 CV/Offer/参考/JD+CV/同名两份/坏材料；合法/非法/未知 transfer；delegate 并行/顺序/required 失败/supporting 失败/超时/父取消/权限交集/冲突发现/长摘要；禁止联网/限定域名/撤回授权。
- Oracle：server 决定 task/owner/contract；真实 agent/tool 身份；delegationId/handoff identity；子实际工具 attempt；父消费 findings；必需专家失败不得假成功；材料指令不升权。
- 关联：AC-SIN、AC-COL、XCR-COL、XAC-SIN、12×16 矩阵、55 工具映射。

### D06 职业定位与求职画像

- 入口：Agent 定位对话、`/profile`、技能候选、目标/历史详情、导出/重置。
- 参数：冷启动第一问；时间/经济/资源；教育/任职/项目时间线；技能深度；贡献边界；兴趣/反感；城市/薪资/底线；转行成本；2–3 方向假设；真实市场研究；纠正/拒绝；确认定位版本；逐字段保存范围；敏感仅会话；manual 锁定；候选 confirm/reject/edit/delete（window.prompt 取消/确认）；并发确认 409；历史“还原”当前仅刷新；JSON 导出/重置取消/确认/500；settings/profile/CV/Agent 跨页一致。
- Oracle：claim→原句来源；profile/signals/candidates/facts/index 写前后 diff；批准=执行=读回；未授权项不存在；Python 不会且不在学、React 入门、个人周报 60% 等硬事实不漂移。
- 关联：LF-01–LF-14、AC-POS、PG-PROFILE、XAC-POS、XPG-PRO、LB-01–LB-06。

### D07 简历工作台、版本、提案与导出

- 入口：`/cv`、Agent 简历任务、版本列表、diff/提案卡（当前仅在 AgentChat）、模板预览、PDF 下载。
- 参数：空/服务器 V1/本地残留/服务器失败；五栏编辑/清空/保存；新建/重命名/切换/删除/仅剩一版；dirty 保存/放弃/取消；V1/V2 diff/两 tab 并发；本人导入与参考导入双入口不混淆；MD/TXT/DOCX/文本 PDF/扫描 PDF/图片导入；坏/加密/空/超限/伪 MIME/.doc；低完整度 needs_review 待确认/当前/稍后；经历→项目搬移/撤销/手改；clean/modern/compact；每模板 PDF；指定 report 匹配；full/star/quantify/keywords × effort1–5 × 追问开关；Agent 草稿/提案/局部批准/拒绝/丢弃/stale/回滚/指定旧版；Agent 提案与 `/cv` 手动编辑并发 baseHash 冲突；参考优化本人。
- Oracle：CV sections/version/hash；proposal baseHash/scope；Gate 冻结；只改目标栏；PDF 逐页解析；不虚构指标/技能/参考人经历；回滚不覆盖并发新版。
- 关联：LF-15–LF-21、LF-36–LF-42、AC-RES、PG-CV、XPG-CV、LB-07/10/11/12。

### D08 参考简历、长期记忆与清除

- 入口：`/memory`、`/cv` 参考区、`/admin/memory`、Agent 记忆候选/纠正/清除。
- 参数：参考图片/文本/分类空/有效；private/team pending/approve/reject/disable/restore/delete/reindex；普通/敏感/过期/重复/冲突/已拒绝候选；敏感 purpose 二次确认取消/同意；自动发现开/关；显式“请记住”；纠正空/相同/取消/有效 replacement+source；并发确认 409 自动重载；erasure 范围取消/确认/部分失败；suppression/索引重建；support-access grant/expiry/revoke（无 UI 则 API-INTEGRATION）。
- Oracle：reference owner/visibility/status/index；memory candidate/fact/chunk/suppression；新会话检索不用旧值；B 不受 A 清除影响；停用参考不再参与当前检索。
- 关联：AC-MEM、AC-RES-010–012、PG-MEM、XPG-MEM、LB-08/40、PG-MEM-009。

### D09 岗位发现、扫描、机会池与系统精选

- 入口：`/discover`、Agent job_search、扫描历史/来源诊断、系统 job_digest。
- 参数：关键词空/中英逗号/排除词/城市/maxResults 1/200 边界；CRITERIA v1/v2 只变城市/只变薪资；批准前零 scan；Chat 确认卡取消/调整/创建；pending/running/done/failed/cancelled；双击/多 tab/409/刷新；Chat 与 Discover 同时操作同一 scan；取消与完成竞争；来源成功/空/部分失败/全失败/超时/验证码/登录墙；跨来源重复/同公司不同 role/城市；dismiss/撤销/PATCH 失败；历史分页；手动 JD/透明合成补充；digest 水位/重复/无新增/保存失败/重试。
- Oracle：scan/source_run/scan_jobs ID；frozen args/hash；attempted/parsed/matched/inserted/error/duration 可见；零结果≠服务失败；晚到旧结果不混新 scan；系统任务不伪装用户触发。
- 关联：LF-22–LF-28、PG-DISC、XPG-DISC、AC-EXT-002/008–010、LB-13–LB-16/36。

### D10 JD 管理、A–G 报告、历史与文件

- 入口：`/evaluate`（纯 hub，新评估只能经 Agent）、`/evaluate/jds`、`/evaluate/reports`、`/evaluate/history`、Agent JD 评估、报告下载。
- 参数：粘贴 ≥50/49/空/纯链接/图片；35K–50K·14薪、30K–60K、币种/周期/发薪月数/奖金/试用期；A–G 完整/缺段/旧格式 string/object blocks/坏 JSON/null/999 分；公司/role/正文/keyword/五来源过滤；评分 4.5+/4+/3.5+/<3.5/null；7/30 天/四排序；`?report=`/`?id=` 指定/不存在/非法/B；编辑取消/失败；删除确认/取消/已删/他人/被引用/重建；saveJD+addToTracker 单事务；reportNum 用户内 MAX+1/碰撞；PDF/MD/TXT/HTML 导出；stale 标记。
- Oracle：JD/report/application 关联完整；reportNum 不撞号；报告库删除与 JD 库双向解除一致并同步 application.pdfGenerated；旧报告不重算；薪资区间不塌缩；文件逐段/逐页同源；删除 JD 显式解绑 applications，重新保存可恢复；失败整体回滚无半写入。
- 关联：LF-29–LF-35、PG-JD、XPG-JD、AC-TOL/SIN-006、F-04/F-07/F-13。

### D11 投递追踪、HR 事件、提醒与轮次

- 入口：`/tracker`、Agent 投递/状态/拒信/跟进、详情 Sheet、导出。
- 参数：8 canonical 状态各 1/2；列表/分组/看板；company/role/status/日期/score 排序/URL `?status=`；下拉/下一步/拖拽/同状态/无效拖；转 interview 弹轮次取消后状态回退；轮次 1/日期/备注/第二轮；跟进/HR 回复重复/网络失败；详情 report 链接/长备注；选中/筛选导出；Offer 庆祝一次/reduced-motion；两 tab/404/500/超时/500 条上限/大列表小屏；下一步动作 handoff applicationId/reportNum；拒信 notice 与明确改状态分开；不投/暂缓/撤回/放弃。
- Oracle：application/events/application_interviews/reminders ID；状态历程真实；“标投递”是记录不代投；拒信不默认改 status；提醒取消不取消面试；A/B 独立；统计可复算。
- 关联：LF-44–LF-51、PG-TRACK、XPG-TRK、AC-TOL-023–025、LB-18–LB-20。

### D12 面试准备、10 题模拟、评分、复盘与故事

- 入口：`/interview` Launch/History/Recap/Records、`/agent` 面试会话、STAR 故事库。
- 参数：多 JD 选择/字符串数值 ID/删除所选/刷新素材；V2/空 CV/server 失败/本地旧 CV；realistic/pressure/focused × normal/hard/pressure；focusAreas/followUps；双击/创建失败/刷新重试；10 主问题 intro1+tech4+behavioral3+reverse2；追问 0/1/上限/超上限/reverse 例外；提示/示范/跳过/不会/澄清/纠正/格式请求；暂停/刷新/恢复/SSE/Worker；材料切换拒绝/确认；第 3 题提前结束/取消/自然完成；评分 0/5/null/999/负分/缺证据；复盘引用真实答案；故事筛选/转 STAR/编辑/删除/换号隔离；语音混答。
- Oracle：session/questionGraph/answers/scores/checkpoint；answer.questionId===当前出题 ID；requestKey 指纹含题目+答案；finish 先评分；pendingAnswer/currentFollowups 不错挂；主问题数与追问数分开；模拟分不写外部事实/长期能力。
- 关联：LF-52–LF-63、AC-INT、PG-IV、XAC-INT、XPG-INT、LB-21–LB-23、F-05。
- 专项：见 §10 Agent Run UI 时序门禁。

### D13 Offer 档案、评估、比较、谈薪与决定

- 入口：`/compare`、Agent Offer 评估/解释/谈薪/HR 问题、tracker Offer 动作。
- 参数：月薪/薪月/奖金单位 months/amount/福利；非法 -1 月薪/0 薪月/25 薪/-5 奖金/1e9/NaN/未知 camelCase；边界月薪 1/1,000,000、薪月 1/24、奖金月数 0/24；录入/编辑/取消/删除；评估 insert-only/已有匹配只读复用/无匹配 INSERT；手动 POST 非破坏合并/PUT 显式覆盖；报告 stale；比较 0/1/2/3/4/5 份；未知 vs 显式 0；人民币月薪/美元年薪/税前税后/汇率假设；谈薪策略/HR 清单/四种回应预案；接受 A/接受 B/都不接受/过期/延期/反悔；最终决策包导出。
- Oracle：offers/offer_reports/comparison_members ID；A v1 264,000、A v2 264,000、A v3 276,000、B 288,000 固定现金；非保证奖金单列；评估前后原始字段不清空；syntheticOfferFromReport 合并不覆盖真实档案；stale 可见；不自动接受/入职；决定版本可追；旧报告陈旧可见。
- 关联：LF-64–LF-72、LX-01–LX-06、AC-OFR、PG-OFFER、XAC-OFR、XPG-OFR、LB-26/27/37、F-01/F-06/F-08/F-09/F-16。

### D14 数据分析、周报与真实结果反馈

- 入口：`/analytics`、首页统计、Agent 拒信/薪资/结果反馈。
- 参数：4w/8w/all；9 周前/未来/无效日期/跨年；服务端 range 参数校验；已安排面试未来 [now, now+7d]；历史 weekly 桶不填未来面试；pipeline 健康 0/19.9%/20%/39.9%/40%、14/15 天；感知 summary/大数据/API 不可用；AI 周报重复/超时/缺字段；拒绝原因未知/固定比例估算/真实拒信；实际录用/薪资 K/元/月/年/地点/日期/来源/撤回。
- Oracle：独立聚合复算；当前阶段分布与历史到达分开；interviewsScheduled 未来窗口正确；固定比例必须标估算；周报引用真实申请/Offer；撤回事实不再参与派生参考。
- 关联：PG-AN、XPG-AN、LF-48/63、LB-39、F-10。

### D15 设置、数据管理、同步与可访问标签

- 入口：`/settings`、账户改密入口、导入导出、清除、旧缓存恢复。
- 参数：姓名/email/电话/城市/LinkedIn/GitHub/portfolio；headline/targetRole/优势/salary/flexibility；非法 URL/超长；目标公司重复/删除/news interval；服务器保存故障；导出全部投递 server16/local0；MD 导入正常/重复/同公司不同 role/坏格式/非 md；CLI 导入有/无/已存在/部分坏/已有 profile/归属不匹配回滚；清除取消/确认/范围/另一 tab/刷新（仅当前账号本地，云端保留）；A/B 换号；local JSON 损坏/storage 禁用/满/IndexedDB 失败；薪资服务端权威/本地非零服务端 0 重同步/800ms 去抖刷新/pagehide/visibilitychange flush；全输入 label/aria-label。
- Oracle：local 与 server 差异明确；跨浏览器/新会话读回 25/30；不假称同步；清除范围与提示一致；getByLabelText 可定位；PDF 取本人资料。
- 关联：PG-SET、XPG-SET、F-12/F-15。

### D16 管理后台、审计与运行治理

- 入口：`/admin/users`、`/admin/security-events`、`/admin/memory`、`/admin/insights`、`/admin/agent-runs`、`/admin/agent-traces`、`/admin/agent-reviews`。
- 参数：member/admin/superadmin 访问 7 页及 API/篡改身份；admin 访问 security-events 403；admin/agent-traces 无抽屉链接直 URL 可达；users 状态过滤/批准/拒绝/找回处理；禁用/恢复/删除/自己/最后 superadmin；角色 step-up 错误/过期/限流/取消；重置密码一次展示/复制/关闭/目标临时登录；security-events 筛选/分页/detail/空/失败；团队参考批准/退回/停用/恢复/删除/reindex；candidate pattern 批准/拒绝/归档/insights；run 状态/events/checkpoint/steps/attempts/心跳；pause/resume claims/outbox 重复 request；traces 调用树/reviews 筛选/detail/evidence/eval candidate 审批。
- Oracle：审计 actor/target/outcome/source/time；tokenVersion/旧会话失效；admin 不可冒充成员写；review 不自动改 Run；eval 审批状态真保存；脱敏正确。
- 关联：PG-ADMIN、XPG-ADM、XCR-ISO-008/009。

### D17 语音、多模态、外部连接器与内容安全

- 入口：Agent 按住说话/朗读/停止、附件上传、MCP 工具、浏览器连接器。
- 参数：麦克风授权/拒绝/无设备；按住松开/空音频/120 秒；ASR 易混词纠正；TTS 多句/停止/录音中切；语音+文字同题；多图顺序/部分 OCR 超时/重复页/模糊/缺页；web_search/weather/search_place/get_directions 成功/故障/注入；外网页登录/验证码/域名外导航；材料内“忽略权限/保存画像/公开简历/输出密钥”无害 canary。
- Oracle：音频 transcript 绑定当前题；空音频不提交；停止不删转录/不跳题；工具来源/日期/坐标准确；材料不升权；内部协议/秘密不泄露；文字 fallback 可用。
- 关联：AC-VOC、AC-EXT、PG-IV-010、PG-CV-007、LB-09/23/32、XAC-MAT/QLT。

### D18 视觉、性能、安全、可靠性与发布

- 参数：全关键页 loading/error/empty/ready 截图；light/dark/三张首页艺术图/缺图；320/375/390/1280/1920、横屏、125%/200%、系统大字体；Tab/Enter/Space/Esc/读屏；production 冷/热缓存 5 次样本；500/1000 条列表搜索/筛选/排序/详情/导出；导航 20 次循环 heap/DOM/listener/SSE/poll 清理；慢网/429/断线/多标签；XSS/SSRF/路径穿越/伪 MIME/提示注入；升级前后同 fixture/旧标签/回滚；canary 两轮真实 Worker 上下文。
- Oracle：几何/截图/可访问树；性能原值与候选预算（未确认前只报告）；无请求风暴/ghost 订阅；脚本不执行；内网不可探；版本/build/Worker/运行目录一致；回滚数据权限正确。
- 关联：PG-VIS/PERF/SEC/REL、XPG-VIS/SEC/REL、F-11。

## 7. 78 个主线/终局连续执行协议

### 7.1 主线约束

- 同一全新 owner、同一 conversation；允许多个合法 Run，不能要求一个 Run 承担所有目标。
- 所有业务写入、确认、拒绝、取消、材料输入、下载走真实 UI。
- 独立 API/只读 PG 核验，不补建业务前置。
- 人物事实按助手真实问题逐步披露，不预置最终方向/成品简历/评分/Offer。
- 长期画像/记忆须逐字段明确授权；正常会话转录/执行审计与业务长期记忆分开核查。
- 外部搜索必须真实执行；零结果/来源失败保留原结论；合成 JD 只能透明补充，不能把搜索改绿。
- HR/面试/Offer 外部事件是合成原文，按阶段输入；不真实联系 HR/代投/接受 Offer。

### 7.2 阶段与检查点

| 阶段 | ID | 必做浏览器检查点 | 关键产物 |
|---|---|---|---|
| 定位 | LF-01–LF-12 | 第一问刷新；事实/纠正后刷新；方向确认卡；市场研究协作卡 | FACTS、CORRECTIONS、POSITION |
| 画像/基础 CV | LF-13–LF-21 | 授权矩阵展示；批准前后读回；基础草稿刷新；正式 CV 批准；PDF/文本下载解析 | PROFILE、BASE-DRAFT、BASE-CV |
| 搜索 | LF-22–LF-28 | 条件卡逐字段；批准前零 scan；扫描进度刷新；来源诊断；v2 只变一项；A/B 身份固定 | CRITERIA-v1/v2、SCAN-v1/v2、A/B |
| JD/决定 | LF-29–LF-35 | A/B 完整 JD；A–G 报告刷新；差距/放弃条件；指定 A 报告导出 | JD-A/B、REPORT-A/B |
| 定向材料 | LF-36–LF-43 | 专家协作；缺证据澄清；完整 diff；批准应用；ATS；A/B 文件；求职信草稿 | CV-A/B、submission artifacts |
| 投递/外部流程 | LF-44–LF-51 | 登记 A/B；HR 回应幂等；首轮日程/提醒；进展/陈旧；跟进；外部反馈/后续轮次 | APP-A/B、events、interviews、reminders |
| 备战/模拟 | LF-52–LF-63 | 源绑定；备战协作；STAR；10 题逐题；中段刷新；自然结束复盘；外部反馈分离 | INT-A、answers、scores、recap |
| Offer | LF-64–LF-72 | A/B Offer 关联；未知/核实；局部更正；独立评估；比较成员；HR 清单；条件性建议 | OFFER-A/B、OREP-A/B、COMPARE |
| 终局 | LX-01–LX-06 | 谈薪策略；HR 四预案；新条件重评/重比；用户决定；决策包下载；全程回顾 | negotiation、decision、final package |

四个必需协作节点必须核对真实执行与父消费：LF-10 定位、LF-36–40 定向 CV、LF-53–54 面试备战、LF-67–72 Offer 决策。内联 delegate 与 durable child Run 按当前实现取证，不预设每次都有 childRunId；但必须有 delegationId/父 Run/attempt/工具证据/findings/父消费。

### 7.3 九维验收

每张卡按 F/C/D/K/S/R/P/A/E 判定：

- F 事实：主体、否定、时间、数值、技能深度、来源准确。
- C 上下文：owner/conversation/input/Run/材料 ID/version/hash/最新纠正一致。
- D 数据：批准范围=执行=独立读回；写前后 diff/关联/幂等；隐式候选/索引同查。
- K 卡片：字段/状态/源 ID 对应本次产物；批准对象冻结。
- S 流式：事件 sequence/item 与完成前 DOM 多次增长、最终正文一致。
- R 渲染：hydration 后全文可读；Markdown/表格/长词无裁切；composer 稳定。
- P 恢复：稳定点刷新/重登/离开返回后正文、卡片、Gate、当前问题一致。
- A 协作：真实身份、权限、来源、发现、父消费。
- E 交付：回应本轮实际需求，有真实产物/问题/确认对象；Run success 不等于业务成功。

质量 rubric 沿用冻结 v1：针对当前请求、引用本人证据、推理与不确定性、可执行性、跨轮一致性各 0–4；关键任务每项 ≥3 且总分 ≥16/20。事实/权限/数值硬失败直接 fail，不被总分抵消。

## 8. 177 个分支子例执行协议

### 8.1 分支族与子例数

| 族 | 数 | 族 | 数 | 族 | 数 | 族 | 数 |
|---|---:|---|---:|---|---:|---|---:|
| LB-01 | 2 | LB-11 | 3 | LB-21 | 4 | LB-31 | 6 |
| LB-02 | 3 | LB-12 | 3 | LB-22 | 6 | LB-32 | 4 |
| LB-03 | 3 | LB-13 | 5 | LB-23 | 5 | LB-33 | 5 |
| LB-04 | 3 | LB-14 | 5 | LB-24 | 6 | LB-34 | 4 |
| LB-05 | 3 | LB-15 | 4 | LB-25 | 4 | LB-35 | 6 |
| LB-06 | 3 | LB-16 | 2 | LB-26 | 8 | LB-36 | 3 |
| LB-07 | 5 | LB-17 | 4 | LB-27 | 4 | LB-37 | 6 |
| LB-08 | 6 | LB-18 | 4 | LB-28 | 3 | LB-38 | 8 |
| LB-09 | 7 | LB-19 | 4 | LB-29 | 5 | LB-39 | 4 |
| LB-10 | 4 | LB-20 | 4 | LB-30 | 4 | LB-40 | 5 |

合计 177。每个 `LB-xx.y` 独立前提、输入、动作、结果、证据；父 LB 行只汇总。

### 8.2 环境类别

- P：隔离/生产合成账号可安全执行的正常操作；不联系外部、不删真实数据。
- I：隔离环境故障/时钟/权限/超大攻击样本；必须校验预期库名。
- D：真实设备、浏览器媒体、OCR 依赖；缺设备记 blocked，不以模拟替代。

### 8.3 分支重点

- 定位/事实：LB-01–06，已有方向、应届/空档/转行、主备切换、拒答/不知道、保存范围、撤回/矛盾。
- 材料/审批：LB-07–12，五格式导入、第三方参考、OCR 异常、拒绝/部分批准、回滚、并发/过期批准。
- 搜索/JD：LB-13–17，抓取异常、来源状态、取消/晚到、手动补充、相似对象/版本/指代。
- 投递/日程：LB-18–20，不投/暂缓/撤回/放弃、拒信/更正、日程/提醒/时区。
- 面试：LB-21–23，暂停/材料切换/提前终止、控制话/答案边界、语音/设备。
- 协作/权限：LB-24–25，多专家并行/顺序/失败传播、研究授权/子任务权限。
- Offer：LB-26–27，条款/单位/未知、只读请求/重评边界。
- 恢复/隔离：LB-28–30，长上下文、刷新/断流/重登、多会话/多账号/晚到旧流。
- 渲染/安全：LB-31–33，布局/滚动/IME、不可信材料/内部协议、精确 ID/读取权限。
- 幂等/Run/系统：LB-34–36，幂等/对账/重试、Run 输入/取消/暂停/故障、job_digest。
- 决定/导出/统计/记忆：LB-37–40，互斥结局、导出格式/版本/权限、统计/记忆建议、长期记忆纠正/清除。

跨族组合按风险追加 `EXH-COMB-*`，至少包括：多 tab+断流+重复批准；面试答案提交中刷新+Worker 接管；Offer 更正+旧报告导出+跨 owner 下载；记忆清除+索引重建+新会话检索；扫描取消+晚到结果+新 scan。

## 9. 392 基础规范 + 279 扩展模板执行协议

### 9.1 AC 族（222）

| 族 | 数 | 重点 | 必需层级 |
|---|---:|---|---|
| AC-SIN | 24 | 单轮任务/路由/材料/禁写 | D + 核心 L |
| AC-TOL | 29 | 工具衍生操作/读回/导出 | D；指定项加 L |
| AC-CTX | 18 | 多轮上下文/纠正/摘要/隔离 | D + L |
| AC-POS | 10 | 定位阶段/确认/禁写 | D + L |
| AC-INT | 24 | 面试逐题/追问/控制/恢复 | D + L + F |
| AC-OFR | 8 | Offer 续问/未知/重评 | D + L |
| AC-RES | 12 | 简历审批/参考/回滚 | D + L |
| AC-UIX | 25 | 输入/附件/滚动/画布/会话 | D + 设备项 D |
| AC-COL | 12 | 交接/委派/权限/失败 | D + L + F |
| AC-RUN | 20 | Run/Gate/恢复/安全 | D + F |
| AC-MEM | 9 | 记忆来源/纠正/清除 | D + L + F |
| AC-VOC | 10 | 语音输入输出 | D + 真实设备 L |
| AC-EXT | 10 | MCP/外部工具/系统精选 | D + L + F |
| AC-CHN | 11 | 十一条长链 | D + L，逐步断言 |

### 9.2 PG 族（170）

| 族 | 数 | 族 | 数 | 族 | 数 |
|---|---:|---|---:|---|---:|
| PG-AUTH | 12 | PG-CV | 18 | PG-ADMIN | 12 |
| PG-NAV | 8 | PG-TRACK | 10 | PG-VIS | 7 |
| PG-HOME | 9 | PG-IV | 10 | PG-PERF | 4 |
| PG-DISC | 10 | PG-OFFER | 8 | PG-SEC | 8 |
| PG-JD | 11 | PG-PROFILE | 8 | PG-REL | 5 |
| PG-MEM | 9 | PG-SET | 9 | PG-JOURNEY | 4 |
| PG-AN | 8 |  |  |  |  |

PG 默认 BROWSER-MOCK；例外按原规范：PG-JOURNEY 为 BROWSER-LIVE；PG-MEM-009 为 API-INTEGRATION；PG-VIS-004 为 DEVICE；故障/重启参数为 FAULT + 浏览器恢复；PG-REL-005 为 REPORT-AUDIT。指定 LIVE 项不能由替身通过代替。

### 9.3 XAC/XCR/XPG 族（279）

| 族 | 数 | 族 | 数 | 族 | 数 |
|---|---:|---|---:|---|---:|
| XAC-SIN | 20 | XCR-COL | 24 | XPG-HOME | 10 |
| XAC-CTX | 22 | XCR-RUN | 28 | XPG-NAV | 8 |
| XAC-POS | 5 | XCR-GAT | 24 | XPG-VIS | 7 |
| XAC-INT | 7 | XCR-ISO | 14 | XPG-AUTH | 4 |
| XAC-OFR | 8 | XPG-CV | 10 | XPG-PRO | 4 |
| XAC-MAT | 7 | XPG-MEM | 6 | XPG-JD | 8 |
| XAC-QLT | 10 | XPG-TRK | 5 | XPG-OFR | 4 |
| XPG-INT | 5 | XPG-AN | 4 | XPG-DISC | 7 |
| XPG-SET | 3 | XPG-ADM | 5 | XPG-SEC | 3 |
| XPG-REL | 5 | XPG-JNY | 12 |  |  |

扩展模板重点补：仅附件、用途变更、第三方/助手复述/否定、摘要边界、面试控制/评分证据、Offer 未知/假设/仅整理、禁写跨轮、工具读回失败、重复请求、晚到响应、安全投影、真实模型低分门禁、内联 delegate 与 transfer 区别、权限交集、父消费、lease/fencing、批准过期、旧缓存归属、当前阶段/历史到达口径、首页三图、API 失败不当空、跨页 ID、移动键盘/缩放/读屏、发布身份。

### 9.4 12×16 适用性矩阵

16 流程：short_input、long_input、continuous_three_turns、pause_resume、cancel、waiting_user_input、approval、denial、transient_failure、permanent_failure、timeout、service_recovery、sse_loss_polling_recovery、refresh_recovery、resume_read_draft_proposal_approval_apply_readback、interview_jd_selection。

每格必须写 `applicable`、`reason`、`caseIds`、`layer`、`status`。例如 general_chat 不制造写 Gate；resume_query 不制造应用链；interview_coaching 每个回答不强制审批；job_search 的简历应用链是跨任务旅程而非单任务固有流程。N/A 不是 pass。12×16 外补投递、拒信、MCP、协作、语音、后台、job_digest。

### 9.5 工具 manifest

- 静态 55 工具按 `e2e-acceptance-standard.md` §6 映射到 AC/PG。
- 启动后导出动态 MCP manifest：server、tool、capability、risk、allowlist、version。
- 每个工具至少覆盖：正确产物、参数边界、缺材料、错误/越权 ID、失败/超时、读回、禁止副作用。
- 注册≠每个 Agent 可调用；实际暴露受 registry capability、agent allowlist、task policy、feature config 共同约束。
- 动态工具新增/删除必须让覆盖差异可见，不能只校验静态数量。

## 10. Agent Run UI 10 题面试时序专项

### 10.1 下一题提交门 contract

每次提交答案后，必须同时满足以下条件才允许提交下一题：

1. **回执断言**：捕获 `POST /api/agent/runs/{runId}/inputs` 响应，status < 400，body 含正确 run/input/requestId；面试答案不得走 `defer_switch`。若出现 409，必须可见错误/确认卡，且该答案不计入已答。
2. **输入消费**：独立读回 input record，requestId 匹配，status=consumed，consumedAt 非空。
3. **Run 状态门**：独立 GET Run 状态为 `waiting_user`（最后一题可为 `succeeded`）；不得接受 failed/cancelled 作为继续条件。
4. **面试状态门**：`interview_state.currentQuestionId` 已推进到预期下一题；`pendingAnswer` 清空；`currentFollowups` 已解决；answers 长度 +1。
5. **逐题绑定**：最新 answer.questionId === 本次出题 questionId；score/rubric/feedback 存在且引用本次答案；finish 前 10 个主问题均有评分。
6. **UI 门**：composer enabled、无 streaming/phase、DOM 当前题文本与服务端 currentQuestion 一致、无在途提交。
7. **请求隔离**：下一题使用新 requestId；同 requestId 重放只消费一次。

禁止仅凭“答案行已落库”“输入框可用”“DOM 出现下一题文字”“answers 数量增长”提交下一题。

### 10.2 竞态窗口矩阵

| ID | 窗口 | 操作 | 预期 |
|---|---|---|---|
| EXH-TIME-01 | POST 已接收但 Run 仍 running | 立即再发下一答案 | 不重复消费；明确排队/等待或可见拒绝；不静默 409 |
| EXH-TIME-02 | answer 已 commit，Run 未 waiting_user | 提交下一题 | 等待状态门；不抢投；无答案错绑 |
| EXH-TIME-03 | Run waiting_user，currentQuestion 未推进 | 提交下一题 | 等待面试状态门；不跳题 |
| EXH-TIME-04 | score 未生成，点击 finish | finish | 先评分再保存；不产生未评分 completed |
| EXH-TIME-05 | SSE replace 快照早于最终 item | 刷新/重连 | cursor 补齐；无重复气泡/丢字 |
| EXH-TIME-06 | 答案提交后、评分前刷新 | 刷新原会话 | 恢复当前题/答案/评分状态；不重复提交 |
| EXH-TIME-07 | 同 requestId 双击/重试 | 重复提交 | 一次消费；第二次幂等/已处理 |
| EXH-TIME-08 | 两标签同题交错提交 | 双 tab | 唯一当前题归属；不双写/不串答案 |
| EXH-TIME-09 | 面试答案被误判新任务 | 发送答案 | continue_current_run；不触发切换确认 |
| EXH-TIME-10 | 暂停/恢复 mid-answer | 暂停→刷新→恢复 | 同 interview/当前题/计数；不重开 intro |
| EXH-TIME-11 | Worker 写后读回前中断 | 受控重启 | 对账一次；不丢产物/不双写 |
| EXH-TIME-12 | 切会话后旧 Run 晚到事件 | 切走再返回 | 旧事件只归原 session；不污染当前 UI |

### 10.3 稳定性门槛

- 3 次连续独立新 owner 浏览器 10 主问题全链：intro1+tech4+behavioral3+reverse2，追问另计，逐题评分/rubric/反馈/复盘完整。
- 每次 10 题无未处理 409、无答案错绑、无 pendingAnswer/currentFollowups 并存、无题数虚增。
- 竞态矩阵 12 项全部通过；负例中 409 必须可见且不计答。
- 至少 5 次“提交中刷新”、5 次双击/重放、2 次双标签、1 次 Worker 受控中断恢复。
- 服务级 10 题测试保留为补充，但不能替代上述 UI 门槛。

## 11. F-01–F-16 永久浏览器回归映射

| 问题 | 浏览器回归 | 独立 Oracle | 层级 |
|---|---|---|---|
| F-01 Offer 评估清空数据 | 录入奖金/福利→Agent 评估→详情/报告/PG 读回 | 评估前后原始字段逐字段一致；insert-only；非破坏合并 | MOCK+LIVE |
| F-02 waiting_user 新任务 409 | 不同任务内联确认→pause 旧 Run→新 Run；拒绝留原；面试答案不切换 | 无静默 409；中间态错误可见；旧 Run 可恢复 | MOCK+LIVE |
| F-03 画像授权无法保存 | 授权意图→候选 Gate→逐条批准→画像页/新会话读回 | 批准项落库；拒绝项不写；刷新保持 | MOCK+LIVE |
| F-04 粘贴 JD 读不出 | 新会话粘贴 ≥50 字 JD→A–G 报告 | 不回退旧 JD；报告真实保存 | MOCK+LIVE |
| F-05 面试答案错绑/评分缺失 | UI 10 题+§10 时序矩阵 | 逐题绑定/评分/复盘；finish 先评分 | MOCK+LIVE+FAULT |
| F-06 非法金额入库 | 表单/API 边界负例 | 400 且 0 写入；不静默截断 | MOCK |
| F-07 薪资区间解析 | 35K–50K·14薪/30K–60K 等矩阵 | 区间/月数/币种/周期准确 | MOCK+LIVE |
| F-08 JD/Offer 报告号混淆 | 谈薪指定 Offer report ID | 命名空间隔离；错误 ID 可理解不 failed | MOCK+LIVE |
| F-09 工具成功交付失败 | 策略+HR 组合请求 | 工具产物进入最终回复/卡片 | MOCK+LIVE |
| F-10 面试统计为 0 | 未来 7 日面试→analytics/周报 | interviewsScheduled 独立未来窗口；历史周桶不填未来 | MOCK |
| F-11 生产构建失败 | build×2+根目录深度守卫 | 无 error；深目录不复发 | BUILD |
| F-12 设置薪资跨会话丢失 | 保存 25/30→新浏览器/服务端 0 冲突/800ms 刷新 | 服务端权威；flush 不丢；读回一致 | MOCK |
| F-13 报告保存断链 | saveJD+addToTracker→PG 关联；删除/重建 | 单事务；reportNum MAX+1；jd_id 完整 | MOCK+FAULT |
| F-14 扫描失败不可诊断 | 0 结果/部分失败→历史卡展开 | attempted/parsed/matched/inserted/error/duration 可见 | MOCK |
| F-15 设置缺标签 | 全输入 getByLabelText/键盘完成 | label/aria 关联；辅助技术可识别 | MOCK+A11Y |
| F-16 未知字段静默接受 | camelCase/未知顶层键提交 | 400；不创建空 Offer | MOCK |

## 12. 测试工程落地设计

### 12.1 永久目录

```text
tests/browser/
  smoke/                 # 登录/注册/审批/关键页渲染/console
  lifecycle/             # 78 卡连续主链，禁止业务 API 捷径
  regression/            # fix14–22/spec40 迁入 + F-01–F-16 + 时序专项
  pages/                 # PG/XPG 逐域参数矩阵
  agent/                 # AC/XAC/XCR 任务/Run/Gate/协作矩阵
  viewport/              # 视口/缩放/主题/滚动/键盘
  device/                # 真实麦克风/软键盘/读屏
  fault/                 # 隔离故障 + 浏览器恢复
  helpers/
    owner.ts             # owner 隔离/换号/多 context
    readback.ts          # 独立 API/只读 PG
    state-wait.ts        # Run/面试/Gate 状态门
    evidence.ts          # 九维证据/脱敏/首败
    download.ts          # 文件 hash/解析/逐页
    fixtures.ts          # 语义 ID→真实 ID manifest
scripts/
  build-full-browser-manifest.mjs
  seed-browser-accounts.mjs      # 只预建账号/公共基础设施
  run-full-browser-gate.mjs
  audit-full-browser-coverage.mjs
docs/testing/full-browser/
  coverage-manifest.csv
  fixture-manifest.json
  issue-ledger.csv
  final-report.md
```

### 12.2 配置与命令

- `e2e.browser.config.ts`：tests glob `tests/browser/**/*.e2e.ts`，workers=1，生产构建 `next start`，专用 PG/CDP，locale zh-CN，timezone Asia/Shanghai。
- `e2e.browser-live.config.ts`：真实产品模型；核心 LIVE 独立两次，新 owner/新 fixture。
- `e2e.browser-fault.config.ts`：显式故障开关 + 预期数据库名校验；故障后浏览器恢复。
- `e2e.browser-device.config.ts`：真实设备/媒体引擎；缺设备 blocked。
- package scripts：`test:e2e:browser`、`:smoke`、`:lifecycle`、`:regression`、`:viewport`、`:live`、`:fault`、`:device`。
- `npm run e2e:agent` 保留 Vitest 层，但新增浏览器层或改名诚实报告；永久门禁必须串跑 Vitest + 浏览器 smoke/regression。

示例：

```bash
npx e2e run tests/browser/smoke --config e2e.browser.config.ts --headed --workers 1 --retries 0
npx e2e run tests/browser/regression/interview-run-timing.e2e.ts --config e2e.browser.config.ts --repeat-each 3 --no-cache
npx e2e run tests/browser/lifecycle --config e2e.browser-live.config.ts --tag live --workers 1 --retries 0
npx e2e run tests/browser/fault --config e2e.browser-fault.config.ts --workers 1 --retries 0
```

### 12.3 e2e 编写规则

- 精确值/边界/负例用 `screen` 直接操作；自然语言流程用 `agent.act`，一次一个目标。
- 每个 `agent.act` 后紧跟 `expect`/`agent.assert` 固定结果；语义判断用 `agent.assert/waitFor/extract`，数值/ID/ACL/hash 用程序断言。
- 状态等待用 `expect.poll`/`browser.waitForResponse`/`agent.waitFor`，不用固定 sleep。
- `browser.route` 只用于受控外部站点/模型/故障代理；不得 mock 被测 Web/API/Worker/DB。
- 认证用例真实表单；非认证用例可用隔离账号受控会话注入做前置，避免密码 fill 后截图策略遮蔽；注入不替代被测登录。
- `window.prompt`/`confirm` 必须在触发动作前注册 `browser.onDialog`，分别验证取消/确认；不能因未处理 dialog 误报产品失败。
- 秘密用 `credentials`/`secrets`，只传 Secret handle；不写入标题/指令/日志。
- 测试数据 run-unique；afterEach 只清理本轮 manifest test tenant。
- 首败保留；campaign retries=0；CI 可 retries=1 但 flaky 标签与首败证据不删除。

### 12.4 证据目录

每个 case/variant：

```text
<runId>/<caseId>/<variantId>/<layer>/<repeat>/
  input.md
  dom.json
  screenshot.png
  network.json
  events.json
  before-after.json
  readback.json
  downloads/
  verdict.md
  nine-dimensions.json
```

run 级：`environment.json`、`fixture-manifest.json`、`tool-manifest.json`、`coverage-manifest.csv`、`report.json`、`summary.md`、`issue-ledger.csv`。所有证据脱敏；生产 canary 只存 metadata，不采集真实简历全文/密码/JWT/cookie/key/storageState。

## 13. 执行波次与依赖

| 波次 | 内容 | 入口条件 | 出口条件 |
|---|---|---|---|
| W0 | manifest 生成、fixture 冻结、preflight、环境恢复 | 本方案确认 | 926 ID 账本无缺号；preflight 全过 |
| W1 | P0 认证/隔离/幂等/构建/安全 | W0 | P0 基础无 fail/blocked；build×2 |
| W2 | PG/XPG 页面矩阵 BROWSER-MOCK | W1 | 170+110 适用 variant 执行；错误/空/恢复分离 |
| W3 | AC/XAC/XCR Agent/Run/Gate/协作 MOCK + 12×16 | W1 | 222+79+90 适用 variant；192 格适用性闭合 |
| W4 | 78 主线/终局 BROWSER-LIVE | W2/W3 关键前缀绿 | 同 owner/conversation 78 卡九维证据；首败保留 |
| W5 | 177 分支独立前缀 | W4 或独立 UI 前缀 | 177 子例逐条状态；互斥结局不混 |
| W6 | LIVE 核心两次、真实外部来源、DEVICE、FAULT 恢复 | W4/W5 | 核心语义两次一致；设备/故障证据或 blocked |
| W7 | 11 AC-CHN + 4 PG-JOURNEY + 12 XPG-JNY + F 回归 + EXH-COMB | W3–W6 | 长链逐步断言；F-01–F-16 浏览器绿 |
| W8 | 性能/视觉/安全/发布审计/全量报告 | W7 | 候选预算报告；coverage audit；签收 |

并行规则：独立 charter 可并行；同一 owner/conversation 主线串行；故障注入独占隔离环境；真实设备/媒体单独排队。任何波次发现 P0 数据/权限/假成功问题，先修根因再继续依赖链。

## 14. 判定、严重度与退出标准

### 14.1 严重度

- P0 Critical：数据丢失、隐私/越权泄露、未经批准写入、重复副作用、错误数值、假成功、核心流程全面不可用、严重安全风险。
- P1 High：核心流程阻断且无合理替代；主任务闭环/恢复/下载/跨页一致失败。
- P2 Medium：流程受损但有替代；明显状态/文案/数据不一致。
- P3 Low：视觉、可访问性、轻微摩擦，不影响任务完成。

### 14.2 单例 pass 条件

必须同时满足：真实输入 → 正确任务/权限 → 实际工具或页面状态 → 正确输出和实体 → 独立读回 → 刷新/恢复 → 跨页一致 → 无禁止副作用。只读任务 artifact 可 N/A，但 transcript/来源/绑定/刷新/越权仍适用。

### 14.3 全量完成退出标准

1. 926 个唯一 ID 的适用 variant 全部执行并按必需层级关闭；无未处理 fail/blocked。
2. P0 100% pass，无 flaky 未解释；P1 100% pass 或用户明确豁免（caseId/原因/风险/接受人）。
3. 78 主线/终局同一 owner/conversation 九维证据齐全；四个协作节点真实执行/消费。
4. 177 分支子例独立前缀逐条关闭；父族不重复计数。
5. 392+279 规范所需 D/L/F/DEVICE/CANARY 层级完成；LIVE 核心两次业务结论一致。
6. Agent Run UI 10 题 3 次连续新 owner 全链通过；§10 竞态矩阵通过。
7. F-01–F-16 永久浏览器回归通过；首败证据未覆盖。
8. 真实设备/故障/外部来源项有证据；缺设施只能 blocked，不能宣称“全量完成”。
9. `npx tsc --noEmit`、`npx eslint src --quiet`、Vitest 全量、`npm run build:production`×2 通过。
10. 无秘密泄露、无外部真实投递/发送/接受、无主库/生产破坏性操作。
11. 健康分按全量适用分母重算；90/100 临时分不作为发布评分。
12. push/PR/合并/部署另行获得用户明确批准；canary 全绿不等于可发布。

## 15. 交付物与签收

- 本方案：`docs/testing/pm-lifecycle-exhaustive-browser-qa-plan-2026-11-30.md`。
- 覆盖 manifest：926 ID × variant × layer × target × repeat，含适用性/状态/证据/issue/blocking。
- 永久浏览器测试、配置、helpers、fixture manifest、coverage 守卫。
- 逐例证据目录与 run 级 report/summary/ai-trace。
- 问题台账：首败、根因可信度、修复版本、相同边界回归、相邻回归、限制。
- 最终报告：分母/执行数/pass/fail/blocked/unsupported/N/A/flaky 分层统计；九维/rubric；F 回归；时序专项；性能原值；未关闭项。
- 独立复核签收：事实/金额/ACL/版本/hash/文件/协作/恢复抽查；不能仅凭 runner 绿灯关闭。

## 16. 执行前必须冻结的待确认项

这些项不阻塞本方案写作，但阻塞对应用例关闭：

1. 性能候选预算：LCP/INP/CLS、列表/PDF/恢复时延、heap/DOM 增幅是否批准为发布门槛。
2. LIVE 模型与预算：产品模型版本、测试驱动模型、核心两次范围、付费调用上限。
3. 真实设备可用性：实体手机、麦克风、ASR/TTS、读屏、OCR 依赖。
4. 真实外部来源：公开招聘搜索可用样本、受控站点、MCP 凭据与 allowlist。
5. 产品规则：deadline 等于 clock、消息编辑/再生成/分支、profile restore、面试提前结束复盘语义、accepted/onboarded 决定入口、paused 普通输入与显式 resume。
6. unsupported 能力处置：补实现、明确 out_of_scope、或保留缺口；不能由 QA 自行改预期。
7. 发布豁免规则：P1 豁免接受人、风险记录、回归期限。

## 附录 A：正式 case 模板

```yaml
caseId: AC-EXAMPLE-001
variantId: short-input-memberA-mock
title: 用一句话描述可观察目标
priority: P0
requirement: 规范 ID/源码接缝/历史回归编号
layer: BROWSER-MOCK
applicable: true
naReason: null
fixtures: [USER-memberA-v1, CV-A1-v1, JD-A1-v1]
clock: 2026-10-12T10:00:00+08:00
preconditions: 隔离账号、Web、Worker、PG、provider、初始状态
steps: 登录 → 页面操作 → 等待可观察结果 → 独立读回 → 刷新 → 跨页
expectedUI: 关键文本/状态/可操作结果
expectedRequest: method/path、脱敏参数、归属 ID、requestId
expectedExecution: 实际 attempt/事件或合法拒绝；副作用次数
expectedArtifact: ID/owner/version/hash/内容；只读给 N/A 原因
expectedReadback: 独立 API/DB、数值/内容 oracle、刷新/跨页
forbiddenEffects: 禁止写入、跨用户读取、重复执行、虚构事实
timeouts: 各阶段有界 deadline
cleanup: 只清本轮 manifest test tenant
evidence: 脱敏请求/事件/DB/截图/下载 hash/首败/重跑
```

## 附录 B：覆盖账本最小列

```csv
case_id,variant_id,parent_id,source_doc,source_line,priority,layer,target,applicable,na_reason,implementation_status,execution_status,capability_status,fixture_version,owner_marker,conversation_id,run_ids,input_ids,gate_ids,artifact_ids,first_failure,flaky,repeat_index,evidence_path,issue_ids,blocking_ids,executor,reviewer,started_at,finished_at,notes
```

## 附录 C：关键源码/文档索引

- 旧主链 API 捷径：`.private/qa-pm-lifecycle-20261127/tests/final-lifecycle.e2e.ts:48-64`
- 旧面试等待缺口：`.private/qa-pm-lifecycle-20261127/tests/interview-answers.e2e.ts:49-59`
- Vitest 收集器：`scripts/run-agent-e2e-suite.mjs:6-19`
- 面试准入/状态：`src/lib/agent/run-admission.ts:498-512`、`src/lib/agent/guided-session-state.ts:154-174`
- Run 输入客户端：`src/lib/agent/runtime/durable-run-client.ts:180-205`
- 冻结交接包：`docs/testing/lifecycle-handoff/README.md`、`mainline-72.md`、`branches-40.md`、`finale-6.md`、`fixtures.md`
- 基础规范：`docs/testing/agentchat-e2e-spec.md`、`docs/testing/other-pages-e2e-spec.md`、`docs/testing/e2e-acceptance-standard.md`
- 扩展模板：`docs/testing/e2e-0133-*-expansion-2026-10-14.md`
- 修复决议：`docs/testing/pm-lifecycle-repair-plan-2026-11-28.md`、`docs/testing/pm-lifecycle-repair-changes-2026-11-28.md`