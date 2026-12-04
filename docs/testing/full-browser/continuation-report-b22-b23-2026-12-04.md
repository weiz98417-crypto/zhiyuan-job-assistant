# 2026-12-04 全量浏览器续测报告（batch 22–23）

状态：PARTIALLY_EXECUTED / NOT_SIGNABLE（本批可执行矩阵已复跑；926 ID 仍有 705 个 not_run，W4–W8 前置未满足）

## 1. 环境与边界

- 仓库：`zhiyuan-job-assistant-recovered`；分支：`fix/agent-runtime-reliability`。
- 产品源码 `src/` 未改；本轮只改 `tests/browser/`、QA 脚本与覆盖账本。
- PostgreSQL 仅 `127.0.0.1:45441`，数据库 `qa_pg_f1_continuation_b23`；Redis `127.0.0.1:16379`；Chrome CDP `127.0.0.1:39285`。
- 未使用生产、未访问真实用户、未向外部平台投递或发消息、未接受 Offer。
- 首失败目录全部保留；后续通过只记 flaky/已修正，不覆盖原证据。
- 首次提交 `75265a0` 已推送到 `origin/fix/agent-runtime-reliability`；本批 harness/文档修订随后提交并推送。

## 2. 覆盖账本

回填 batch 22–23 后，926 个唯一 ID 的状态为：

| 状态 | 数量 |
|---|---:|
| pass | 57 |
| fail | 13 |
| blocked | 151 |
| not_run | 705 |
| **合计** | **926** |

这是唯一 ID 状态，不是 variant、layer、repeat 或 12×16 的完成率，不能据此签收。同一 ID 在一个证据目录内只要任一 variant 失败记 fail、阻塞记 blocked，所以 pass 数低于测试条数。剩余 `not_run` 主要来自 LF/LX/LB 独立 owner fixture、W3 附件/12×16/Run/Gate、W4–W8 LIVE/DEVICE/FAULT 前置。

## 3. 本批矩阵结果

| 范围 | 结果 | 证据 |
|---|---|---|
| Analytics | 8 pass / 6 blocked | `continuation-b23-analytics-r1` |
| Admin + Discover | 20 pass / 4 blocked | `continuation-b23-admin-discover-r1` |
| Profile + Memory + Nav/Edges | 17 pass / 1 fail / 16 blocked | `continuation-b23-profile-memory-nav-r1` |
| CV | 9 pass / 1 fail / 14 blocked | `continuation-b23-cv-full-r9` |
| JD | 23 pass / 2 fail / 10 blocked；PDF 已通过，剩余 2 项为 report 身份 P0 | `continuation-b23-jd-r3-cdp2` |
| Tracker | 26 pass / 2 fail / 7 blocked；1 个焦点 P2，1 个已知 fixture 重跑状态冲突；庆祝两项已通过 | `continuation-b23-tracker-r2-cdp2`、`continuation-b23-tracker009-r4` |
| Interview | 19 pass / 8 blocked（9 个 harness 失败逐项修正） | `continuation-b23-interview-r1`、`continuation-b23-interview-r2`、`continuation-b23-iv001-r3` |
| Offer | 10 pass / 5 blocked | `continuation-b23-offer-r1`、`continuation-b23-offer001-r2` |
| Settings | 5 pass / 1 fail / 6 blocked | `continuation-b23-settings-r1` |
| Security | 11 pass / 3 fail / 4 blocked | `continuation-b23-security-r1`、`continuation-b23-security003-r2` |
| A11y | 24 pass / 8 fail / 3 blocked（标签审计修正后；reduced-motion 保留 blocked） | `continuation-b23-a11y-performance-r1`、`continuation-b23-a11y006-r2` |
| Performance | 7 pass / 1 fail / 2 blocked | `continuation-b23-a11y-performance-r1`、`continuation-b23-perf-admin-users-r2` |
| Agent Core | 7 pass / 4 blocked | `continuation-b23-agent-core-r1`、`continuation-b23-agent-handoff-r6` |
| PG-AUTH | 12 pass | `continuation-b23-pgauth-r1` |
| Auth boundaries | 1 pass | `continuation-b23-auth-boundaries-r2` |
| Smoke | 33 pass | `continuation-b23-smoke-r2` |
| Viewport | 30 pass | `continuation-b23-viewport-r1` |
| Auth parameters | 5 pass | `continuation-b23-auth-parameters-r1` |
| Auth session lifecycle | 3 pass | `continuation-b23-auth-session-r2` |
| Auth rate limit | 1 pass；真实等待 903 秒，覆盖 429、Retry-After 与恢复 | `continuation-b23-auth-rate-limit-r1` |
| Empty auth sequential | 1 pass | `continuation-b23-auth-empty-seq-r1` |
| Empty auth concurrent | 1 fail；两个并发首注册都成为 active superadmin | `continuation-b23-auth-empty-conc-r1` |

