# 取消语义与工具副作用一致性

Type: grilling
Status: open
Blocked by: 02, 05

## Question

决定 Agent Run / 模型流 / 工具执行在超时、用户取消、worker 重启时的取消契约，关闭 P0-06：

- `Promise.race([execution, aborted])` 之后是否必须等待/取消 `execution`；旧执行继续运行期间如何阻止它写 event/checkpoint/工具副作用。
- 工具层超时后调度槽是否应立即释放；已派发但结果未知的写工具如何标记 effectState，避免重试造成重复写。
- fencing token 在新旧执行交错时如何拒绝旧写入；reconciliation 在取消/超时路径上的触发时机。
- 是否区分“用户取消”（安全停止、保留已产生结果）与“deadline 中止”（进入恢复）与“进程退出”（下一个 worker 接管）。
- 验收：取消后不再出现旧执行的新事件/重复工具调用；写工具未知状态可对账；调度槽不再提前释放。

## Answer

<!-- 决议 + 取消状态机 + 工具对账边界 -->
