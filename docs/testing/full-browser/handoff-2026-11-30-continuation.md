---
status: in-progress
branch: fix/agent-runtime-reliability
timestamp: 2026-11-30T19:45:00+08:00
supersedes: handoff-2026-11-30.md
files_modified:
  - package.json
  - docs/testing/full-browser/
  - docs/testing/pm-lifecycle-exhaustive-browser-qa-plan-2026-11-30.md
  - e2e.browser.config.ts
  - scripts/build-full-browser-manifest.mjs
  - scripts/run-full-browser-smoke.mjs
  - scripts/run-pg-f1-app.mjs
  - scripts/run-pg-f1-browser.mjs
  - scripts/seed-pg-f1-fixture.mjs
  - scripts/verify-pg-f1-fixture.mjs
  - scripts/seed-empty-auth-fixture.mjs
  - scripts/run-empty-auth-app.mjs
  - scripts/run-empty-auth-browser.mjs
  - scripts/run-empty-auth-parameters.mjs
  - tests/browser/
---

# Handoff — 纸鸢求职全量浏览器续测（第二轮）

## Working on: 926 ID 全量穷举验收；当前停在 W2/W3 复跑与后续波次前置补齐

### Summary

项目仍在 `fix/agent-runtime-reliability`，HEAD `3efc895`。F-01–F-16 / C00–C13 产品修复已提交；本轮只新增测试基础设施、fixture、浏览器用例和文档，**产品源码未改、未提交、未 push、未部署**。

已建立 926 ID 账本，完成 W0/W1、PG-F1/PG-AUTH 主路径、W2 多数页面矩阵、Agent Core 首轮、性能与可访问性首轮。发现 **4 个 P0、4 个 P2 产品问题**，完整验收不可签收。下一会话应先重建 fixture，再复跑已修正的 harness，最后进入 W3–W8。

## 1. 新会话先读

按顺序读：

1. 本 handoff。
2. `docs/testing/full-browser/continuation-report-2026-11-30.md`：本轮结果、P0/P2 根因、工程门禁。
3. `docs/testing/pm-lifecycle-exhaustive-browser-qa-plan-2026-11-30.md`：926 ID 分母、波次、退出标准。
4. `docs/testing/full-browser/issue-ledger.csv`：37 条环境/测试/产品台账。
5. `docs/testing/full-browser/auth-parameters-evidence-2026-11-30.md`：认证补测实际结果。
6. `docs/testing/full-browser/pg-f1-fixture-manifest.json`：当前公开 fixture 元数据。
7. `docs/testing/full-browser/coverage-manifest.csv`：926 ID inventory，**尚未回填本轮执行状态**。

## 2. 当前环境与服务

- 仓库：`C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered`
- 分支 / HEAD：`fix/agent-runtime-reliability` / `3efc895`
- Node：`v24.22.1`
- Next：`16.4.6`
- Playwright：`1.60.0`
- PostgreSQL：`127.0.0.1:45441`，**禁止触碰主库 5432**
- Redis：`127.0.0.1:16379`，专用 QA 容器
- PG-F1 Web：`http://127.0.0.1:38086`，当前运行中
- PG-F1 Worker：当前运行中
- Chrome CDP：`127.0.0.1:39285`，当前运行中
- 主 QA Web：`127.0.0.1:38085`，当前停止
- Chrome profile：`C:/Users/Admin/Documents/求职/qa-chrome-profile`，不要移回仓库根

**重要进程教训**：普通后台任务会在 2 小时工具时限后被回收。Web/Worker 已改为 PowerShell `Start-Process` 脱离会话运行，日志在：

- `.private/full-browser-20261130/pg-f1-web.stdout.log`
- `.private/full-browser-20261130/pg-f1-web.stderr.log`
- `.private/full-browser-20261130/pg-f1-worker.stdout.log`
- `.private/full-browser-20261130/pg-f1-worker.stderr.log`

检查端口：

