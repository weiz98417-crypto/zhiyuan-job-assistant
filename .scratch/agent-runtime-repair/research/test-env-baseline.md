# 测试环境基线：45441 PostgreSQL、Playwright Chromium 与全量 Vitest

- 关联 ticket：`01-test-environment-baseline`（本文件，只做工作不改票状态）、`16-test-baseline-recovery`（消费方）
- 日期：2026-11-08（Asia/Shanghai）
- 方法：只读研究 + 环境准备。未修改任何仓库源码；仅新增本文件与 `vitest-baseline-run.txt` 两个交付文件，以及仓库外的 PG 数据目录和 Playwright 浏览器缓存。
- 合规：未连接/触碰 5432 主库及其 Windows 服务；未读取任何 `.env*` 文件内容（仅做存在性检查）；未执行 git 写操作；未安装系统级软件。

---

## 0. 结论先行

1. **专用 PostgreSQL 已就绪**：本机二进制 initdb + pg_ctl 直接启动成功（无需 Docker 备选），`127.0.0.1:45441`，PostgreSQL 17.10，角色 `fix01_fixture`（superuser + createdb，trust），CREATE/DROP DATABASE 冒烟通过，全量测试期间 fixture 实际创建/清理 `pg_only_*` 临时库且无残留。
2. **Playwright Chromium 已就绪（E2E-007 解除）**：playwright 1.64.1 + Chrome for Testing 156.0.8078.4；`chromium.launch({headless:true}) + newPage + close` 验证通过；历史 `spawn UNKNOWN` 未复现。官方 CDN 下载 headless shell 被限速（~25KB/s），改用 `PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright` 后 ~30 秒完成。
3. **全量 Vitest 基线（最终 run， artifact 已存）**：`Test Files 4 failed | 400 passed | 25 skipped (429)`；`Tests 11 failed | 2831 passed | 333 skipped (3175)`；无未处理错误；**退出码 1**；耗时 153.37s。
4. **141 个 ECONNREFUSED 45441 环境阻断全部清零**（输出中 ECONNREFUSED 计数 = 0）。剩余 **11 个失败与此前登记的真实失败完全吻合（4+5+1+1），无新增确定性失败**。
5. 观察到 2 次非确定性基础设施抖动（4 轮跑中各 1 次）：worker fork 意外退出、fix24 `vi.waitFor` 超时；均属 E2E-011 同族的测试基础设施不稳定，供 ticket 16 记录。
6. 未解决环境项：E2E-008（fixture 用户名污染，测试基础设施问题）、E2E-009（外部字体 ORB 阻断，视觉验收 blocked）、E2E-010（**需要用户提供 DEEPSEEK_API_KEY**，本机无 `.env.local`）、E2E-011（报告/退出码竞态，历史已复现）。详见 §6。

---

## 1. 专用 PostgreSQL 127.0.0.1:45441

### 1.1 启动命令（已执行，可重复）

数据目录在仓库外：`C:/Users/Admin/pg-test-45441`（执行前确认不存在，全新初始化，未覆盖任何已有数据）。

```bash
"C:/Program Files/PostgreSQL/17/bin/initdb.exe" -D "C:/Users/Admin/pg-test-45441" -U fix01_fixture --auth=trust -E UTF8 --no-locale
# 退出码 0；locale "C"，UTF8，Windows 共享内存实现

"C:/Program Files/PostgreSQL/17/bin/pg_ctl.exe" -D "C:/Users/Admin/pg-test-45441" -l "C:/Users/Admin/pg-test-45441.log" -o "-p 45441 -h 127.0.0.1" -w start
# 退出码 0；server started
```

停止/重启（供后续阶段使用）：

```bash
"C:/Program Files/PostgreSQL/17/bin/pg_ctl.exe" -D "C:/Users/Admin/pg-test-45441" -w stop
"C:/Program Files/PostgreSQL/17/bin/pg_ctl.exe" -D "C:/Users/Admin/pg-test-45441" -l "C:/Users/Admin/pg-test-45441.log" -o "-p 45441 -h 127.0.0.1" -w start
```

### 1.2 验证证据

