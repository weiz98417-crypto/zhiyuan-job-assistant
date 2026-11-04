# PostgreSQL 单库清理与失败项修复清单（2026-10-28）

## 范围与验收

移除 SQLite/Turso 运行时、兼容分支、依赖及旧运维脚本；保留既有磁盘数据，不在本次清理中删除用户数据库文件。数据库未配置时明确失败，不回退本地存储。旧测试迁移到独立 PostgreSQL，不能用跳过或恢复 SQLite 来消除失败。

本次基线：2532 项，2186 通过、20 失败、326 跳过。跳过项不得作为通过；最终补列环境与执行证据。

此清单集中记录本次单元/集成测试失败；整轮线上 E2E 的修复与补验仍以 [33 项任务主表](e2e-repair-task-plan-2026-10-20.md) 和 [覆盖责任表](e2e-repair-coverage-assignment-2026-10-20.md) 为准。本次通过不代表剩余 FIX-14–26、QA、DATA、REL 任务或 38084 页面已验收。

## 根因与处理

| 编号 | 数量/影响 | 根因 | 处理与回归 |
| --- | --- | --- | --- |
| PG-01 | Runtime 8 项 | 测试替身缺少 `isDurableAgentRuntimeAvailable` 导出，协作恢复未进入被测路径 | 补齐替身；42 项协作 Runtime 回归通过，保留权限/工具范围/父子结果消费断言 |
| PG-02 | Discovery 3 项 | 夹具强制使用已退役的本地驱动 | 改为独立 PostgreSQL，验证队列真实新增、active 复用及不擅自写入 JD 库 |
| PG-03 | Recall 7 项 | 源码字符串断言与当前授权公司范围/Worker 实现冲突 | 替换为 Worker + PG 行为读回，覆盖低召回兜底、来源状态、WAF 污染和合法浏览器会话 |
| PG-04 | 画像信号 2 项 | 已明确的置信度 0.92 在规范化时重复加成到 0.95 | 保留显式有限置信度；低质量拒绝与原始证据重算继续执行 |
| PG-05 | 投递创建 | 缺少报告号时把毫秒时间戳写入 INTEGER 导致溢出 | 事务内按 owner 分配序号；真实 Pipeline 默认创建/跨页读回通过 |
| PG-06 | 投递重复 | PG 唯一约束区分公司/岗位大小写，工作流匹配不区分 | 在用户行锁内查找相同规范化键，沿用已有拼写；多条旧冲突明确失败并要求人工复核 |
| PG-07 | 数值 ID | PG BIGINT 默认返回字符串，业务 number 身份比较失败 | 应用连接将安全范围内 BIGINT 解析为 number，超安全范围明确拒绝；原生 PG 读回/溢出回归 |
| PG-08 | CV 偏好新增失败 | 旧测试要求保留两套驱动及无 owner 可见性 | 改为真实 PG 偏好排序、limit、A/B 和无 owner 隔离断言 |
| PG-09 | 精选新增失败 | 测试只注入调度水位线，未提供读取机会池所需的数据库 | 补真实 PG 数据；验证水位线、补跑备注、旧机会排除及跨 owner 隔离 |
| PG-10 | PDF 新执行分支 | 本机缺少 Playwright bundled Chromium，可用系统 Chrome | 用明确测试环境变量选择真实 Chrome，保留 PDF 渲染、下载和文本解析；3 项通过 |

清理中发现的空旧归档 suite 已删除；删除仅针对已经退役的实现。`sqlite-postgres-migration.test.ts`、`offer-unknown-terms-migration.test.ts` 及旧迁移/归档专属测试退役；未知 Offer 条件及现行业务持久化测试保留，并迁移到真实 PostgreSQL。

下列保留原始失败名称便于追溯。尤其 Recall v3 R2 的“添加杭州 seed”原期望与 FIX-13 授权公司边界冲突，现验收为“城市条件不得加入未授权公司”；R3 验证的是队列快照总量与最终读回一致，不能恢复自动扩扫来满足旧断言。

## 失败项（全部纳入处理）

### durable-collaboration-runtime.test.ts

