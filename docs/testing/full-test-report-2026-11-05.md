# 全量测试问题报告（阶段性）

日期：2026-11-05（Asia/Shanghai）

本报告记录本轮依据交接文档执行的真实浏览器、Worker、PostgreSQL、Redis 和模型测试结果。测试期间没有修改产品代码、没有部署、没有清理生产会话。报告是阶段性结果：78 项生命周期、40 类分支和既有 392 项规范尚未全部执行，未执行项不能计为通过。

**2026-11-05 复核更正：** 本轮登记 14 条观察（E2E-001–014），其中既有产品行为异常，也有测试脚本、环境阻断或待核查项，不能称为 14 个已确认产品缺陷。重新阅读七轮定位的实际回复后，第五轮含无来源薪资和未经证实的经历断言，第四轮存在一次要求一个问题却连续追问多个要点的风险，自动裁判仍判通过；因此撤回此前“七轮定位前缀通过”的业务结论。七轮实际执行过，但内容验收不通过。旧生产台账的 LF-ISSUE-001–007 与本轮观察可能重叠，未经逐项去重不得相加。

## 1. 被测版本与环境

| 项目 | 值 |
|---|---|
| 源码提交 | `5d31262fe36285a081f7947b5953c2ba551bd0c8` |
| 文档提交 | `9fb5aa5` |
| 本地 Web Build | `zsAO9UdQbbw0j9Y3fodlz` |
| 本地入口 | `http://127.0.0.1:38085` |
| 站内模型 | 隔离环境沿用现有配置；面试另测 keyless 与 real 两种模式 |
| 浏览器驱动 | `e2e 0.19.0` + 专用 Chrome CDP；Playwright Chromium 原生启动在本机 `spawn UNKNOWN` |
| e2e 辅助模型 | `mimo-v2.6-flash`，只用于浏览器操作和语义判定 |
| 数据库 | 独立 PostgreSQL：生命周期 `127.0.0.1:45441`，Spec40 `127.0.0.1:55440` |
| Redis | 生命周期 `56385`；Spec40 memory `56340`；FIX22 security `56342` |

## 2. 覆盖范围与实际执行量

| 范围 | 规范数量 | 本轮实际情况 |
|---|---:|---|
| 生命周期主线 | 72 | 只执行定位前缀：原始首条 1 项，七轮定位前缀 1 项；未覆盖完整 LF-01–72 |
| 终局扩展 | 6 | 未执行 |
| 分支族 | 40（177 个子案例） | 未完成矩阵执行；部分账号隔离、恢复、权限分支由 FIX22/Spec40 覆盖 |
| AgentChat 基础规范 | 222 | 未完成逐 ID 执行 |
| 其他页面基础规范 | 170 | 未完成逐 ID 执行 |
| AgentChat + 其他页面 | 392 | 未完成逐 ID 执行 |
| Vitest/集成回归 | 2998 | JSON 报告为 `2661` 通过、`0` 失败、`334` pending；报告 `success=true`，但进程因生成报告时仍有测试运行的内部警告退出码为1，pending不计通过 |
| 浏览器/Worker 场景 | 22 次执行记录 | 通过、失败、阻断见下表 |

### 浏览器场景结果

| 套件 | 结果 | 证据 |
|---|---|---|
| LF001 原始首条 | 通过 | `.private/lifecycle-repair/accepted-LF001-strict/` |
| 定位七轮前缀 | 实际执行7轮；runner 报通过，人工复核内容失败（E2E-012–014） | `.private/lifecycle-repair/full-lifecycle-prefix-final.log`、`browser-dialogue.json` |
| FIX-14 语音录音 | 失败 | `.private/lifecycle-repair/full-fix14.log` |
| FIX-16 回复投影 | 通过 | `.private/lifecycle-repair/full-fix16.log` |
| FIX-17 会话置顶/草稿 | 失败 | `.private/lifecycle-repair/full-fix17.log` |
| FIX-18 报告深链 | 通过 | `.private/lifecycle-repair/full-fix18.log` |
| FIX-19 投递状态 | 失败 | `.private/lifecycle-repair/full-fix19.log` |
| FIX-20 分析统计 | 通过 | `.private/lifecycle-repair/full-fix20-cdp.log` |
| FIX-22 账号隔离 | 干净 fixture 下 5 项均通过；重复运行会污染注册账号 | `.private/lifecycle-repair/fix22-registration-fresh.log`、`full-fix22-fresh2.log` |
| 基础登录页 | 3 项通过 | `.private/lifecycle-repair/full-example-cdp.log` |
| Spec40 账号/旧 CV | 1 通过、1 失败 | `.private/lifecycle-repair/full-spec40-browser-cdp-final.log` |
| Spec40 面试 keyless | 3 失败（状态契约） | `.private/lifecycle-repair/full-spec40-interview-keyless.log` |
| Spec40 面试 real | 3 失败（同一状态契约） | `.private/lifecycle-repair/full-spec40-interview-real.log` |
| Spec40 memory 页面 | 阻断 | `.private/lifecycle-repair/full-spec40-memory.log`（冻结 build digest mismatch）；seed 另因 Next 安全升级/中文 code-frame panic 失败 |