| 检查 | 结果 |
|---|---|
| `psql -h 127.0.0.1 -p 45441 -U fix01_fixture -d postgres -c "select version();"` | PostgreSQL 17.10 on x86_64-windows, msvc-19.44.35226, 64-bit |
| 角色权限 | `fix01_fixture`: rolsuper=t, rolcreatedb=t |
| `CREATE DATABASE fix01_smoke_tmp;` → `DROP DATABASE fix01_smoke_tmp;` | 均成功；库列表回到 postgres/template1/template0 |
| 监听 | `netstat`: 仅 `127.0.0.1:45441 LISTENING`，postmaster PID 4672（与 5432 无任何交集） |
| fixture 实战 | 全量 Vitest 期间 `pg_only_<uuid>` 临时库随建随删；跑完后查询 `pg_database WHERE datname LIKE 'pg_only_%'` 为空 |
| 连接串契约 | `src/__tests__/helpers/postgres-fixture.ts:12-15` 默认 `postgresql://fix01_fixture@127.0.0.1:45441/postgres`；shell 中 `TEST_DATABASE_URL` 未设置 → 默认值生效，host/port/path 校验通过 |

PG 日志（`C:/Users/Admin/pg-test-45441.log`）中的 ERROR/FATAL 均为无害项：测试故意注入的 `synthetic persistence failure`、append-only 触发器拦截、缺表负路径断言，以及 teardown 时连接与 DROP DATABASE 竞态的 `FATAL: database "pg_only_..." does not exist`（fixture 注释已说明该竞态；未造成测试失败）。

Docker 备选方案未启用（initdb 一次成功）。未安装任何系统软件。

---

## 2. Playwright Chromium（E2E-007）

### 2.1 版本事实

| 项 | 值 |
|---|---|
| package.json 声明 | `dependencies.playwright: ^1.59.1`；**未声明 `@playwright/test`**（node_modules 中也不可解析） |
| 实际安装 | playwright 1.64.1（其内嵌 playwright-core 1.64.1）；顶层另有 hoisted playwright-core 1.63.0 属其他依赖树，playwright 不解析到它 |
| 浏览器 | Chrome for Testing **156.0.8078.4**（playwright chromium v1248） |
| 缓存目录 | `C:/Users/Admin/AppData/Local/ms-playwright/`：chromium-1248、chromium_headless_shell-1248、ffmpeg-1013、winldd-1007 |
| lockfile | 未改动；未 npm install 任何依赖 |

### 2.2 安装过程（含限速绕行）

1. 初始 `npx playwright install chromium`：完整 Chromium（197.5MiB）从 `cdn.playwright.dev` 下载成功并解压；FFmpeg 成功；**headless shell（118.1MiB）被限速至 ~25KB/s**（预计 50+ 分钟）。
2. 探测镜像：`https://cdn.npmmirror.com/binaries/playwright/builds/cft/156.0.8078.4/win64/chrome-headless-shell-win64.zip` 存在（Content-Length 123826519，与官方一致），实测 3.8MB/s。
3. 停止慢速安装任务，改用镜像重跑：

```bash
PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright npx playwright install chromium
# 退出码 0；已装组件自动跳过，headless shell + winldd ~30 秒完成
```

### 2.3 启动验证（node 脚本，均通过）

```js
const { chromium } = require('playwright');
const browser = await chromium.launch({ headless: true });   // 默认 headless shell
console.log(browser.version());                              // 156.0.8078.4
const page = await browser.newPage();
await page.setContent('<h1>fix01-env-probe</h1>');
await page.textContent('h1');                                // fix01-env-probe
await page.close(); await browser.close();                   // LAUNCH_VERIFY_OK
```

- `chromium.launch({headless:true})`（headless shell）：OK。
- `chromium.launch({headless:true, channel:'chromium'})`（完整浏览器新 headless）：OK。
- `chromium.executablePath()` = `.../chromium-1248/chrome-win64/chrome.exe`，存在。

**E2E-007 状态更新**：本机原生 Chromium 启动已可用，历史 `browserType.launch: spawn UNKNOWN` 未复现；浏览器 E2E 套件本轮未重跑（超出票 01 范围），CDP 替代路径是否仍需保留由 ticket 18 决定。

