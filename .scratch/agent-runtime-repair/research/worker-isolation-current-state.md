# 票 09 研究：Worker 存活、后台任务与资源隔离现状

日期：2026-11-09。只读盘点 + 主代理抽查核实。路径相对仓库根。

## 1. AgentWorker 存活

- `runForever`（src/lib/agent/runtime/agent-worker.ts:64-85）：`Promise.race(active)` 无 catch-all，任一 runOnce rejection 穿透即整个循环退出。
- `runOnce` 内部 catch 覆盖执行/恢复路径（Stale 静默 :326-328，其他 recoveryError 重抛 :329），但 try 之前的 `claimNextRun`(:90)、cancel reconcile(:93)、`getLatestCheckpoint`(:104) 无保护 → DB 抖动直接穿透。
- 入口 src/worker/agent-worker.ts:129-146：`Promise.all([worker.runForever, backgroundWorker.runForever])`，catch 只设 exitCode=1。**僵尸风险**：一个循环死后另一个循环的轮询 timer 未 unref，进程不退出 → PM2 认为健康，死掉的循环永不恢复（后台作业或主 run 静默停摆）。
- PM2（ecosystem.config.cjs:48-71）：autorestart、max_restarts=5、restart_delay=5s、min_uptime=30s、kill_timeout=75s、wait_ready。只处理真正进程退出。

## 2. 后台任务 worker（AgentBackgroundJobWorker，同进程）

- src/lib/agent/runtime/agent-background-job-worker.ts：concurrency 默认 1（入口 :138）。
- **重试用 fencingToken 当 attempt**（:92 `job.fencingToken < maxAttempts`）；fencing_token 每次 claim +1（postgres-background-job-store.ts:76）→ lease 抢占重认领也消耗重试额度，语义混用，重试次数不可观察。
- deadline 默认 5min（:47）；abort 后 race 立即失败，catch 里等 handler 最多 10s grace（:80-85，票 07 模式）；超时后 handler 可能仍在跑，fencing 挡 DB 写但挡不住外部副作用。
- `runForever`(:111-129) 同样无 catch-all；retryDelay 固定 5s 无退避（:93）。

## 3. RunEvidenceObserver / run_review

- 同 worker 进程：setInterval 1s + observerRunning 互斥（src/worker/agent-worker.ts:61-73），批 50、批内串行（run-evidence-observer.ts:56-71）→ 并发 1；timer .catch 兜底，循环本身存活。
- DB：PostgresRunOutboxStore 用 withPostgresClient → **与主 runtime 共享同一 pool**。
- run_review → triggerAgentRunReview（run-evidence-handlers.ts:11,65-68；src/lib/agent/run-review.ts:762）。LLM judge 仅当 `AGENT_RUN_REVIEW_LLM_JUDGE==="1"`（:379）；key 取 `AGENT_RUN_REVIEW_LLM_API_KEY || DEEPSEEK_API_KEY`（:1144），裸 fetch api.deepseek.com、model=deepseek-flash（:1146-1147），**绕过 model-gateway/scheduler**；未配独立 key 时消耗主 agent 配额。超时 4s×2。重试 5 次进 dead_letter、指数退避封顶 60s（run-evidence-observer.ts:118-129）。

## 4. RuntimeResourceScheduler

- 限额（runtime-resource-scheduler.ts:30-36）：model=2、ocr=1、write=1、tool=4、browser=1；进程级全局单例（:86），key 仅资源名，**无 per-user 维度**。
- acquire 有容量即占否则 FIFO 排队、支持 abort（:52-69）；release 幂等、槽直接移交下一 waiter（:71-83）；run() finally 释放。
- 票 07 后：registry 持槽到 handler settle，abort 时 10s bounded grace（src/lib/agent/tools/registry.ts:196-206）。
- **model=2 是死配置**：toolResource 只映射 browser/ocr/write/tool（registry.ts:285-294），无人 acquire model；模型并发实际 = worker concurrency（默认 2）。
- write=1 全局：一个用户的慢写工具阻塞所有用户的写。

## 5. DB 连接池拓扑

- 每进程一个单例 pool（src/lib/postgres.ts:6,46-52），max=`POSTGRES_MAX_CONNECTIONS||5`。
- worker 进程内主 runtime、background、observer、retention 全共享 5 连接；wakeSource 的 LISTEN 客户端取自同 pool（postgres-run-wake-source.ts），长占 1 连接。
- web 进程独立同规格 pool。例外：profile-capture-lifecycle.ts:31 独立 scopePool max=2。
- 风险：worker 并发 2 run + background + observer + LISTEN 挤 5 连接，无隔离。

## 票 07 已覆盖 vs 仍缺口

| 已覆盖（票 07） | 仍缺口（票 09 候选） |
|---|---|
| runOnce bounded drain + epoch bump | runForever/入口无 catch-all+退避；单循环挂→进程僵尸不重启 |
| Stale 恢复错误静默 | claim/checkpoint 前置路径无保护 |
| 取消 taxonomy | background runForever 无容错；fencingToken 混用为 attempt |
| 槽持有到 handler settle + 10s grace | model 限额死配置；限额全局无 per-user；observer/review 不走 scheduler |
| 后台作业失败前 drain handler | review LLM 裸 fetch 共享 DEEPSEEK key；DB 单 pool 无隔离（LISTEN 占 1） |