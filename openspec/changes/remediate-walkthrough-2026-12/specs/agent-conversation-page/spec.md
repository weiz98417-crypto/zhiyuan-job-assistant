# Spec Delta: Agent Conversation Page

## ADDED Requirements

### Requirement: 一条用户消息只渲染一个气泡

同一轮的用户消息 SHALL 在乐观层与服务端转录合并后只出现一次。

#### Scenario: 失败 run 后的刷新合并

- **WHEN** 一个 run 经过多次重试后失败，客户端合并服务端转录
- **THEN** 该轮 SHALL 只渲染一个用户气泡
- **AND** 助手消息 SHALL NOT 重复包含前几轮的正文

### Requirement: 终态必须有明确的界面状态

run 进入 `succeeded`/`failed`/`cancelled` 后 SHALL 停止显示“停止回复/暂停/取消”，并给出对应说明。

#### Scenario: 用户停止生成

- **WHEN** 用户点击“停止回复”
- **THEN** 该轮 SHALL 显示“已停止”并停止计时
- **AND** 控制按钮 SHALL 消失

### Requirement: 加载失败与空态必须区分

接口失败 SHALL 显示“加载失败，重试”，不得显示为“暂无数据”；错误文本不得直接展示给用户。

#### Scenario: 会话列表接口 500

- **WHEN** `GET /api/sessions` 返回 500
- **THEN** 页面 SHALL 显示加载失败与重试入口
- **AND** SHALL NOT 显示服务端原始错误文本
- **AND** SHALL NOT 显示“暂无对话”

#### Scenario: 打开无权会话

- **WHEN** 用户打开不属于自己的会话
- **THEN** 页面 SHALL 说明“不存在或无权限”
- **AND** 输入框 SHALL 恢复可用

### Requirement: 流式与断流状态可见

系统 SHALL 在连接中断时给出可见状态，并在恢复后按游标补齐内容。

#### Scenario: 网页进程重启

- **WHEN** 任务执行中网页服务重启 30 秒
- **THEN** 页面 SHALL 显示“连接中断，正在重连”
- **AND** 恢复后 SHALL 自动补齐最终回复，无需手动刷新