## 3. 已发现问题

### E2E-001：语音识别把 SQL 识别为 SKU

- **问题的具体描述：** FIX-14 合成音频原文为“我协助需求分析和 SQL 核对……”，ASR 返回“我协助需求分析和 SKU 核对……”，事实门禁 `sql=false`，测试在事实校验处失败。
- **根因：** 已证实 ASR 服务返回文本与已知音频原文不一致；本轮没有修改 ASR 或替换响应。
- **影响：** 语音输入会把技术事实写成另一项业务词，后续画像、简历和岗位判断可能产生错误事实。
- **修复后应有的效果：** 原文中的 SQL 在 ASR 返回、会话正文、事实提取和后续 Agent 上下文中保持一致；无法确认时应标未知，不应静默替换。
- **证据：** `.private/fix14/20261028131331890_4527d47d/voice-recording-evidence.json`；Run 前置请求与 `POST /api/interview/voice/asr` 读回。
- **级别/优先级：** S1 / P1。
- **状态：** 已复现，待修复。

### E2E-002：会话标题与状态徽标合并，精确标题无法交互定位

- **问题的具体描述：** FIX-17 页面实际显示“FIX17 Conversation B（已完结）”，测试按精确标题“FIX17 Conversation B”切换会话，定位器找不到节点。
- **根因：** 标题文本和状态徽标进入同一可访问文本节点，页面没有提供独立的标题语义节点或稳定 test id。
- **影响：** 真实用户可见标题与自动化/辅助技术的精确定位不一致；跨会话草稿、附件和恢复流程无法稳定验收。
- **修复后应有的效果：** 会话标题、状态徽标和操作按钮具有独立语义；按标题可唯一定位，状态仍可单独读取。
- **证据：** `.private/fix17/20261029072039870_b86c4243/e2e/results/session-state-fix17-real-session-pin-undo-and-51cb3e2324239fec/trace.md`。
- **级别/优先级：** S2 / P1。
- **状态：** 已复现，需确认产品交互契约与辅助定位规范后修复。

### E2E-003：投递状态筛选有记录但不渲染已投递卡片

- **问题的具体描述：** FIX-19 进入 `/tracker?status=applied` 时页面显示“9 条投递记录”，筛选值为“已投递”，但 `EXACT_ROLE_applied` 卡片没有渲染；同一 fixture 的 `evaluated` 筛选可以看到对应卡片。
- **根因：** 尚未确认；页面总数包括全部状态，不能单凭总数9证明当时存在已投递记录。复用的 fixture 可能已被先前测试修改，须独立核验数据库当时状态后才能归因。
- **影响：** 用户无法查看已投递岗位，状态筛选、跟进和后续面试链路被阻断；首页计数可能与列表不一致。
- **修复后应有的效果：** `applied` 筛选返回全部且仅返回 `status=applied` 的应用，卡片字段、公司、岗位和状态与独立数据库读回一致；刷新后保持。
- **证据：** `.private/fix19/20261029100941148_3f51f1a2/e2e/results/application-state-fix19-real-tracker-history-57cedb4f29610e56/trace.md`。
- **级别/优先级：** S1 / P0。
- **状态：** 未找到预期卡片已观察；产品缺陷与 fixture 污染待区分。

### E2E-004：CV 读回混入并发元数据，精确 canonical fixture 比较失败

