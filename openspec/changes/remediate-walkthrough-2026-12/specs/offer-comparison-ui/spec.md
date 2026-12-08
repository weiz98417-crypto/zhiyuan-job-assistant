# Spec Delta: Offer Comparison UI

## ADDED Requirements

### Requirement: 对比成员必须持久且幂等

用户把 Offer 加入对比时 SHALL 持久保存对比成员；重复加入同一 Offer SHALL 幂等。

#### Scenario: 加入两个 Offer

- **WHEN** 用户把两份 Offer 加入对比
- **THEN** 对比成员 SHALL 持久保存两条记录
- **AND** 刷新页面后两个选择 SHALL 仍为选中
- **AND** 再次加入同一 Offer SHALL NOT 产生重复记录

#### Scenario: 取消选择

- **WHEN** 用户取消其中一个 Offer 的对比选择
- **THEN** 对应成员记录 SHALL 被移除

### Requirement: 对比页必须给出可比维度与算式

选中两份及以上 Offer 时，页面 SHALL 展示对比表，至少包含确定现金、浮动项、公积金、工作制、地点与风险提示，并标注未知项。

#### Scenario: 两份 Offer 对比

- **WHEN** 用户选中两份已评估的 Offer
- **THEN** 页面 SHALL 渲染对比表
- **AND** 对比表 SHALL 包含六维：确定现金（月薪 × 薪数）、浮动项、公积金（比例与月度双方合计）、工作制、地点、风险与待核实项
- **AND** 每项金额 SHALL 可由页面数据独立复算
- **AND** 缺失字段 SHALL 显示为“未知”而非 0
