# 2026-11-30 全量浏览器续测报告（batch 14–21）

状态：DONE_WITH_CONCERNS（当前可执行范围已跑完；完整 926 ID 验收未完成，不可签收）

## 1. 结论

- 仓库：`zhiyuan-job-assistant-recovered`；分支 / HEAD：`fix/agent-runtime-reliability` / `3efc895`。
- 本轮未修改 `src/`，未提交、未 push、未部署。
- 新建并验证 batch 14–21，共 8 个隔离数据库；每个 batch 的 15 项 fixture oracle 全部通过。最终公开 fixture 为 `qa_pg_f1_20261130_21`。
- 仅使用 PostgreSQL `127.0.0.1:45441`、Redis `127.0.0.1:16379`、Chrome CDP `127.0.0.1:39285`；未触碰 5432。
- 覆盖账本已回填 batch 14–21 的 1065 条测试事件：926 个唯一 ID 中 **85 pass / 11 fail / 94 blocked / 736 not_run**。这是唯一 ID 状态，不是 variant/layer/repeat 完成率，不能据此宣称全量完成。
- 原有 4 个 P0 均未修复；本轮新增 1 个 P1、2 个 P2 产品问题。W4–W8 因 P0、LIVE 预算、真实设备、FAULT 环境和独立分支 fixture 缺失，不能继续关闭。

## 2. 工程门禁

| 门禁 | 结果 | 证据 |
|---|---|---|
| TypeScript `tsc --noEmit` | pass | terminal |
| ESLint `src`、`tests/browser`、QA scripts | pass | terminal |
| 生产构建 ×2 | pass；每次 11 个既有 Turbopack warning，无 error | `.private/full-browser-20261130/final-build-2.log` |
| 完整 Vitest | **3371 passed / 334 skipped；478 files passed / 26 skipped；无 worker 异常** | `.private/full-browser-20261130/final-vitest.log` |
| Git whitespace | pass | `git diff --check` |

Vitest 使用干净 `NODE_ENV`、`--maxWorkers=2` 和显式 Chrome 路径。此前 `CONT-VITEST-FLAKE-001` 的 worker 异常本轮未复现，但该结论只覆盖当前环境与本次执行。

## 3. 产品问题与第一性原理根因

### 3.1 原有 P0（未修）

1. `CONT-CV-XSS-001`：不可信 CV 文本经 `renderMarkdown` 后直接进入 `dangerouslySetInnerHTML`，HTML 事件处理器可执行。根因是“文本”与“HTML”没有分离；CSS 模板选择不能替代净化边界。
2. `CONT-AUTH-RACE-001`：首注册先统计 active admin 再插入，检查与写入不在同一原子边界内；并发请求可同时读到 0。登录路径的零管理员自动提升也是同一不变量的相邻风险。
3. `CONT-JD-IDENTITY-001`：JD 详情跳转写死 `/evaluate/reports`，历史跳转使用 `/evaluate?id=...`，目标页没有把查询身份转换为所选报告。跨页动作丢失业务主键。
4. `CONT-SET-EXPORT-001`：Tracker 已服务端化，但设置导出仍读 IndexedDB；导出成功只证明本地空集合可序列化，不证明用户数据已导出。

### 3.2 新增 P1

- `CONT-JD-XSS-001`：JD 详情把 `selectedJD.sourceUrl` 直接写入 `href`。存储的 `javascript:` URL 仍保留为可点击链接；HTML 文本转义不能阻止 URL scheme 执行。证据：`.private/full-browser-20261130/continuation-b20-security-r1/results/security-matrix-pg-sec-005-xpg-sec-003-jd-html-6880d071e57876ac/`。

### 3.3 新增 P2

- `CONT-PROFILE-RESET-001`：重置成功后页面把数据库原始行 `{data_json,goals_json,history_json}` cast 成归一化画像，随后调用不存在的 `skills.filter`。刷新后 GET 返回归一化空对象，只是掩盖了即时渲染崩溃。证据：`continuation-b15-w2-r1/results/profile-matrix-pg-profile-mutation-matrix-pg-f0-b79822754408f6f2/`。
- `CONT-OFFER-BONUS-001`：手动 Offer 表单可填奖金和单位，但没有发送 `bonus_guarantee`；计算器只在 `guaranteed` 时把奖金计入确定年现金。20,000 CNY 奖金因此显示 420K 而非 440K。根因是“金额已知”与“是否保证”被合并成一个隐含状态，UI 无法表达。证据：`continuation-b19-w2-r1/results/offer-matrix-pg-offer-001-o1-o2-get-2b935e0bea69f0f9/`。

### 3.4 原有 P2（未修）

- `CONT-SEC-HEADERS-001`：登录页安全响应头和敏感 API `no-store` 缺口。
- `CONT-A11Y-LABELS-001`：登录用户名、Agent 搜索、CV 方向、Tracker 状态、Admin Memory Owner 等控件无可访问名称；另有 label 关联不唯一。
- `CONT-TRACK-FOCUS-001`：Tracker Sheet 关闭后焦点未回到触发行。
- `CONT-PERF-SESSIONS-001`：20 次导航出现 24 次 session-list GET。

## 4. 主要复跑结果