## 4. 仍开放的产品问题

### 4.1 P0

- `CONT-CV-XSS-001`：CV 现代模板仍执行 `<img onerror>`；`renderMarkdown` 未转义后直接 `dangerouslySetInnerHTML`。本批 `PG-CV-010` 再次失败。
- `CONT-AUTH-RACE-001`：并发首注册可产生两个 superadmin；空库并发证据仍有效。
- `CONT-JD-IDENTITY-001`：JD 查看报告与历史点击仍丢失 report 身份；本批 `PG-JD-008` 两项再次失败。
- `CONT-SET-EXPORT-001`：设置导出仍为 0 条而服务器 16 条；本批 `PG-SET-004` 再次失败。

### 4.2 P1

- `CONT-JD-XSS-001`：JD sourceUrl 直接进入 `href`，`javascript:` 链接仍存在。
- `CONT-JD-HANDOFF-DUP-001`（本批新增）：`jdId` handoff 评估已保存 JD 时，`buildSavedJDEvaluationPrompt` 把正文一并发送，而 `resolveJDInput` 先判 `jdText` 再判 `jdId`，导致传入的 `jd_id` 被忽略。4 次 handoff 生成 4 条重复 JD、4 份报告和 1 条投递记录（ID 16–19 / 11–14 / 38），fixture 从 10 条 JD 变成 14 条。证据：`continuation-b23-agent-handoff-db-evidence.json`、`continuation-b23-agent-handoff-r6/`；测试后已仅清理本轮合成对象并核对回到 10 JD / 10 报告 / 16 投递。

### 4.3 P2

- `CONT-SEC-HEADERS-001`：`/login` 缺 CSP、nosniff、frame/referrer 头；敏感 API 缺 `no-store`。
- `CONT-A11Y-LABELS-001`：登录、Agent、CV、Tracker、Admin Memory 控件仍无可访问名称。
- `CONT-A11Y-COMPARE-001`（本批新增）：4 个 Offer 对比复选框都叫“对比”，读屏无法区分归属。
- `CONT-TRACK-FOCUS-001`：详情 Sheet 关闭后焦点未回触发行。
- `CONT-TRACK-CELEBRATION-001`（根因更新）：庆祝条挂在仍打开的模态 Sheet 背后，被 `aria-hidden` 且无法点击；必须先关 Sheet 才可关闭庆祝。
- `CONT-PERF-SESSIONS-001`：20 次导航仍产生重复 `/api/sessions` GET。
- `CONT-PROFILE-RESET-001`：重置成功后页面仍崩溃（`skills.filter` on undefined）。
- `CONT-OFFER-BONUS-001`：手动 Offer 无“奖金是否保证”输入，确定年现金无法包含保证奖金。

## 5. 第一性原理：harness 修正