```bash
powershell.exe -NoProfile -Command "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { \$_.LocalPort -in 38085,38086,39285,45441,5432,16379 } | Select-Object LocalPort,OwningProcess | Sort-Object LocalPort | Format-Table -AutoSize"
```

可选 SerpAPI MCP 包仍会报 npm 404，但 Web/Worker 子进程可健康运行。**以端口、进程和 `curl /login` 为准，不要仅凭 launcher exit 127 重复启动。**

## 3. 当前 fixture 与重建要求

- 最新公开 batch：`20261130_13`
- 数据库：`qa_pg_f1_20261130_13`
- 业务日期：整体平移到 `2026-11-30`
- 私有 fixture：`.private/qa-pm-lifecycle-20261127/pg-f1-fixture.json`
- 私有运行环境：`.private/qa-pm-lifecycle-20261127/runtime.env.json`
- 主 QA 凭据：`.private/qa-pm-lifecycle-20261127/credentials.json`

**batch 13 已被测试修改**：PG-AUTH 改密、Profile/Settings mutation、Agent sessions、Tracker 状态与面试轮次、安全测试临时对象等都留下过状态。安全测试残留 `SEC-ISO-*` Offer 已清理，但下一轮仍必须重新 seed，不能直接复用。

推荐下一批：

```bash
npm run e2e:pg-f1:seed -- --batch=20261130_14 --calendar-date=2026-11-30
npm run e2e:pg-f1:verify
```

seed 创建新库，不清理旧库；旧 `qa_pg_f1_*` 与 `qa_pg_empty_auth_*` 全部保留，禁止擅自 DROP。

## 4. 启动 Web / Worker（脱离会话）

重建 batch 后，先停止旧 38086 Web/Worker，再启动：

```bash
powershell.exe -NoProfile -Command '$repo="C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered"; $log="C:\Users\Admin\Documents\求职\zhiyuan-job-assistant-recovered\.private\full-browser-20261130"; Start-Process -FilePath "node" -ArgumentList "scripts/run-pg-f1-app.mjs","web" -WorkingDirectory $repo -RedirectStandardOutput "$log\pg-f1-web.stdout.log" -RedirectStandardError "$log\pg-f1-web.stderr.log" -WindowStyle Hidden -PassThru; Start-Process -FilePath "node" -ArgumentList "scripts/run-pg-f1-app.mjs","worker" -WorkingDirectory $repo -RedirectStandardOutput "$log\pg-f1-worker.stdout.log" -RedirectStandardError "$log\pg-f1-worker.stderr.log" -WindowStyle Hidden -PassThru'
```

验证：

```bash
curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:38086/login
```

## 5. 已通过结果（最新证据）