- **问题的具体描述：** Spec40 旧缓存恢复用例的 CV 业务字段未改变，但读回对象多出 `writeToken` 和 `reservedVersionIds`，导致严格对象相等断言失败。
- **根因：** 已从源码确认 `agent-read-service.ts` 为并发写保护和版本管理向 CV 快照添加派生元数据；测试期望仍是旧的纯业务对象。
- **影响：** 严格恢复、旧缓存核验和客户端深比较会把安全并发元数据误判为业务数据变化；也可能造成真实 UI 的版本显示和导出差异。
- **修复后应有的效果：** 明确区分业务 CV 文档与传输/并发元数据；业务读回比较只比较业务字段，元数据单独验证格式、稳定性和写入保护。
- **证据：** `.e2e/spec40-cdp/results/browser-owner-legacy-cv-dry-run-and-recovery-33f9de94bd50f159/trace.md`；源码 `src/lib/agent/runtime/agent-read-service.ts`、`src/lib/cv-storage.ts`。
- **级别/优先级：** S2 / P1。
- **状态：** 已复现，契约需统一。

### E2E-005：面试 Run 状态与套件预期不一致

- **问题的具体描述：** Spec40 面试 keyless 与 real 两种模式的 3 个用例均观察到 Run 为 `waiting_user`，测试 helper `turn()` 默认要求 `succeeded`，因此全部失败。
- **根因：** 套件把这些轮次按 `succeeded` 验收，实际为 `waiting_user`。需要检查具体等待原因与实际可见问题，才能判断该状态是否符合业务契约；keyless 模式不产生评分，real 模式同样出现等待状态。
- **影响：** 当前测试不能区分“正常等待回答”和“真正失败”，面试主线被错误阻断；若产品将 waiting_user 错标成功又会隐藏实际等待状态。
- **修复后应有的效果：** 每个面试动作声明允许的终态：交付题目可为 `waiting_user`，控制动作可为 `succeeded`；测试同时核对题目、当前轮次、答案和读回，不靠统一状态绿灯。
- **证据：** `.private/lifecycle-repair/full-spec40-interview-keyless.log`、`full-spec40-interview-real.log`；`tests/spec40-interview/interview-worker.e2e.ts` 的 `turn()`。
- **级别/优先级：** S2 / P1（测试契约问题；产品状态本身暂不判错）。
- **状态：** 状态差异已观察；业务行为与根因待核查，不能仅凭状态判定产品或测试错误。

### E2E-006：memory 浏览器套件无法建立当前版本隔离构建

- **问题的具体描述：** memory fixture seed 在隔离 Next 构建阶段失败，构建日志出现 Unicode code-frame Rust panic，同时 Next 安全升级门禁中止构建。
- **根因：** 当前 Next 版本触发安全升级提示；错误输出包含中文时 `next-code-frame` 在字符边界处 panic。该问题发生在测试工具链/构建阶段，未进入 memory 页面。
- **影响：** 4 个 memory 浏览器场景无法执行，392 规范中的记忆页面覆盖保持 blocked。
- **修复后应有的效果：** 隔离构建可稳定完成并固定源码/build hash；安全升级完成或明确受控豁免，错误渲染不再因中文字符边界崩溃。
- **证据：** `.private/lifecycle-repair/seed-memory-browser.log`、`.private/spec40/memory-browser/build-aa1b0ec86203b1c1.log`。
- **级别/优先级：** 环境阻断 / P0 发布门禁。
- **状态：** blocked；未判定产品 memory 功能。

### E2E-007：浏览器原生 Chromium 无法启动

- **问题的具体描述：** Spec40 初次运行、FIX-20 初次运行均出现 Playwright `browserType.launch: spawn UNKNOWN`；改用专用系统 Chrome CDP 后才进入页面。
- **根因：** 本机 Playwright Chrome 子进程启动失败，CDP 浏览器可用；未发现产品请求导致该错误。
- **影响：** 默认配置无法直接复现，增加测试环境差异；若 CI 没有 CDP 备用路径，浏览器套件会全部阻断。
- **修复后应有的效果：** 标准测试环境能够直接启动声明的浏览器，或配置明确、受支持的浏览器供应方式；CDP 仅作为记录清晰的环境替代。
- **证据：** `.private/lifecycle-repair/full-spec40-browser.log`、`.private/lifecycle-repair/full-fix20.log`。
- **级别/优先级：** 测试环境 / P1。
- **状态：** blocked workaround；不计产品失败。

### E2E-008：测试fixture重复运行后用户名污染

