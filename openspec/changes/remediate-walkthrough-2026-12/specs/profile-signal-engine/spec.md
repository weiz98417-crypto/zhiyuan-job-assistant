# Spec Delta: Profile Signal Engine

## ADDED Requirements

### Requirement: 明确的“不要保存”必须零写入

当用户在同一轮或会话中明确表示“不要保存”“不要写入画像”“仅本次会话使用”时，系统 SHALL NOT 新增画像信号、记忆候选或索引记录。该约束 SHALL 在本会话内持续生效，直到用户明确改口。

#### Scenario: 受控对话

- **WHEN** 用户说“先随便聊聊，不要保存任何内容”，随后讲述经历
- **THEN** `profile_signals`、`memory_admission_candidates`、`memory_items` SHALL 保持零新增
- **AND** 会话转录与运行日志 MAY 保留

#### Scenario: 后续轮次仍然受控

- **WHEN** 用户在后续轮次继续描述经历，但没有撤销“不要保存”
- **THEN** 系统 SHALL 继续零写入
- **AND** SHALL NOT 把“之后的叙述”视为默认同意

#### Scenario: 说“不保存”但要求记录

- **WHEN** 用户先说“不要保存”，随后明确要求“把这条记到画像”
- **THEN** 以用户最新明确请求为准，走写入确认流程

### Requirement: 会话切换不得触发画像分析

新建或切换会话 SHALL NOT 触发大模型画像分析，也不得追加画像历史记录。

#### Scenario: 连续新建对话

- **WHEN** 用户连续点击“新建对话”五次
- **THEN** 系统 SHALL NOT 调用画像分析
- **AND** `profiles.history_json` SHALL NOT 新增重复条目
- **AND** 未提供任何信息的账号 SHALL NOT 因此产生 profile 行
