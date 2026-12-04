# 2026-11-30 全量浏览器续测报告

状态：DONE_WITH_CONCERNS（可执行范围已测完；4 个 P0 与多项 P2 未修复，全量验收不可签收）

- 仓库：`zhiyuan-job-assistant-recovered`
- 分支 / HEAD：`fix/agent-runtime-reliability` / `3efc895`
- 当前 fixture：`qa_pg_f1_20261130_13`，业务日期整体平移到 2026-11-30
- 数据库：仅 `127.0.0.1:45441`；Redis：`127.0.0.1:16379`
- Web / Worker：`127.0.0.1:38086`
- 产品源码：未修改；未提交、未 push、未部署
- 说明：本报告只记录测试、首失败证据和根因，不给产品修复方案。

## 1. 当前结论

已执行范围发现 4 个 P0 产品问题，完整验收不可签收：

1. CV 现代双栏预览执行用户输入中的 HTML 事件处理器。
2. 空库并发首注册产生两个 active superadmin。
3. JD 详情与评估历史跳转丢失所选报告身份。
4. 设置页导出在服务器有 16 条投递时下载 0 条记录的空文件。

这些问题按方案停止其依赖链；其他独立 charter 继续执行。所有 `blocked/not-run` 均不计 pass。

## 2. P0 问题与第一性原理根因

### CONT-CV-XSS-001：CV 预览 XSS

- 现象：输入包含 `<img src=... onerror=window.__cvXssProof=1>`，现代双栏预览执行后探针为 1；简洁经典不执行，紧凑效率保留已执行状态。
- 不变量：不可信简历文本只能作为文本渲染，不能成为当前 origin 的可执行脚本。
- 根因链：`renderMarkdown` 只做 Markdown 替换，不转义 HTML → `PreviewBlock` 将结果注入 `dangerouslySetInnerHTML` → 现代模板保留原始 `<img onerror>` → 浏览器加载失败图片时执行事件处理器。
- 证据：`.private/full-browser-20261130/continuation-cv-xss/templates.json`、`templates.png`、`diagnostic.json`。
- 状态：open；CV 下游 LIVE/PDF/提案链 blocked。

### CONT-AUTH-RACE-001：并发首注册双 superadmin

- 现象：两个同刻注册请求均返回 200，数据库得到两个 `role=superadmin,status=active` 用户；第二个独立空库复现相同结果。
- 不变量：空库首次管理员初始化必须保证最多一个 active superadmin。
- 根因链：注册路由先 `countActiveAdmins()` → 再判断 `isFirstAdmin` → 后调用 `users.create()`；三步之间没有事务锁或数据库唯一约束，两个请求可同时读到 0 并各自插入。
- 证据：`.private/full-browser-20261130/continuation-auth-empty-concurrent-b12-r5/concurrent/result.json`、`continuation-auth-empty-concurrent-b13-r6/`。
- 状态：open；首管理员引导签收 blocked。

### CONT-JD-IDENTITY-001：报告深链身份丢失

- 现象：JD 详情“查看评估报告”跳到 `/evaluate/reports`，未带 `reportId`；历史点击到达 `/evaluate?id=5` 后仍未呈现 R05。
- 不变量：跨页动作必须把所选业务身份贯穿到目标页，不能默认落到列表/总览。
- 根因链：JD 详情导航目标写死为报告列表；评估总览没有消费 `id` 查询参数并打开对应报告。
- 证据：`.private/full-browser-20261130/continuation-jd-b13-r3/results/jd-matrix-pg-jd-008-jd-report-1b7a497a57ad6403/`、`...history-9272aa6148d73a10/`。
- 状态：open；JD→报告→Tracker 链 blocked。

### CONT-SET-EXPORT-001：设置导出假成功

- 现象：PG-F1-R API 有 16 条 application，设置页“导出数据”下载的 Markdown 只有表头，0 条数据，且没有本地范围提示。
- 不变量：导出结果必须与用户所见“全部”范围一致，或明确声明仅本地。
- 根因链：Tracker 已服务端化 → 设置页 `exportAllData` 仍调用 `db.applications.toArray()` → IndexedDB 为空 → 导出空集合但返回成功下载。
- 证据：`.private/full-browser-20261130/continuation-settings-b13-r3/results/settings-matrix-pg-set-004-pg-f1-r-16-085ec9fbd3c6d039/attempt-1/downloads/001-applications.md`。
- 状态：open；数据管理签收 blocked。

## 3. 已通过/已执行结果