- [x] Runtime governed collaboration recovers an interrupted handoff through normal Worker execution (custom) and retains its specialist, authorization and tool scope
- [x] Runtime governed collaboration recovers an interrupted handoff through normal Worker execution (default) and retains its specialist, authorization and tool scope
- [x] Runtime governed collaboration recovers an interrupted handoff through normal Worker execution (default_readonly) and retains its specialist, authorization and tool scope
- [x] Runtime governed collaboration recovers an interrupted handoff through normal Worker execution (default_empty) and retains its specialist, authorization and tool scope
- [x] Runtime governed collaboration passes durable handoff sources and constraints to the receiving expert without widening its tools
- [x] Runtime governed collaboration continues after explicitly optional research fails and appends the limitation even when the model omits it
- [x] Runtime governed collaboration keeps a parent waiting on required invalid research and never adopts partial child text
- [x] Runtime governed collaboration preserves one identity from start through child result and parent consumption, then uses structured findings in the next model call

### job-discovery-agent-evals.test.ts

- [x] job discovery agent evals - baseline B2 confirmation creates real scan_queue and returns read-back scanId
- [x] job discovery agent evals - boundary E3 existing active scan is recovered, not duplicated
- [x] job discovery agent evals - boundary E4 discovered jobs do not automatically enter JD Library

### job-discovery-recall-v2-evals.test.ts

- [x] job discovery recall v2 evals - regression R1 low-recall scans fall back before true zero
- [x] job discovery recall v2 evals - regression R2 zero-result scans expose a strategy card in Agent Chat

### job-discovery-recall-v3-evals.test.ts

- [x] job discovery recall v3 evals - baseline B1 persists source-level scan observability across schema and worker paths
- [x] job discovery recall v3 evals - boundary E3 strips WAF and captcha pollution instead of saving it as JD detail
- [x] job discovery recall v3 evals - regression R2 adds Hangzhou company seeds for local AI product-manager recall
- [x] job discovery recall v3 evals - regression R3 updates the visible scan total after location-specific seeds are added

### job-discovery-recall-v4-evals.test.ts

- [x] job discovery recall v4 evals - baseline B1 supports legal user-provided browser sessions without bypassing platform checks

### profile-signal-verified-write.test.ts

- [x] profile signal verified writes writes only signals recomputed from the original admitted autobiographical content
- [x] profile signal verified writes stores only the admitted candidate when a client claims confirmation

## 清理批次与验证

- [x] PostgreSQL 默认配置与无回退门禁。
- [x] 数据仓库、扫描、统计、记忆治理及 JD 偏好中的旧实现。
- [x] SQLite/Turso 依赖、迁移/同步/管理脚本及环境配置。
- [x] 测试 fixture、旧源码字符串断言及相关文档。
- [x] Worker 协作恢复、研究消费和画像证据写入。
- [x] 最终全量结果核对和审查记录归档。

## 最终验证

2026-10-28，本地专用 PostgreSQL 17 + pgvector，端口 45441。每条持久化夹具创建独立随机命名数据库并清理；测试未连接生产库。FIX-06–13 的 PG 环境变量指向该专用实例，FIX-09 使用真实系统 Chrome。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 最终全量 Vitest | **2536 项：2297 通过、0 失败、239 跳过**；JSON `success=true` | `.private/postgres-only-full-suite-final.json` / `.log` |
| 类型检查 | `npx tsc --noEmit --pretty false` 通过 | `.private/postgres-only-typecheck-final.log` |
| Web + Worker 生产构建 | `npm run build:production` 通过 | `.private/postgres-only-build.log` |
| 严格 PostgreSQL 门禁 | 配置、连接、pgvector、旧路径扫描全部通过；旧路径命中 0 | `.private/postgres-only-cutover-final.log` |
| 原失败专项 | 协作 Runtime/画像 75 项、Recall/Pipeline/Offer/Discovery 43 项均通过 | `.private/pg-failure-regressions.log`、`.private/pg-regressions-second.json` |
| 账号与隔离迁移 | 65 项通过 | `.private/postgres-accounts-final.json` |
| 新增修复专项 | CV/精选 9 项、真实 PDF 3 项、管理员初始化/存储门禁 24 项通过 | `.private/postgres-only-followup.log`、`.private/postgres-only-pdf-followup.log`、`.private/postgres-only-admin-gate.log` |
| 补丁空白检查 | `git diff --check` 通过 | 本地执行记录 |

