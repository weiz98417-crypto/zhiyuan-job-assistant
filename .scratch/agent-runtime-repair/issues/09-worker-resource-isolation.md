# Worker 存活、后台任务与资源隔离

Type: grilling
Status: resolved
Blocked by: 02（已解除）

## Question

决定 worker 进程和资源调度的可靠性边界，关闭 P0-08/P1-05/P1-06/P1-14：

- `AgentWorker.runForever` / 后台任务 worker 如何捕获单次 `runOnce` rejection，避免一次 DB 抖动退出整个进程；PM2 重启只处理真正进程级故障。
- `RunEvidenceObserver` / `run_review` 是拆独立进程、独立 worker，还是仅独立连接池/并发；后台复盘不得调用主 agent 的模型配额。
- `RuntimeResourceScheduler` 的 write/browser/ocr 全局上限 1 是否改为 per-user 或按工具分组；`model: 2` 是接入网关还是删除。
- 后台任务重试计数如何从 fencingToken 改为真实 attempt；deadline 超时后是否等待 handler 结束。
- 验收：单任务异常不退出 worker；慢写工具不阻塞其他用户；后台复盘不影响主 run；重试次数可观察。

## Answer

2026-11-09 grilling 一轮，用户全部同意（Q1–Q5）。基于 [worker-isolation-current-state.md](../research/worker-isolation-current-state.md) 核实事实。

- **Q1 循环容错**：两个 `runForever`（主 worker + 后台作业）内部 catch-all：runOnce rejection → 日志 + 指数退避 1s→30s 封顶、成功后重置，循环继续；claim/checkpoint 前置路径纳入保护区。入口 `Promise.all` → `Promise.allSettled`，任一循环意外终止 → shutdown + exit 1，PM2 只兜底真正进程级故障。理由：lease-based worker 进程内自愈优先，避免单循环死亡→进程僵尸（另一循环 timer 未 unref，PM2 误判健康）。
- **Q2 复盘隔离**：不拆进程（避免第三个 PM2 应用）；RunEvidenceObserver 用独立连接池 max 2；run-review LLM judge 删除 `|| DEEPSEEK_API_KEY` 回退——开启 judge 必须配独立 `AGENT_RUN_REVIEW_LLM_API_KEY`，未配则跳过 LLM 裁判（确定性复盘照常）。后台复盘物理上不可能消耗主 agent 配额。
- **Q3 调度限额**：write 1→2、ocr 1→2 + per-user 上限 1（单用户慢写不阻塞他人）；browser 保持全局 1（真实 Chromium 资源，FIFO 公平）；tool 保持 4；删除 model 死配置（无人 acquire；模型并发由 worker concurrency=2 约束，gateway 自带重试/超时）。
- **Q4 重试计数**：background_jobs 加真实 `attempts` 列，failJob 决定重试时 +1，判定 `attempts < maxAttempts`；fencing_token 回归纯 lease 围栏，抢占重认领不再消耗重试额度。deadline 后 10s bounded drain（票 07）保持；外部副作用残余风险由 handler 幂等承担（接受风险，边界：handler 必须幂等）。
- **Q5 池容量**：ecosystem.config.cjs worker 进程 `POSTGRES_MAX_CONNECTIONS=8`（web 默认不动，env 可覆盖）。observer 独立池后主池压力 = LISTEN 1 + 2 run + background + retention。

验收：单任务异常不退出 worker；慢写工具不阻塞其他用户；后台复盘不影响主 run/配额；重试次数可观察（attempts 列）。