| 范围 | 最新结果 | 证据 |
|---|---|---|
| Analytics | 8 pass / 6 blocked；日期、pipeline、LIVE/FAULT 变体仍 blocked | `continuation-b16-w2-r1` |
| Profile | 5 pass / 1 fail / 7 blocked；失败为重置即时崩溃 | `continuation-b15-w2-r1` |
| Memory | 2 pass / 9 blocked | `continuation-b14-w2-r2` |
| Nav / Nav edges | 10 pass | `continuation-b14-w2-r1` |
| JD | 22 pass / 3 fail / 10 blocked；2 个身份 P0，PDF 下载 harness 仍失败 | `continuation-b17-w2-r1` |
| Interview | **19 pass / 8 blocked** | `continuation-b18-w2-r1` |
| Tracker | 25 pass / 3 fail / 7 blocked；焦点 P2，庆祝按钮 locator harness 未关闭 | `continuation-b18-w2-r1`、`continuation-b18-tracker-offer-r3` |
| Offer | 9 pass / 1 fail / 5 blocked；失败为奖金保证能力缺口 | `continuation-b19-w2-r1` |
| Admin | 11 pass / 2 blocked | `continuation-b16-w2-r1` |
| Discover | 9 pass / 2 blocked | `continuation-b14-w2-r3` |
| Security | 10 pass / 4 fail / 4 blocked；Origin/CSRF 与跨 owner 隔离已分别通过，剩余为 P1/P2 | `continuation-b20-security-r1`、`continuation-b21-security-isolation-r2` |
| A11y | 21 pass / 12 fail / 2 blocked；真实标签缺口保留，reduced-motion harness blocked | `continuation-b15-w2-r1` |
| Performance | 6 pass / 2 fail / 2 blocked；重复 session GET 为真实 P2 | `continuation-b14-w2-r3` |
| Agent Core | 5 pass / 1 fail / 4 blocked；handoff 独立读回未关闭 | `continuation-b19-w2-r1` |

首败目录均保留；后续通过只标 flaky/已修正，不覆盖原证据。

## 5. 测试/harness 根因与修正

- `CONT-B14-CLOCK-001`：server fixture 已平移到 11 月，browser clock 与 IndexedDB 面试日期仍在 10 月；统一到 2026-11-30 后首页与面试统计通过。
- `CONT-B14-AUTHGATE-001`：刷新后立即读 API，早于 AuthGate；改为等待认证标题/控件。
- `CONT-B14-ALERT-001`：Memory 把全局路由播报空 alert 当业务错误；断言收窄到 main。
- `CONT-B14-AUTHLIMIT-001`：Analytics 的全局 beforeEach 也跑进 setup，导致 setup 跳到未认证 `/analytics`；不是登录限流，已改为 navigation-only。
- `CONT-SEED-BONUS-001`：fixture 使用不支持的 `amount` 奖金单位，表单又把 K 填进 CNY 字段；改为 `cny` 与 20000/24000。随后暴露的是产品缺少奖金保证字段，而非测试通过。
- `CONT-AGENT-TEST-001`：e2e 空数组 equality 显示为 undefined；session 详情实际投影 `messages_json`；`newSession=1` 是懒创建。分别改用 `toHaveLength(0)`、归一化 messages、先断言懒导航再 materialize。
- `CONT-TRACK-STATE-001`：重跑复用相同面试轮次，幂等保存不重复迁移状态；新 batch 后通过。
- `CONT-SEC-CLEANUP-001`：安全测试失败时清理路径不独立，留下 `SEC-ISO-*` Offer，污染后续数量 oracle；已改用新 batch，并保留为待修 harness。
- reduced-motion：CDP target marker 所有权未证明，按停止规则保留 blocked，不用 mock `matchMedia` 冒充。
- Offer 庆祝：容器与文本可见，但关闭按钮无法定位；多次自然恢复仍失败，保留 `CONT-TRACK-CELEBRATION-001`，不宣称通过。

## 6. W3–W8 状态

- W3 当前只有 Agent Core 的 6 个有效测试，覆盖 AC/XAC/XCR 的极少部分；附件、12×16、Run/Gate 竞态、10 题时序等未落地。handoff 的 session transcript oracle 仍超时，需改查 Run input/receipt 后才能关闭。
- W4/W5：78 主线与 177 分支需要独立 owner/fixture/前缀，且被 CV XSS、JD 身份、设置导出等 P0 阻断。
- W6：LIVE 预算、真实设备、FAULT 授权与环境未冻结。
- W7：依赖 W3–W6 与 P0 修复。
- W8：性能只有原值，候选预算未批准；发布/canary 未授权。

## 7. 下一步（按依赖顺序）

1. 先修 4 个原有 P0 与新增 JD `javascript:` P1；补对应浏览器回归。
2. 修 Profile 重置响应归一化、Offer 奖金保证表达、安全头、可访问名称、Tracker 焦点。
3. 修复安全测试独立清理、PDF 下载、reduced-motion、庆祝按钮与 handoff oracle。
4. 扩 W3 到附件、12×16、Run/Gate 和 10 题时序；不得用当前 6 个测试代表 391 个 AC/XAC/XCR ID。
5. 再准备 W4–W8 的独立 fixture、预算、设备与 FAULT 授权。