第一次全量为 2286 通过、3 失败、239 跳过；对应 PG-08/09/10 已处理后复跑最终全量。基线与最终项数不同，来自退役迁移/归档专属测试以及新增 PG 行为回归；未通过新增 skip 消除失败。相对基线多执行了 87 项之前未配置的 PG 分支。

门禁初检曾发现专用实例的 `postgres` 管理数据库尚未启用 pgvector；业务测试的独立数据库已从完整 schema 启用。确认本机存在扩展后，仅在该本地管理数据库启用扩展并复验通过，未变更线上数据。Chromium 下载停滞后终止安装，本轮 PDF 使用已安装的 Chrome 完成真实渲染和文本解析。

构建保留原有 middleware 迁移提示；全量含 jsdom Canvas 环境提示，未产生失败。本轮未验证真实模型评分、生产设备或 38084 页面，未推送、未部署。

## 尚未执行的 239 项（不得算通过）

| 测试文件 | 项数 | 补验条件 |
| --- | ---: | --- |
| `agent-llm-scored-judge.eval.test.ts` | 1 | 真实模型显式启用及凭据 |
| `interview-rubric-calibration.eval.test.ts` | 1 | 真实模型校准环境 |
| `fix02-capture-boundary.postgres.test.ts` | 37 | 专用 55441 PG 环境 |
| `fix03-private-context.postgres.test.ts` | 7 | 专用 55441 PG 环境 |
| `fix05-tool-binding.postgres.test.ts` | 5 | 专用 55441 PG 环境 |
| `resume-import-boundary.postgres.test.ts` | 25 | FIX-01 指定隔离库 |
| `durable-collaboration-postgres.integration.test.ts` | 9 | 协作指定隔离库 |
| `interview-postgres-checkpoint.integration.test.ts` | 5 | 面试指定隔离库 |
| `legacy-run-migration-batch.postgres.test.ts` | 29 | Spec40 Runtime 指定隔离库 |
| `profile-signal-capture.postgres.test.ts` | 4 | Spec40 Runtime 指定隔离库 |
| `spec40-runtime-postgres.integration.test.ts` | 7 | Spec40 Runtime 指定隔离库 |
| `memory-release-preflight.postgres.test.ts` | 22 | Spec40 Memory 指定隔离库 |
| `memory-restore-erasure-witnesses.postgres.test.ts` | 9 | Spec40 Memory 指定隔离库 |
| `spec40-memory-admission-postgres.integration.test.ts` | 23 | Spec40 Memory 指定隔离库 |
| `spec40-memory-ledger.postgres.test.ts` | 39 | Spec40 Memory 指定隔离库 |
| `spec40-memory-retrieval.postgres.test.ts` | 15 | Memory Retrieval 指定隔离库 |
| `positioning-source-confirmation.postgres.test.ts` | 1 | 职业定位指定隔离库 |

以上保留原有隔离目标保护，不能改端口校验或拿当前实例/生产库冒充所需环境。每项沿任务主表继续补验；此前线上 E2E 失败不因本轮单元/集成回归通过而自动关闭。

## 审查记录

### Standards

完成本地人工复核：移除的运行路径无兼容白名单；写入仍保留 owner 条件、Agent 授权、事务及读回；类型定义与数据库适配器分离；管理员首次初始化拒绝已有特权账号且不认领历史无 owner 数据。额外补测 side-effect import、`node:sqlite`、动态/require 导入及 BIGINT 安全范围。

### Spec

完成本地人工复核：旧驱动/脚本/直接依赖移除、失败逐条闭环、磁盘文件保留、行为测试使用真实 PostgreSQL。维护中的架构/运维/环境说明已更新，ADR-0047 明确取代旧本地兼容约定；历史 PRD、演进和 OpenSpec 留存事实并指向当前约定。未把测试替身故障写成生产 Runtime 缺陷，也未为旧断言恢复未授权扩扫。

按 `code-review` 流程发起的两路独立代理审查均因服务端额度不足（403）未运行完成；此处记录的是本地自审，不能当作独立审查通过。发布前仍需完成独立复核及本批要求的真实页面回归。

