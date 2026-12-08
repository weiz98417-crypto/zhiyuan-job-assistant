# Spec Delta: JD Smart Evaluate

## ADDED Requirements

### Requirement: 事实校验必须区分 JD 要求与本人主张

JD 评估的事实校验 SHALL 以 JD 原文为独立输入，并在比对前排除来自 JD 的语句；本人材料未记载的能力不得被判为“已具备”，也不得因“未记载”被禁止标注为待核实缺口。

#### Scenario: JD 要求硕士与 Python

- **WHEN** JD 正文要求“硕士学历优先”“精通 Python”，而本人简历为本科且未记载 Python
- **THEN** 报告 MAY 描述 JD 的这些要求
- **AND** 报告 MAY 将 Python 标注为“材料未记载，需核实”的能力缺口
- **AND** 校验 SHALL NOT 因此拒绝整份报告

#### Scenario: 真实能力缺口

- **WHEN** 本人简历未记载某项 JD 必备技能
- **THEN** 报告 SHALL 能以“未记载/需核实”的形式表达该缺口
- **AND** SHALL NOT 断言本人“不会”或“不具备”

### Requirement: JD 评估失败必须可诊断且对用户可见

评估失败时 SHALL 保留可诊断字段，并向用户给出具体缺口与下一步；不得以静默 `waiting_user` 结束。

#### Scenario: 模型返回无法解析

- **WHEN** 模型返回的内容无法解析为目标结构
- **THEN** 系统 SHALL 记录 `finishReason`、内容长度与前 200 字符（脱敏）
- **AND** 用户 SHALL 看到失败原因类别与可执行的重试/补充建议

### Requirement: JD 可独立入库

系统 SHALL 支持在不生成评估报告的情况下把 JD 正文保存到 JD 库，或提供等价的明确回退路径。

#### Scenario: 只存不评

- **WHEN** 用户明确要求“只保存这份 JD，不评估”
- **THEN** 系统 SHALL 保存 JD 正文与来源
- **AND** SHALL NOT 生成评估报告
- **AND** 保存后 SHALL 能在 JD 库中读回
