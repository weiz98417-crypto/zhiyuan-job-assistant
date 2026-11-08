# 测试环境基线：45441 PostgreSQL、Playwright 与 E2E 环境项

Type: task
Status: resolved
Blocked by:

## Question

把后续阶段依赖的测试/复现环境补齐，并留下可重复的命令与基线结果：

- 启动专用 PostgreSQL `127.0.0.1:45441`，确认 `src/__tests__/helpers/postgres-fixture.ts` 能创建/删除临时数据库，且不使用主库 5432。
- 安装/验证 Playwright Chromium 可启动（对应 E2E-007）。
- 记录全量 Vitest 的当前基线（通过/失败/跳过、退出码），区分环境阻断和真实失败。
- 处理/记录 E2E-008 fixture 用户名污染、E2E-009 外部字体阻断、E2E-010 缺 DeepSeek key、E2E-011 报告生成竞态；不能修的就形成明确的环境要求。
- 输出：`.scratch/agent-runtime-repair/research/test-env-baseline.md`，包含命令、输出摘要、未解决项。

## Answer

交付：[research/test-env-baseline.md](../research/test-env-baseline.md) + [vitest-baseline-run.txt](../research/vitest-baseline-run.txt)（最终 run，exit 1）。

- **PG**：本机 initdb+pg_ctl 起 PostgreSQL 17.10 @127.0.0.1:45441，数据目录仓库外 C:/Users/Admin/pg-test-45441，fix01_fixture superuser+createdb/trust，CREATE/DROP 验证通过；未碰 5432，未用 Docker。
- **Playwright**：1.64.1 + Chromium 156.0.8078.4，headless 启动验证通过，**E2E-007 解除**（官方 CDN 限速改 npmmirror）。连带 fix18-report-access 套件 13/13 通过。
- **基线**：4 失败文件 / 11 失败测试 / 2831 通过 / 333 跳过（429 文件 / 3175 测试），exit 1，153s。ECONNREFUSED 清零（152→11 恰减 141）。11 个真实失败与登记完全吻合（handoff 白名单 4 + lifecycle-positioning 5 + evaluate_jd 1 + manifest 标记 1），无新增。4 轮中 2 次非确定性抖动（worker 崩溃 / fix24 waitFor 超时）记录在案。
- **未解决**：E2E-008（fixture 用户名污染）/009（外部字体 ORB）/011（报告竞态）未修；E2E-010 需用户提供 DEEPSEEK_API_KEY（本机无 .env.local）。25 文件/333 tests 为 opt-in 门控（各 FIXnn/SPEC40 DATABASE_URL + Redis 56342），是否纳入门禁由票 16 决定。
- **对票 16 输入**：环境可重复命令、11 失败逐条归属、稳定性风险（重跑甄别）、跳过套件决策、工作区前提（基线跑在 125 未提交改动上，票 02 提交后需重跑）。