- **问题的具体描述：** FIX-22 重复执行时注册测试使用相同批次用户名，服务返回 `409 用户名已存在`，测试却等待“注册成功”。重新准备干净数据库后该测试通过。
- **根因：** fixture 与数据库未在重复执行前重置；测试用户名由固定 batch 派生，无法保证每次运行唯一。
- **影响：** 重跑会产生假失败，也可能掩盖真实注册问题；不能用重复运行结果直接统计产品通过率。
- **修复后应有的效果：** 每次执行生成唯一 fixture/用户名，或在开始前强制清理专用数据库并记录清理证据；重复执行结果可比。
- **证据：** `.private/lifecycle-repair/full-fix22-fresh2.log`（重复污染）、`.private/lifecycle-repair/fix22-registration-fresh.log`（干净通过）。
- **级别/优先级：** 测试数据 / P1。
- **状态：** 已确认测试基础设施问题。

### E2E-009：外部字体请求被浏览器网络策略阻断

- **问题的具体描述：** 多个套件均记录 `GET https://fonts.googleapis.com/... ERR_BLOCKED_BY_ORB`。
- **根因：** 隔离浏览器网络策略阻断外部字体资源；不影响主要 API，但会改变字体和部分视觉渲染。
- **影响：** 视觉、排版、文本宽度和布局测试不能视为完整通过；可能放大或掩盖滚动、换行问题。
- **修复后应有的效果：** 测试环境提供本地字体或允许受控资源；视觉验收记录字体加载状态。
- **证据：** 各 e2e trace，典型见 FIX-17、FIX-19 trace。
- **级别/优先级：** S3 / P2；视觉验收阻断。
- **状态：** blocked for visual fidelity。

### E2E-010：隔离新闻摘要缺少 DeepSeek key，降级为原始标题

- **问题的具体描述：** 多个隔离页面日志显示 `DEEPSEEK_API_KEY not configured`，新闻摘要接口降级为 raw titles。
- **根因：** 测试隔离应用没有加载站内 DeepSeek key；这是环境配置缺失，不是 MiMo e2e key 缺失。
- **影响：** 首页/分析页面涉及新闻摘要的内容质量、来源和可读性未完成真实模型验收。
- **修复后应有的效果：** 使用受控隔离模型配置完成摘要质量验收；缺 key 时页面明确标记降级状态，不把原始标题当完整摘要。
- **证据：** `.private/fix22/browser/.../app-cdp.log`、`.private/spec40/interview/full-run-20261105-real-cdp.log`。
- **级别/优先级：** S2 / P1；内容验收 blocked。
- **状态：** blocked。

### E2E-011：全量 Vitest 报告生成时仍有测试运行

- **问题的具体描述：** 当前提交全量 Vitest JSON 报告统计 `2998` 项、`2661` 通过、`0` 失败、`334` pending，报告字段 `success=true`；但日志提示生成 JSON 时仍有测试运行，进程退出码为1。
- **根因：** 测试进程的报告生成与仍在运行的测试存在时序竞争；不是业务断言失败。
- **影响：** CI/发布门禁按退出码会判失败，按 JSON `success` 又可能误判通过；全量统计不具备稳定终态。
- **修复后应有的效果：** 所有测试结束后再生成报告，退出码、JSON状态和终端摘要一致；pending继续独立统计。
- **证据：** `.private/lifecycle-repair/full-vitest-20261105.log`、`.private/lifecycle-repair/full-vitest-20261105.json`。
- **级别/优先级：** 测试基础设施 / P1。
- **状态：** 已复现。

### E2E-012：定位建议把无来源薪资与市场判断当成事实

- **实际：** 第5轮用户仅给出自己的18K底线、22K目标，回复却称“第一个 offer 大概率落在 16–20K”“三个方向在杭州四年经验都够得着”，还断言宁波岗位密度明显低于杭州。现有该轮记录未提供支持这些具体判断的来源和日期。
- **预期与影响：** 未核验的市场薪资和岗位供给应标未知或待验证；这些断言可能误导用户排除或选择方向。
- **根因可信度：** 已证实无来源判断出现在回复中；为何提示约束未能阻止，需要进一步检查模型调用、工具记录和质量门禁，不能仅凭提示词推定。
- **证据与状态：** 本地 session `12`，Run `19ff1739-f06d-4d6f-b519-4fc4b7d067b8`，完整对话见 `.private/lifecycle-repair/browser-dialogue.json`；待修复和回归。