| 范围 | 结果 | 证据 |
|---|---|---|
| 生产构建 ×2 | pass；各 11 个既有 warning，无 error | 本轮 terminal output |
| TypeScript | pass | `npx tsc --noEmit` |
| ESLint src + tests/browser + QA scripts | pass | 本轮 terminal output |
| 新 fixture DB oracle | 13/13 pass | `docs/testing/full-browser/pg-f1-verification.json` |
| 原 PG-F1 + 导航 + PG-AUTH 基线 | 26/26 pass | `.private/full-browser-20261130/continuation-baseline-b08/` |
| 28 路由 1280/320 几何与运行时错误 | 30/30 pass | `.private/full-browser-20261130/continuation-viewport-b08-r3/` |
| F-10 未来七日面试 | 2/2 pass；B/C 入选，A/D 排除 | `.private/full-browser-20261130/continuation-f10-b10-r4/` |
| PG-AUTH 请求参数 | 5/5 pass | `.private/full-browser-20261130/continuation-auth-parameters-b11-r2/auth-parameters/` |
| PG-AUTH-008 限流与恢复 | 1/1 pass；真实等待 903 秒 | `.private/full-browser-20261130/continuation-auth-parameters-b11-r2/auth-rate-limit/` |
| PG-AUTH-011 旧 token | 3/3 pass | `.private/full-browser-20261130/continuation-auth-session-b13-r5/` |
| PG-AUTH-005 顺序首注册 | 1/1 pass | `.private/full-browser-20261130/continuation-auth-empty-b11-r3/sequential/` |
| JD 矩阵 | 21 pass / 4 fail / 10 blocked | `.private/full-browser-20261130/continuation-jd-b13-r4/` |
| Tracker 矩阵 | 20 pass / 8 fail / 7 blocked | `.private/full-browser-20261130/continuation-tracker-b13-r4/` |
| Admin/Discover | 19 pass / 1 fail / 4 blocked | `.private/full-browser-20261130/continuation-admin-discover-b13-r2/` |
| Offer | 7 pass / 3 fail / 5 blocked | `.private/full-browser-20261130/continuation-offer-b13-r2/` |
| Analytics | 6 pass / 2 fail / 6 blocked | `.private/full-browser-20261130/continuation-analytics-b13-r2/` |
| Interview | 5 pass / 14 fail / 8 blocked | `.private/full-browser-20261130/continuation-interview-b13-r2/` |
| Agent Core | 2 pass / 5 fail / 4 blocked | `.private/full-browser-20261130/continuation-agent-core-b13-r1/` |
| A11y | 23 pass / 12 fail / 2 blocked | `.private/full-browser-20261130/continuation-a11y-b13-r1/` |
| Performance | 6 pass / 2 fail / 2 blocked | `.private/full-browser-20261130/continuation-performance-b13-r1/` |
| Security | 9 pass / 5 fail / 4 blocked | `.private/full-browser-20261130/continuation-security-b13-r2/` |

## 6. P0 产品问题（未修，禁止用测试改动掩盖）

### CONT-CV-XSS-001：CV 现代双栏预览 XSS

- 根因：`renderMarkdown` 未转义 HTML，`PreviewBlock` 直接 `dangerouslySetInnerHTML`；现代模板保留 `<img onerror>` 并执行。
- 证据：`.private/full-browser-20261130/continuation-cv-xss/templates.json`、`templates.png`。
- 影响：CV 下游 LIVE/PDF/提案链 blocked。

### CONT-AUTH-RACE-001：并发首注册双 superadmin

- 根因：`countActiveAdmins()` 与 `users.create()` 之间无事务锁/唯一约束，两个请求同时读到 0。
- 证据：`.private/full-browser-20261130/continuation-auth-empty-concurrent-b12-r5/concurrent/result.json`、`continuation-auth-empty-concurrent-b13-r6/`。
- 两个独立空库均复现。

### CONT-JD-IDENTITY-001：报告深链身份丢失

- 根因：JD 详情导航写死 `/evaluate/reports`；历史 `/evaluate?id=5` 未打开 R05。
- 证据：`.private/full-browser-20261130/continuation-jd-b13-r4/results/jd-matrix-pg-jd-008-jd-report-1b7a497a57ad6403/`、`...history-9272aa6148d73a10/`。

### CONT-SET-EXPORT-001：设置导出假成功

- 根因：Tracker 已服务端化，设置页仍读 IndexedDB；服务器 16 条、下载 0 条且无范围提示。
- 证据：`.private/full-browser-20261130/continuation-settings-b13-r3/results/settings-matrix-pg-set-004-pg-f1-r-16-085ec9fbd3c6d039/attempt-1/downloads/001-applications.md`。

## 7. P2 产品问题（未修）

- `CONT-SEC-HEADERS-001`：登录页缺 CSP、X-Content-Type-Options、X-Frame-Options、Referrer-Policy；`/api/users/me` 401 缺 `Cache-Control: no-store`。
- `CONT-A11Y-LABELS-001`：登录用户名、Agent 搜索、CV 方向、Tracker 状态、Admin Memory Owner 等控件无可访问名称。
- `CONT-TRACK-FOCUS-001`：Tracker 详情 Sheet 关闭后焦点未回到触发行。
- `CONT-PERF-SESSIONS-001`：20 次导航产生 24 次 `/api/sessions` GET，索引 2/6/12/16 重复。