**连带发现**：`src/__tests__/fix18-report-access.postgres.test.ts:20-22` 在 beforeAll 中要求真实 Chromium（`FIX18_CHROMIUM_EXECUTABLE` / `FIX09_CHROMIUM_EXECUTABLE` / `findChromiumOptional()`），缺失时整个套件抛错。Chromium 装好后该套件 **13/13 通过**（`src/lib/server/report-pdf-service.ts:40-44` 用 executablePath 指向完整 chrome.exe，不依赖 headless shell）。

---

## 3. 全量 Vitest 基线

### 3.1 命令与退出码

```bash
cd C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered
npx vitest run > .scratch/agent-runtime-repair/research/vitest-baseline-run.txt 2>&1
echo "VITEST_EXIT_CODE=$?"   # → 1（单独记录，未经管道掩盖）
```

artifact：`.scratch/agent-runtime-repair/research/vitest-baseline-run.txt`（最终 run 完整输出，2070 行内）。

### 3.2 运行环境快照

| 项 | 值 |
|---|---|
| 源码提交 | HEAD `9fb5aa5`（docs(test): hand off lifecycle cases...），工作区有 **125 个未提交修改文件**（ticket 02 范围；本基线反映当前工作区而非干净提交） |
| Node / vitest | v24.15.0 / vitest ^4.1.6（配置：node 环境，include `src/__tests__/**/*.test.ts(x)`，testTimeout 10s，无 globalSetup） |
| 测试文件 | 磁盘 431 个匹配名，其中 2 个是同名**目录**（`model-gateway.test.ts/`、`lifecycle-offer-source.regression.test.ts/`，空目录），vitest 实际收集 429 |
| 环境变量 | `TEST_DATABASE_URL`/`DB_DRIVER`/`DATABASE_URL`/`DEEPSEEK_API_KEY` 均未设置；`.env`/`.env.local`/`.env.development`/`.env.test` 均不存在（仅存在性检查，未读内容） |
| PostgreSQL | 专用 45441（§1），全程未触碰 5432 |

### 3.3 最终基线数字（run 4，19:39:42 起，153.37s）

```
Test Files  4 failed | 400 passed | 25 skipped (429)
     Tests  11 failed | 2831 passed | 333 skipped (3175)
  Errors  0（无未处理错误）
退出码 1
```

计数闭合校验：4+400+25=429；11+2831+333=3175。输出中 `ECONNREFUSED` 出现次数 = **0**。

### 3.4 与此前基线对照

| 指标 | 此前（无 45441） | 本次（环境就绪） | 变化 |
|---|---:|---:|---|
| 失败文件 | 59 | 4 | -55 |
| 失败测试 | 152 | 11 | **-141（恰等于此前 ECONNREFUSED 45441 的数量）** |
| 通过测试 | 2500 | 2831 | +331 |
| 跳过测试 | 512 | 333 | -179（DB 就绪后部分条件套件不再跳过 + 工作区测试集本身有变动） |
| 总测试 | 3164 | 3175 | +11（工作区含未提交契约改动，测试集非同一版本，总数不宜直接对比） |

结论：**环境阻断清零成立**；152 - 141 = 11，与登记的真实失败数严格吻合。

### 3.5 运行历史与抖动记录（4 轮，供 ticket 16 评估稳定性）

| 轮次 | 时间 | 结果 | 备注 |
|---|---|---|---|
| run 1 | 18:49:34，171.91s | 5 failed files / 11 failed tests / 2818 passed / 346 skipped，exit 1 | Chromium 尚未装完：fix18 套件 beforeAll 抛"真实 PDF 回归需要 Chromium"（环境阻断，13 tests 计为跳过）；其余即已知 11 失败 |
| run 2 | 19:31:32，152.17s | 4 failed files / 11 failed tests / 2824 passed / 333 skipped + **1 unhandled error**，exit 1 | fix18 转为 13/13 通过；一个 vitest worker fork 意外退出（`[vitest-pool]: Worker forks emitted error / Worker exited unexpectedly`），`application-pipeline-workflow.test.ts` 无结果行（计数缺 1 文件/7 tests）；该文件**单跑 14/14 通过**（11.5s）→ 判定为瞬时基础设施抖动 |
| run 3 | 19:36:05，154.75s | 5 failed files / **12** failed tests / 2830 passed / 333 skipped，exit 1 | 新增 1 个非确定性失败：`fix24-application-followup.postgres.test.ts` "stops using frozen handoff evidence when the successor retracts access before execution (already current-only: false)" — `Timed out in waitFor!`（:328）；该测试 run1/run2/run4 均通过 → 计时抖动（并行负载下 worker 轮询超时），非确定性契约失败 |
| **run 4（artifact）** | 19:39:42，153.37s | **4 failed files / 11 failed tests / 2831 passed / 333 skipped，0 errors，exit 1** | 干净收敛：恰好已知 11 个真实失败，无任何环境阻断/未处理错误 |

