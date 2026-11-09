# 票 12 研究：DB 连接池与事件读取性能现状

日期：2026-11-09。研究代理盘点 + 主代理抽查核实（publishText 节流、listAllRunEvents、listEvents LIMIT 500、deliveryEvents 用途均确认）。

## 1. Web 进程池

- 池 max 默认 5（postgres.ts:6,28-32）；web PM2 env 未设 POSTGRES_MAX_CONNECTIONS（ecosystem.config.cjs:37-46）→ 实际 5；worker 已设 8（票 09）。
- **LISTEN fanout 长占 1 连接**（run-event-broadcast.ts，票 10）→ 共享池剩 4。
- SSE 读取每次查询独立借还（withPostgresClient；listEvents LIMIT 500，store:336-345）；空闲流每 2s backstop 一次 ≈0.5 qps/流。
- 池满：慢查询占满 4 槽 → 10s connectionTimeout → JSON 路由 500 / SSE controller.error → 客户端 1.5s 轮询（每次新 reader 从游标重放）→ 正反馈风险。scopePool max2（profile-capture-lifecycle.ts:31）按需持有 advisory 锁，非常驻。

## 2. 超时与观测

- **全仓无 statement_timeout / query_timeout / 慢查询日志 / 查询耗时埋点**（仅两处局部 SET LOCAL、lock_timeout 用于 capture scope）。

## 3. listAllRunEvents

- 实现：durable-orchestrator-engine.ts:1443-1453，从 cursor 0 全量分页（每页 500，含完整 payload）。
- 调用点：execute 开头 :336（取最新 run.input_accepted + 其后 gate_resolved/gate_expired 以计算 deliveryIdentity/completionId）；finalizeStoredCompletion :1370（3 个事件幂等检查）。
- 每次启动/恢复/完成全量扫描 → 长 run 线性成本。
- 其他全量读：:385/:397（各 500）、items/route.ts:26-34、governed-handoff.ts:57,71,118、goal-handoff-admission.ts:52。

## 4. 80k 全文重发

- 写入：publishText 在内容增长 ≥80 字或距上次 ≥150ms 时写一条 **replace 全文**事件（engine:750-758）；流式仅 general_chat/positioning，其余任务结尾一次性写。
- 存储：每条事件 payload_json 存全文（store:1036-1050），outbox 再复制一份（:1053-1056）。
- 读取：reader 以 textMode "replace" 重发累积全文并 80k 截断（run-event-projection.ts:41-55）。
- 客户端：accumulateDurableTextEvent→assembler，replace 整体替换 / 非 replace 追加（durable-text-observer.ts:12-19，item-projection.ts:365-369）。
- 放大：L 字文本 N≈L/80 条事件，发送/存储 ≈N·L/2；1 万字≈125 条≈0.6MB（含 outbox 1.2MB，~60 倍）；80k 上限重放约 40MB。

## 5. 保留与索引

- 保留：payload 30d/evidence 180d（runtime-retention.ts:17-18）；终态且 <180d 才删事件（:36-42）；outbox delivered/dead_letter 180d（:43-47）；waiting/paused run 不清理（依赖 maintenance 过期转终态）。
- 索引：UNIQUE(run_id,sequence) + idx_agent_run_events_cursor 支撑增量读；清理按 run+created_at，无 (run_id,created_at) 索引。

## 票 12 决策点

1. web 池容量与 LISTEN 隔离（5→10？独立池？）。
2. statement_timeout/query_timeout/慢查询日志参数与落点。
3. listAllRunEvents：delivery identity 入 checkpoint + 从 inputCursor 增量读 + 硬上限。
4. 文本事件：SSE 改 delta、存储保持 replace 全文（回放正确性）。
5. 保留策略与双写：维持 180d 不动（证据要求），归档超出范围。