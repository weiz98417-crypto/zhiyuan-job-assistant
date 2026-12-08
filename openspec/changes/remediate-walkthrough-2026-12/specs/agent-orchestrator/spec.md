# Spec Delta: Agent Orchestrator

## ADDED Requirements

### Requirement: Run 失败不得终止 Worker 领取循环

Worker SHALL 将任意单个 run 的异常隔离在该 run 内；领取循环在单个 run 失败、超时或被围栏拒绝后必须继续领取后续 run。

#### Scenario: 过期令牌写入被拒绝后继续工作

- **WHEN** 一个 run 的旧 attempt 在 fencing token 已被替换后尝试写入并得到 `Stale Agent Run owner`
- **THEN** worker SHALL 记录该失败并结束该 attempt
- **AND** SHALL NOT 再次使用过期令牌写入事件或检查点
- **AND** SHALL 继续领取队列中的其他 run

#### Scenario: 暂停后立即恢复

- **WHEN** 用户在 run 执行中暂停，并在 5 秒内恢复
- **THEN** 暂停 SHALL 中止在途执行
- **AND** 恢复后 SHALL 只有一个 attempt 持有当前 fencing token
- **AND** 同一会话随后发送的新消息 SHALL 在 60 秒内被领取并完成

### Requirement: Worker 致命错误必须退出进程

当领取循环或初始化出现不可恢复错误时，Worker SHALL 以非零码退出，使进程管理器重启它。

#### Scenario: 入口致命错误

- **WHEN** 领取循环因不可恢复错误终止
- **THEN** 进程 SHALL 在清理后以非零码退出
- **AND** SHALL NOT 以“进程存活但不再领取”的状态继续运行