抖动率：4 轮中 2 轮出现 1 次基础设施级异常（worker 崩溃 / waitFor 超时），与 E2E-011 登记的"全量统计不具备稳定终态"同族。ticket 16 建立发布门禁时建议：失败重跑甄别机制 + 记录 worker 崩溃证据；必要时评估 vitest pool/并发配置（本轮未改任何配置）。

---

## 4. 真实失败清单（11 个，与此前登记完全吻合，无新增）

### 4.1 `src/__tests__/durable-collaboration-runtime.test.ts` — 4 个（handoff 白名单）

测试名（同一断言 :280，四个参数变体）：
- `recovers an interrupted handoff through normal Worker execution (custom) and retains its specialist, authorization and tool scope`
- 同上 `(default)`
- 同上 `(default_readonly)`
- 同上 `(default_empty)`

原因：中断恢复后 checkpoint 里 `specialistHandoff.allowedTools` 实际为 6 个只读工具（`read_file/get_profile/fetch_jd_content/analyze_jd_risks/decode_black_market_terms/get_report_detail`，custom 变体还含 `get_recent_jd_context`），与测试期望的白名单不一致（default_readonly/default_empty 变体期望含 `update_report_metadata`）——handoff 工具白名单契约漂移。归属建议：**ticket 15（handoff-intent-security）**判定白名单应扩还是应收。

### 4.2 `src/__tests__/lifecycle-positioning-delivery.test.ts` — 5 个（失败回复缺失）

- 3× `does not mark a summary successful when the user explicitly requested the next question: <用户输入变体>`（"先别收口，请继续问一个最需要了解的具体问题，不要保存。"/"继续当前自我定位引导，先纠正一下：我26岁…请读取自我定位引导框架…不保存长期画像或记忆。"/"请提出当前阶段的一个问题让我回答。"）— :71：`outcome="failed"` 成立，但 `result.saved` 中找不到 assistant 消息（findLast → undefined），**失败路径没有落库任何失败回复**。
- 1× `does not turn repeated generic completion into an invented positioning result or a nonexistent question` — :98：失败路径回复是编造的泛化问题"你过去做过哪些工作？"，而非期望的"未能生成有效"失败告知。
- 1× `rejects an unsupported personal skill claim instead of laundering it into a successful template` — :107：同样 saved assistant 回复缺失（undefined）。

原因归纳：定位引导失败/拒绝路径的**用户可见失败回复未交付**（缺失或替换为编造问题）。归属建议：**ticket 16**（联同 ticket 18 的内容质量验收）。

### 4.3 `src/__tests__/server-agent-model-read-tools.test.ts` — 1 个（evaluate_jd 契约）

- `never dispatches the read-only JD tool through the durable persistence pipeline` — :53：`evaluateJD.handler` 实际调用 `boundaries.runDurableJDEvaluation` 1 次（期望 0 次），只读 JD 评估被派发进 durable 持久化管线。归属建议：**ticket 16**（读写边界契约）。

### 4.4 `src/__tests__/production-incident-eval-manifest.eval.test.ts` — 1 个（标记漂移）

- `binds every declared test marker to executable local evidence` — :79：manifest 条目 `PE2E-RUNTIME-001`（fixtures/production-incident-eval-manifest.ts:1170-1184）声明 testIds `["safe failure","bounded assistant text"]`，绑定 `agent-runtime-protocol-regressions.test.ts` 等源码中已不含 `safe failure` 标记（测试名在未提交契约改动中漂移）。属**测试契约需要更新**而非产品回归。归属建议：**ticket 16**（清理时联动 ticket 17）。

### 4.5 核对结论