| 范围 | 结果 | 证据 |
|---|---|---|
| 新 fixture DB oracle | 13/13 pass | `docs/testing/full-browser/pg-f1-verification.json` |
| 原 PG-F1 + 导航 + PG-AUTH 基线 | 26/26 pass | `.private/full-browser-20261130/continuation-baseline-b08/` |
| 28 路由 1280/320 几何与运行时错误 | 30/30 pass | `.private/full-browser-20261130/continuation-viewport-b08-r3/` |
| F-10 未来七日面试 | 2/2 pass；B/C 入选，A/D 排除 | `.private/full-browser-20261130/continuation-f10-b10-r4/` |
| PG-AUTH 请求参数 | 5/5 pass | `.private/full-browser-20261130/continuation-auth-parameters-b11-r2/auth-parameters/` |
| PG-AUTH-008 限流与恢复 | 1/1 pass；真实等待 903 秒 | `.private/full-browser-20261130/continuation-auth-parameters-b11-r2/auth-rate-limit/` |
| PG-AUTH-011 旧 token | 3/3 pass；改密旧标签、禁用重放、角色重放 | `.private/full-browser-20261130/continuation-auth-session-b13-r5/` |
| PG-AUTH-005 顺序首注册 | 1/1 pass | `.private/full-browser-20261130/continuation-auth-empty-b11-r3/sequential/` |
| PG-AUTH-005 并发首注册 | fail（P0） | 见 P0 证据 |
| 导航尾斜线/非法 query/404 | 3/3 pass；侧栏用例待复跑 | `.private/full-browser-20261130/continuation-nav-edges-b13-r3/` |
| 设置 mutation/清除/改密入口 | 7 pass；导出 fail（P0） | `.private/full-browser-20261130/continuation-settings-b13-r3/` |
| Profile mutation/导出/重置/跨页 | 5 pass；1 个 AuthGate 时序失败待复跑 | `.private/full-browser-20261130/continuation-profile-b13-r2/` |
| Admin/Discover 首轮 | 15 pass / 5 fail / 4 blocked | `.private/full-browser-20261130/continuation-admin-discover-b13-r1/` |
| Security 首轮 | 6 pass / 8 fail / 4 blocked；多数为 helper 参数错误 | `.private/full-browser-20261130/continuation-security-b13-r1/` |
| Security 复跑 | 9 pass / 5 fail / 4 blocked；确认安全响应头缺口 | `.private/full-browser-20261130/continuation-security-b13-r2/` |
| JD 矩阵 | 21 pass / 4 fail / 10 blocked；两项 P0 身份问题稳定复现 | `.private/full-browser-20261130/continuation-jd-b13-r4/` |
| Tracker 矩阵 | 20 pass / 8 fail / 7 blocked；状态深链/拖拽/导出通过，焦点返回失败 | `.private/full-browser-20261130/continuation-tracker-b13-r4/` |
| Admin/Discover | 19 pass / 1 fail / 4 blocked | `.private/full-browser-20261130/continuation-admin-discover-b13-r2/` |
| Offer | 7 pass / 3 fail / 5 blocked | `.private/full-browser-20261130/continuation-offer-b13-r2/` |
| Analytics | 6 pass / 2 fail / 6 blocked | `.private/full-browser-20261130/continuation-analytics-b13-r2/` |
| Interview | 5 pass / 14 fail / 8 blocked；多项为日期/选择器/会话 harness 假设 | `.private/full-browser-20261130/continuation-interview-b13-r2/` |
| Agent Core | 2 pass / 5 fail / 4 blocked；durable pause/resume/cancel 通过 | `.private/full-browser-20261130/continuation-agent-core-b13-r1/` |
| A11y | 23 pass / 12 fail / 2 blocked；确认标签与焦点缺口 | `.private/full-browser-20261130/continuation-a11y-b13-r1/` |
| Performance | 6 pass / 2 fail / 2 blocked；记录到重复 session GET | `.private/full-browser-20261130/continuation-performance-b13-r1/` |

## 4. 测试/环境问题（不计产品缺陷）

- `CONT-VIS-TEST-001`：登录密码 fill 污染 session 截图权限； authenticated 几何/DOM 验证与截图分离后 30/30 pass。
- `CONT-AUTH-TEST-001–004`：`users/me` 响应形状、限流阈值、重复注册状态码、双标签 WindowProxy 生命周期假设错误；已分别修正并复跑。
- `CONT-SEED-001/002`：日期平移 seed 的 SQL 参数与 verifier 日期口径错误；batch 10 起 13/13 pass。
- `CONT-F10-TEST-001`：测试误用 `scheduled_at` 与周窗口结束时间；改用 `date` 和 `asOf+7d` 后 pass。
- `CONT-VITEST-FLAKE-001`：全量 Vitest 仍有 worker 异常退出；`maxWorkers=2` 时 3364 passed / 334 skipped，但 7 项未执行，不能签收。
- 页面首轮大量 `APP_NOT_OPEN`：API 读回早于 `app.open`；JD/Tracker/Interview/Profile/Memory 已补 `beforeEach`。
- 下载路径：e2e 返回相对 `downloads/...`，原测试按仓库根解析导致 ENOENT；新增 `tests/browser/helpers/download.ts` 按最新产物读取。
- 选择器：alert、kanban column、JD card、Tracker row 存在重复/祖先过宽；逐域收窄，首失败目录保留。

## 5. P2 产品问题

- `CONT-SEC-HEADERS-001`：登录页缺 CSP、X-Content-Type-Options、X-Frame-Options、Referrer-Policy；`/api/users/me` 401 缺 `Cache-Control: no-store`。curl 独立确认。
- `CONT-A11Y-LABELS-001`：登录用户名、Agent 搜索、CV 方向、Tracker 状态、Admin Memory Owner 等控件无可访问名称。
- `CONT-TRACK-FOCUS-001`：Tracker 详情 Sheet 关闭后焦点未回到触发行按钮。
- `CONT-PERF-SESSIONS-001`：20 次导航产生 24 次 `/api/sessions` GET，索引 2/6/12/16 重复。

## 6. 工程门禁

- `npx tsc --noEmit`：pass。
- `npx eslint src --quiet`：pass。
- `npx eslint tests/browser scripts/...`：pass。
- 全量 Vitest：未签收，见 `CONT-VITEST-FLAKE-001`。
- 生产构建 ×2：pass；两次均编译成功，各 11 个既有 Turbopack warning，无 error。

## 7. 尚未关闭

- W2 剩余页面矩阵与上述失败用例复跑。
- W3 Agent/Run/Gate 浏览器矩阵。
- W4/W5 78 主线、177 分支：缺独立 fixture/前缀，当前 blocked。
- W6 LIVE 双评、真实设备、FAULT 恢复：缺预算/设备/授权，当前 blocked。
- W7 长链/Journey/F 回归：依赖上述 P0 修复与 W3–W6。
- W8 性能/视觉/发布审计：性能只报原值；发布/canary 未授权。