## 8. 尚未关闭的测试/harness 问题

这些不是产品缺陷，下一会话可继续修测试基础设施，但不要改产品源码：

- JD：编辑后 card 过滤仍要求旧 `PG-F1-R Report` 前缀；PDF `download.saveAs canceled`。
- Tracker：row/kanban 选择器仍不稳；面试状态轮询 5s 太短；详情焦点失败已登记 P2。
- Interview：硬编码 10 月日期未随 fixture 平移；`面试看板` 路由假设、focusAreas 字符串/数组假设、历史用例 180s 超时。
- Offer：`确定年现金 440K` 文案假设；`applicationId` 入口 heading 假设；安全残留已清理。
- Analytics：`asOf` 动态时间直接全量比较；拒因免责声明被正则误判，已修但待复跑。
- Admin：security-events `selectOption('success')` 仍无法 action，需查 e2e select 参数形状。
- Security：XHR 自动带 Origin 导致“缺 Origin”用例无效；JD card 双重匹配；安全头缺口是真实 P2。
- A11y：label/aria 缺口是真实 P2；reduced-motion harness page 查找失败。
- Performance：admin/users 首操作等待响应超时；重复 session GET 是真实 P2。
- Agent Core：`readRuns`/session messages 响应形状、`newSession=1` 懒创建假设、handoff 前未 `app.open`；durable pause/resume/cancel 已通过。
- Profile：PG-PROFILE-002 一次 AuthGate 时序失败，建议 `--grep=PG-PROFILE-002` 隔离复跑。
- Memory：shell alert 被误计为业务错误；discovery toggle 一次 AuthGate 时序失败。
- Nav：侧栏断言已改为 localStorage；`/interview/` 曾出现空白主区，需隔离复跑确认是否产品问题。

## 9. 下一步执行顺序

1. **重建 batch 14**，验证 13/13，脱离会话重启 Web/Worker。
2. 复跑已修正的 Analytics、Profile、Memory、Nav。
3. 修测试 harness 后复跑 JD/Tracker/Interview/Offer/Admin/Security/A11y/Performance/Agent Core。
4. 补 W3 完整 AC/XAC/XCR、12×16、Agent Run UI 10 题时序专项。
5. 准备 W4/W5 独立 owner/fixture/前缀，执行 78 主线和 177 分支。
6. 冻结 LIVE 模型预算、真实设备、FAULT 授权后执行 W6。
7. W7 长链/Journey/F 回归与 W8 性能/视觉/安全/发布审计。
8. 回填 `coverage-manifest.csv` 的 implementation/execution/capability/applicable/evidence/issue 字段；当前仍是 inventory_only。

## 10. 常用命令

```bash
# 新 fixture
npm run e2e:pg-f1:seed -- --batch=20261130_14 --calendar-date=2026-11-30
npm run e2e:pg-f1:verify

# 单文件/多文件浏览器矩阵
npm run test:e2e:browser:pg-f1 -- --files=tests/browser/pages/jd-matrix.e2e.ts --trace on --output .private/full-browser-20261130/<new-run-name>
npm run test:e2e:browser:pg-f1 -- --files=tests/browser/pages/admin-matrix.e2e.ts,tests/browser/pages/discover-matrix.e2e.ts --trace on --output .private/full-browser-20261130/<new-run-name>

# 认证参数（只跑一个 suite）
node scripts/run-empty-auth-parameters.mjs --only=auth-session-lifecycle --output .private/full-browser-20261130/<new-run-name>

# 空库首注册
E2E_EMPTY_AUTH_CDP_ENDPOINT=http://127.0.0.1:39285 node scripts/run-empty-auth-browser.mjs --mode=concurrent --output .private/full-browser-20261130/<new-run-name>

# 工程门禁
npx tsc --noEmit
npx eslint src --quiet
npm run build:production
```