4（durable-collaboration）+ 5（lifecycle-positioning）+ 1（read-tools）+ 1（manifest）= **11，与票 16 预登记清单逐条吻合；无新增确定性失败**。run3 的 fix24 超时与 run2 的 worker 崩溃均为非确定性抖动（§3.5），不计入真实失败。

---

## 5. 跳过项（25 文件 / 333 tests）：opt-in 真实集成套件的环境门控

跳过是 `describe.skipIf` 的设计行为（缺专用环境变量即整组跳过），**不是失败**。门控清单（供 ticket 16 决定是否补齐环境以启用）：

| 环境变量 | 门控套件 |
|---|---|
| `FIX01_DATABASE_URL` … `FIX13_DATABASE_URL`（FIX01/02/03/05/06/07/08/09/10/11/12/13） | resume-import-boundary、fix02…fix13 共 12 个 `.postgres.test.ts`（各自要求专用独立 PG 连接串） |
| `FIX22_REDIS_URL`（必须 127.0.0.1:56342/0） | fix22-auth-flow.postgres |
| `FIX22_REAL_TTL=1` + `FIX22_REDIS_URL` | fix22-auth-ttl.postgres（跨真实 Redis 小时级过期） |
| `SPEC40_RUNTIME_DATABASE_URL` | spec40-runtime-postgres.integration、profile-signal-capture、legacy-run-migration-batch |
| `SPEC40_MEMORY_DATABASE_URL` | spec40-memory-admission、spec40-memory-ledger、memory-release-preflight、memory-restore-erasure-witnesses |
| `SPEC40_MEMORY_RETRIEVAL_DATABASE_URL` | spec40-memory-retrieval |
| `SPEC40_INTERVIEW_DATABASE_URL` | interview-postgres-checkpoint.integration |
| `SPEC40_COLLABORATION_DATABASE_URL` | durable-collaboration-postgres.integration |
| `POSITIONING_POSTGRES_TEST_URL` | positioning-source-confirmation |
| `DEEPSEEK_API_KEY` + `AGENT_EVAL_MODE` | agent-llm-scored-judge.eval（live 裁判） |
| `DEEPSEEK_API_KEY` | interview-rubric-calibration.eval（部分 tests 跳过） |

注意：这些门控变量与 fixture 默认的 `TEST_DATABASE_URL` 是**两套契约**；45441 就绪只解除了默认 fixture 路径的阻断，上表套件仍需各自的专用 DB/Redis 环境（Redis 56342 等本轮未准备，超出票 01 范围）。

---

## 6. E2E 环境项（只记录要求，未修复）

来源：`docs/testing/full-test-report-2026-11-05.md` §3（E2E-007 见 §2 已解除）。

### E2E-008：测试 fixture 重复运行后用户名污染（:127-135）

- 定义：FIX-22 重复执行时注册测试用同一 batch 派生用户名，服务返回 409，测试却等待"注册成功"；干净数据库下通过。
- 环境要求：每次执行生成唯一 fixture/用户名，或开始前强制清理专用数据库并记录清理证据；重复执行结果必须可比。
- 状态：**未解决**（已确认测试基础设施问题，P1）。浏览器 E2E 的 FIX-22 路径本轮未重跑。注：Vitest 的 `postgres-fixture.ts` 每测试用 `pg_only_<uuid>` 唯一临时库，该路径不受此污染影响；污染发生在浏览器 E2E 的固定 batch 用户名。

### E2E-009：外部字体请求被浏览器网络策略阻断（:137-145）

- 定义：多套件记录 `GET https://fonts.googleapis.com/... ERR_BLOCKED_BY_ORB`；隔离浏览器网络策略阻断外部字体，改变字体/排版/文本宽度渲染。
- 环境要求：测试环境提供本地字体或允许受控资源；视觉验收必须记录字体加载状态，否则视觉/布局测试不能计为完整通过。
- 状态：**未解决**（blocked for visual fidelity，S3/P2）。仓库存在 `fonts/` 目录可作为本地字体源候选（本轮未验证其接入方式）。

### E2E-010：隔离新闻摘要缺少 DeepSeek key（:147-155）