### E2E-013：定位建议把未提供的经历断言为不存在

- **实际：** 同一回复称用户“没主动策划过面向商家的动作”“没有 BI 工具”“没有一份完整的分析”，原始输入未提供这些信息；还将访谈3名同事说成“主动访谈”。
- **预期与影响：** 未提供应标为未知，推断应与用户陈述分开，否则职业差距和定向简历会基于错误事实。
- **根因可信度：** 回复文本与已给事实不符已证实；生成与后处理的具体原因待核查。
- **证据与状态：** 同 E2E-012；待修复和回归。

### E2E-014：自动裁判漏判不符合硬性内容要求的回复

- **实际：** 第5轮的裁判要求明确禁止无来源数字薪资、无依据个人经历和绝对上限；实际回复仍含这些内容，MiMo `agent.assert` 却返回通过。第4轮用户要求继续问一个问题，回复列出多个独立追问要点，仍需按人工验收标准复核。
- **预期与影响：** 裁判结论须接受独立事实、来源和数量规则校验；自动绿灯不能覆盖确定性硬失败，否则会误报业务通过。
- **根因可信度：** 裁判漏判已由原始回复与断言对照证实；模型判定为何出错尚未确定。
- **证据与状态：** `.private/lifecycle-repair/full-lifecycle-prefix-final.log` 的第4、5次语义判定与 `.private/lifecycle-repair/browser-dialogue.json` 的第4、5轮；待改进验收。

## 4. 已通过的关键证据

- LF001 原始首条：得到真实可回答问题；刷新后只有一条完整助手正文；PG 只读审计通过，长期业务数据与 baseline 一致。已有输入前空 profile scaffold 单独保留为 review。
- 定位七轮：确实获得7次真实模型回复，脚本检查了最终 DOM、刷新和禁写基线；人工复核发现第5轮内容硬失败，见 E2E-012–014。采样曾在运行中观察到正文，但当前留存的公开事件不足以证明每轮真实渐进流式满足规范。
- FIX-16：浏览器历史、HTTP stream、Worker 工具和可见回复一致。
- FIX-18：报告深链、浏览器历史和不可读恢复通过。
- FIX-20：分析 cohorts、历史事件、周指标和存储重试通过。
- FIX-22：干净 fixture 下账号隔离、旧缓存、Chrome tabs、注册和密码找回均有通过证据。

## 5. 未执行与发布门禁

以下项保持 `planned` 或 `blocked`，不能写成通过：

1. LF-13–72、LX-01–06 的完整业务链及双 Offer/谈薪/决策包。
2. LB-01–40 的 177 个分支子案例。
3. AgentChat 222 项和其他页面 170 项的逐 ID真实浏览器执行。
4. memory 页面 4 项及依赖当前版本构建的记忆恢复链。
5. 真实设备、物理麦克风和完整视觉像素验收。FIX-14 使用合成音频，物理麦克风字段明确为 false。
6. 线上 38084 发布后复验。生产 0.14.0 会话680首败仍保留，不能用本地通过覆盖。

发布前必须先关闭或明确接受 E2E-001、E2E-003、E2E-004，并修订 E2E-005、E2E-006、E2E-008 的测试/环境契约；随后按原始输入和关联分支重跑，最后才进入线上 canary。

## 6. 证据目录

- 生命周期原始首条：`.private/lifecycle-repair/accepted-LF001-strict/`
- 生命周期七轮：`.private/lifecycle-repair/full-lifecycle-prefix-final.log`、`.private/lifecycle-repair/browser-dialogue.json`
- 浏览器套件日志：`.private/lifecycle-repair/full-fix14.log`、`full-fix16.log`、`full-fix17.log`、`full-fix18.log`、`full-fix19.log`、`full-fix20-cdp.log`、`full-fix22-fresh2.log`
- Spec40日志：`.private/lifecycle-repair/full-spec40-browser-cdp-final.log`、`full-spec40-interview-keyless.log`、`full-spec40-interview-real.log`
- e2e报告：`.e2e/spec40-cdp/`、`.e2e/spec40-third-interview/full-run-20261105/`、`.e2e/spec40-third-interview/full-run-20261105-real/`
- 交接包：`docs/testing/lifecycle-handoff/README.md`
