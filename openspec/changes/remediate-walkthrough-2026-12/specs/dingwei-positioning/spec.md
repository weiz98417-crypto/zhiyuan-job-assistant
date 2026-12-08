# Spec Delta: Dingwei Positioning（自我定位引导）

## ADDED Requirements

### Requirement: 引导问答与画像写入必须是不同操作

自我定位的多轮引导 SHALL 通过只读的引导操作进行；只有用户确认保存时才调用写入操作并要求读回证据。

#### Scenario: 引导过程中的提问

- **WHEN** 用户陈述经历，引导流程需要继续追问（返回 `{done:false, stage:N, prompt}`
- **THEN** run SHALL 进入 `waiting_user` 并向用户展示该问题
- **AND** SHALL NOT 被判定为“高危写入未读回”而失败

#### Scenario: 用户确认保存底线

- **WHEN** 用户说“只考虑杭州、底线 14K、不接受 996 和外包，保存到画像”
- **THEN** 系统 SHALL 生成写入确认
- **AND** 确认后 SHALL 写入画像并读回
- **AND** 读回结果 SHALL 与用户陈述逐字段一致

### Requirement: 引导状态必须可退出

任何引导态 SHALL 支持用户显式退出，并清除持久化的引导状态。

#### Scenario: 用户取消引导

- **WHEN** 用户说“取消”“不做了”或点击退出
- **THEN** 系统 SHALL 清除 `agentState` 中的引导状态
- **AND** 后续普通消息 SHALL NOT 被引导拦截
- **AND** SHALL 告知用户已退出及可继续的事项

#### Scenario: 上游失败遗留的引导态

- **WHEN** 引导态来自一次失败的任务（例如文档无法读取）
- **THEN** 用户 SHALL 能通过显式命令退出
- **AND** 退出后该状态 SHALL NOT 自动重建