1. CV 保存按钮在 1.5 秒 `saveFeedback` 内仍显示“已保存”。把“已保存”当保存成功会跳过第二次写入；正确不变量是点击精确“保存”后等待“已保存”且“保存”计数为 0。
2. CV 版本菜单由 Framer Motion 退出动画驱动。用 `isVisible()` 判断逻辑开合会读到退出帧；改为等待“新建版本”计数为 0，再重新打开菜单，并用 `^v\\d+ · label` 的可访问名称定位，避免动画与 CSS 行选择器竞态。
3. 删除最后一个版本时产品主动关闭菜单；删除后必须重新打开菜单才能断言“仅剩一版”保护。
4. dirty 切换确认框的真实角色是 `alertdialog`；取消时点击落在菜单外会触发 click-outside 关闭菜单，不能假设菜单仍开。
5. JD 历史/深链两条失败是产品身份丢失，不是 driver 错误；保留失败。
6. JD PDF 下载在 CDP 远端浏览器上被取消；改为先校验 UI 链接 href，再用同源 `fetch` 读取真实 PDF 字节。首次 500 的根因是隔离环境缺 `chromium_headless_shell`，补装后复跑。
7. Tracker 庆祝不是按钮“不可定位”，而是 Radix Sheet 仍 modal，背景被 aria-hidden/pointer-blocked。测试按真实用户先关闭 Sheet；不可达本身登记为产品 P2。
8. Interview 的 9 个失败均非产品：跨文件遗留普通会话、Agent 首屏 AuthGate 未完成、旧空态文案、计划创建后未等 composer。分别改为过滤真实面试会话、等 composer、使用当前文案。
9. Offer 卡片“确定年现金”只含保证奖金；测试把 20K/24K 非保证奖金并入 440K/408K 是错误口径，改为 420K/384K。奖金保证缺口仍单独登记。
10. A11y 手工从 `<label>` 取 `innerText` 会把 select 选项文本拼进名称（如“最多结果 100 50 20”）；移除控件节点后得到真实 label 文本。Compare 的 4 个同名“对比”则是产品缺陷，不由 harness 放宽。
11. PG-AUTH 10 会修改 `auth-reset` 密码；之后跑 session-lifecycle 前必须恢复 fixture 密码，否则 401 会伪装成产品失败。
12. 旧 smoke 使用 `admin/fresh` 凭据，已改为 batch-specific `authAdmin/pgF1R`。
13. Handoff 输入明确 `persistInConversation=false`，会话 transcript 永远不会出现 `applicationId=...`；正确 oracle 是创建 Run、agent 绑定、持久化会话标题、刷新后仅 1 个 Run、URL 参数清空。
14. Performance admin/users 筛选是客户端过滤，不存在 `?status=pending` 请求；等待该响应必然超时，改为 UI 结果断言。重复 session GET 是真实 P2，保留失败。
15. JD 矩阵在 Agent handoff 후出现 14 条 JD；根因不是测试并发。`resolveJDInput` 的输入优先级把“已绑定 jdId”放在“jdText”之后，而 handoff prompt 同时发送两者，身份被正文覆盖。清理前先固化数据库证据，再按精确 ID/user 删除本轮合成对象，并验证 10/10/16 基线恢复。

## 6. 未关闭的执行前置

- 926 ID 中 705 个 not_run：LF/LX/LB 需独立 owner/conversation/前缀 fixture；W3 附件、12×16、Run/Gate 竞态需新增确定性用例；W4–W8 需 LIVE 预算、真实设备、FAULT 授权与独立环境。
- reduced-motion 仍受 CDP target 所有权问题阻塞，不用 mock `matchMedia` 替代。
- 500/1000 条性能 fixture、双 tab 并发、故障恢复、真实模型双评均未执行。
- 完整 Vitest 本批未重跑，不把历史结果视为当前全绿。

## 7. 结论

- 本批可执行的页面矩阵与认证矩阵已复跑，并把 30 余个失败逐项归因；产品失败与 harness 失败已分离。
- 当前仍有 4 个 P0、2 个 P1 和多个 P2 未修，且 705 个 ID 无执行证据，**不可签收**。
- 不得把 57 pass 折算为全量通过，也不得以测试放宽掩盖 CV XSS、JD 身份、设置导出、安全头与 saved-JD handoff 重复写入等缺陷。