`run-pg-f1-browser.mjs` 支持 `--files=`，未传时默认跑 PG-F1/导航/PG-AUTH 三文件。运行前只清理专用 Redis 的 `auth:login:*`、`auth:password-recovery:*`、`auth:step-up:failure:*`，不要改成 `FLUSHALL`。

下载文件辅助：`tests/browser/helpers/download.ts`。e2e 返回的 `download.path` 是相对路径，不能直接在仓库根 `readFile`。

## 11. Vitest 状态

全量 Vitest **不可签收**：

- 默认并行曾 3364 passed / 1 failed / 334 skipped，伴随 worker 异常。
- `fix24` 隔离 13/13 pass。
- `maxWorkers=2` + 显式 Chrome 路径：3364 passed / 334 skipped，但 1 个 worker 异常退出，7/3705 未执行。
- 不得把部分通过折算为全绿。

## 12. 首失败证据不要覆盖

关键目录：

- `.private/full-browser-20261130/continuation-viewport-b08-r1/`：secret fill 污染截图权限。
- `.private/full-browser-20261130/continuation-auth-parameters-b10-r1/`：认证响应形状/限流阈值/重复注册假设。
- `.private/full-browser-20261130/continuation-f10-b10-r3/`：未来窗口 oracle 错误。
- `.private/full-browser-20261130/continuation-cv-xss/`：CV XSS 独立复现。
- `.private/full-browser-20261130/continuation-auth-empty-concurrent-b12-r5/`：双 superadmin 首败。
- `.private/full-browser-20261130/continuation-jd-b13-r3/`：报告身份首败。
- `.private/full-browser-20261130/continuation-settings-b13-r3/`：空导出首败。
- `.private/full-browser-20261130/continuation-security-b13-r1/`：helper JSON 参数首败。
- `.private/full-browser-20261130/continuation-tracker-b13-r1/` 至 `r4`：选择器与等待演进。
- `.private/full-browser-20261130/continuation-interview-b13-r1/` 至 `r2`：harness 假设演进。

新证据另存新目录，不覆盖首败，不用重跑成功抹掉 flaky/失败历史。

## 13. 安全边界

- 不使用生产，不访问真实用户，不向外部招聘平台投递或发送消息。
- 不接受外部 Offer、不办理入职、不触发外部承诺。
- 不触碰 PostgreSQL 5432；只用 45441 专用实例/库。
- `.scratch/` 历史内容含部署私钥，禁止读取、stage、输出或迁移时打开。
- `.private/` 禁止入库；credentials、JWT/CSRF secret、模型 key 不写入文档、日志、截图、handoff。
- 故障注入只在隔离环境，先校验预期数据库名与 test tenant。
- push/PR/合并/部署必须再次获得用户明确批准。

## 14. Decisions Made

- 产品源码本轮未改；P0/P2 只记录根因和证据，等待统一修复方案。
- 业务日期通过 `--calendar-date=` 整体平移，保持事件序列相对关系。
- 真实浏览器是业务输入主通道；API/PG 只做独立读回或明确标注的 API-INTEGRATION。
- 认证限流用例真实等待 `Retry-After`，不删 Redis 键冒充恢复。
- 测试 harness 问题可以修；产品缺陷不得通过改预期掩盖。
- 首败永久保留，重跑另存目录。
- Web/Worker 使用脱离会话的 `Start-Process`，避免工具超时回收。

## 15. Notes

- 当前 `git status` 只有 `package.json`、测试基础设施、fixture 文档和 `tests/browser/` 变更；产品源码无 diff。
- 当前没有 commit、push、PR 或部署。
- 38086 Web/Worker 与 Chrome 39285 当前运行中；主 QA 38085 已停止。
- gstack checkpoint 基础设施不可用，handoff 落在仓库 `docs/testing/full-browser/`。
