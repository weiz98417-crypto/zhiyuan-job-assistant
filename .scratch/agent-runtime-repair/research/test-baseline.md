# 测试基线恢复（票 16）

- 日期：2026-11-09 · 分支 `fix/agent-runtime-reliability`
- 关联：[16-test-baseline-recovery](../issues/16-test-baseline-recovery.md)、[01 环境基线](test-env-baseline.md)、[失败根因研究](test-baseline-failures.md)
- 完整输出：[vitest-baseline-ticket16.txt](vitest-baseline-ticket16.txt)

## 复现命令

```bash
# 专用 PG（仓库外，不碰 5432）
"C:/Program Files/PostgreSQL/17/bin/pg_ctl.exe" -D "C:/Users/Admin/pg-test-45441" -l "C:/Users/Admin/pg-test-45441.log" -o "-p 45441 -h 127.0.0.1" -w start
# 全量
npx vitest run            # 退出码单独记录，勿用管道掩盖
```

## 全量数字（2026-11-09）

```
Test Files  1 failed | 411 passed | 25 skipped (437)
     Tests  2 failed | 2881 passed | 333 skipped (3216)
退出码 1 · Duration 145.76s
```

- 141 个 ECONNREFUSED 45441 环境阻断：票 01 已清零。
- 333 跳过 = opt-in 门控套件（FIXnn/SPEC40 专用 DATABASE_URL、Redis 56342、DEEPSEEK_API_KEY live eval），非失败。

## 11 个原始真实失败归属与处置

| 组 | 数 | 分类 | 处置 | 状态 |
|---|---|---|---|---|
| durable-collaboration handoff（custom/default） | 2 | 测试契约 + 源码 | 票 15 最小权限交集 + jd_evaluation 任务类型修正 | ✅ 通过 |
| durable-collaboration handoff（default_readonly/default_empty） | 2 | 引擎重放语义 | 受限 scope 交接恢复返回 null + 空中断重放 → **票 19** | ⏳ 剩余 |
| lifecycle-positioning-delivery | 5 | 测试契约更新 | 适配票 07 失败受众边界（无新 assistant + 末条 text 空 + response_failed 含诊断） | ✅ 通过 |
| server-agent-model-read-tools（evaluate_jd） | 1 | 源码回归 | evaluate-jd.ts 只读化（改调 evaluateJobDescription，URL/图片只读提取） | ✅ 通过 |
| production-incident-eval-manifest | 1 | 测试契约更新 | 2 个漂移 testIds 指向改名后用例 + wording 同步 | ✅ 通过 |

## 额外修复：fix24 回归（票 15 交集暴露）

- fix24-application-followup「reads exact sources」×2 在票 15 后回归（contract_unmet: application context bound）。
- 根因：OFFER_TOOL_NAMES 缺 `get_application_context`（合同必需工具）；票 15 最小权限交集正确过滤了它 → forced binding 失败。此前 server-runner 用合同宽清单绕过 agent 声明，掩盖了缺口。
- 修复：offer agent 声明 `get_application_context`（OFFER_TOOL_NAMES）。fix24 全 13 通过。

## 发布门禁

- 命令：`npx vitest run`（目标 0 failed + 退出码 0）。
- 当前：exit 1，仅余 2 个 handoff 失败（票 19）。**全绿待票 19 完成**。
- 门禁建议：失败重跑甄别（fix24 历史 waitFor 抖动已随 offer agent 修复消除）；退出码/JSON/终端摘要三者一致（E2E-011）。
- 耗时 ~146s（含 45441 fixture）；资源峰值未测。

## 结论

票 16 清除其负责的 7 个失败 + fix24 回归（2），全量真实失败 11 → 2。剩余 2 个 handoff 受限-scope 重放归票 19。tsc/eslint/build:worker 干净。