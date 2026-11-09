# 数据库连接池与事件读取性能

Type: grilling
Status: resolved
Blocked by: 10（已解除）

## Question

决定事件与运行状态的数据库访问边界，关闭 P1-11/P1-12：

- `POSTGRES_MAX_CONNECTIONS=5` 是否按进程拆分（web / worker / observer）；是否增加 `statement_timeout` / `query_timeout` 和慢查询日志。
- `listAllRunEvents` 每次启动/恢复全量分页是否改为按 cursor/checkpoint 增量读取；事件保留策略与归档。
- `UserRunEventReader` 的 80k rawText 是否每次重发全文；是否改为 delta 或前端按 item 累积。
- `waiting_user`/SSE 轮询与普通 API 是否共享连接池；是否需要为事件通道保留连接或使用 LISTEN。
- 验收：长 run/多恢复时事件读取不再线性增长；池满时请求有明确超时与降级；SSE 不吃掉普通 API 的连接。

## Answer

2026-11-09 grilling 一轮，用户全部同意（Q1–Q5）。基于 [db-pool-event-perf-current-state.md](../research/db-pool-event-perf-current-state.md) 核实事实。

- **Q1 web 池**：`POSTGRES_MAX_CONNECTIONS=10`（web PM2 env；LISTEN fanout 常驻 1）；不拆第二个池——单进程拆池只放大排队概率。
- **Q2 超时/观测**：池级 `statement_timeout=15s`（`options: -c statement_timeout`，服务端硬超时）+ `query_timeout=20s`（客户端兜底）+ 慢操作日志（withPostgresClient/withPoolClient 计时，>2s console.warn）；三值 env 可调（POSTGRES_STATEMENT_TIMEOUT_MS / POSTGRES_QUERY_TIMEOUT_MS / POSTGRES_SLOW_QUERY_MS）。
- **Q3 事件读取**：新增 metadata-only `listEventSummaries`（JSONB 提取 requestId/completionId/evaluationAttempt/textHash，不含正文）；delivery identity（requestId/inputCursor/gateResponseSequence/scanSequence）入 before_model + intent_resolved checkpoint；恢复时仅当无新 gate_resolved/gate_expired 才复用 identity（防多 gate 阶段错配 completion id）；finalize 幂等检查从 inputCursor 起读（本 completion 事件必在其后）；扫描硬上限 5000 并记诊断。
- **Q4 文本事件**：存储保持 replace 全文（证据/回放正确性）；SSE 读取侧以上次全文为前缀时发 delta 后缀、否则 replace 兜底；**每个新 reader 的首个文本帧强制 replace 全文**（新 assembler 可重建）；断线重连语义由此保持。传输 O(L²/80)→O(L)。
- **Q5 保留**：维持 payload 30d/evidence 180d + outbox 双写（证据链需要）；归档 out of scope；waiting/paused 依赖 maintenance 过期转终态。

## 验证（2026-11-09）

- 新增 7 回归全绿：delta 投影 4（首帧 replace、增量 delta、游标基线、itemId）+ 真实 PG 3（statement_timeout 57014、慢操作 warn、摘要提取/类型过滤）。
- 受影响：engine/recovery/production-chain/SSE/ticket10/11 共 123 测试绿；fix24+governed 真实 PG 24 测试绿（fix05/fix12 按既有 env 跳过）。
- 门禁：tsc 0 错、eslint 0 error、build:worker + Next build 通过。