- 定义：隔离页面日志 `DEEPSEEK_API_KEY not configured`，新闻摘要降级为 raw titles；是环境配置缺失，不是 MiMo e2e key 缺失。
- 环境要求：**需要用户提供 `DEEPSEEK_API_KEY`**。本机核实：`.env.local` 不存在（`.env`/`.env.development`/`.env.test` 亦不存在，仅存在性检查未读内容），shell 环境中 `DEEPSEEK_API_KEY` 未设置。缺 key 时页面应明确标记降级状态，不把原始标题当完整摘要。
- 状态：**未解决**（内容验收 blocked，S2/P1）；连带 §5 的两个 live eval 套件保持跳过。

### E2E-011：全量 Vitest 报告生成时仍有测试运行（:157-165）

- 定义：2026-11-05 全量 JSON 报告 2998 项/2661 通过/0 失败/334 pending、`success=true`，但生成 JSON 时仍有测试运行，进程退出码 1；报告生成与运行中测试存在时序竞争。
- 环境要求：所有测试结束后再生成报告；退出码、JSON 状态、终端摘要三者一致；pending 独立统计。
- 状态：历史**已复现，未修复**（测试基础设施 P1）。本轮 4 次运行均用默认终端 reporter（未生成 JSON 报告），最终 run 计数闭合、退出码与摘要一致（exit 1 由 11 个真实失败导致，非竞态）；但 run2 worker 崩溃 / run3 waitFor 超时说明全量终态稳定性问题仍在（§3.5），ticket 16 建门禁时需一并处理。

---

## 7. 对 ticket 16 的输入

1. **环境已就绪且可重复**：PG 45441 启动/停止命令见 §1.1（数据目录仓库外、trust、superuser）；Chromium 安装命令见 §2.2（官方 CDN 限速时用 npmmirror host）；两者验证证据齐全。重跑全量：`npx vitest run`（退出码单独记录）。
2. **141 个环境阻断确认清零**：152 失败 → 11 失败，差值恰为 ECONNREFUSED 数；最终输出 ECONNREFUSED=0。
3. **11 个真实失败逐条清单与归属建议见 §4**：durable-collaboration 白名单 ×4 → ticket 15；lifecycle-positioning 失败回复 ×5 → 本票（18 联动）；evaluate_jd 持久化管线 ×1 → 本票；manifest 标记漂移 ×1 → 本票（17 联动）。区分口径：前 10 个是行为/契约断言失败（需判定"代码回归"还是"测试契约更新"），第 11 个已确定是测试标记漂移。
4. **发布门禁现状**：目标"0 failed + exit 0"未达成，当前 exit 1 完全由 11 个真实失败导致；全量耗时 ~153s（本机，含 DB fixture），资源峰值未测量（建议 ticket 16 记录）。
5. **稳定性风险**：4 轮中 2 次基础设施抖动（worker fork 崩溃、fix24 waitFor 超时，§3.5），门禁需含重跑甄别与证据记录；与 E2E-011 合并处理。
6. **跳过套件决策**：25 文件/333 tests 是 opt-in 门控（§5），启用需专用 Redis 56342 与各 FIXnn/SPEC40 DATABASE_URL；是否纳入发布门禁由 ticket 16 决定（本轮未准备这些环境）。
7. **工作区前提**：本基线跑在 HEAD 9fb5aa5 + 125 个未提交修改上；ticket 02 完成基线归组后数字可能变化，届时应重跑并更新 artifact。
8. **用户侧待办**：提供 `DEEPSEEK_API_KEY`（E2E-010）；其余 E2E-008/009/011 为测试基础设施修复项，非环境供给可解。

---

## 8. 交付物清单

| 文件 | 内容 |
|---|---|
| `.scratch/agent-runtime-repair/research/test-env-baseline.md` | 本文件 |
| `.scratch/agent-runtime-repair/research/vitest-baseline-run.txt` | 最终全量 Vitest 完整输出（run 4，exit 1） |
| `C:/Users/Admin/pg-test-45441/`（仓库外） | 专用 PG 数据目录 |
| `C:/Users/Admin/pg-test-45441.log`（仓库外） | 专用 PG 服务日志 |
| `C:/Users/Admin/AppData/Local/ms-playwright/`（仓库外） | chromium-1248 / chromium_headless_shell-1248 / ffmpeg-1013 / winldd-1007 |