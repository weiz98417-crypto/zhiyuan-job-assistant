# Worker 存活、后台任务与资源隔离

Type: grilling
Status: open
Blocked by: 02

## Question

决定 worker 进程和资源调度的可靠性边界，关闭 P0-08/P1-05/P1-06/P1-14：

- `AgentWorker.runForever` / 后台任务 worker 如何捕获单次 `runOnce` rejection，避免一次 DB 抖动退出整个进程；PM2 重启只处理真正进程级故障。
- `RunEvidenceObserver` / `run_review` 是拆独立进程、独立 worker，还是仅独立连接池/并发；后台复盘不得调用主 agent 的模型配额。
- `RuntimeResourceScheduler` 的 write/browser/ocr 全局上限 1 是否改为 per-user 或按工具分组；`model: 2` 是接入网关还是删除。
- 后台任务重试计数如何从 fencingToken 改为真实 attempt；deadline 超时后是否等待 handler 结束。
- 验收：单任务异常不退出 worker；慢写工具不阻塞其他用户；后台复盘不影响主 run；重试次数可观察。

## Answer

<!-- 决议 + 进程/池拓扑 + 调度参数 -->
