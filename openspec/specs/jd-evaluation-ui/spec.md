## Purpose

规定 JD 输入、管理概览与报告入口的界面职责，确保评估入口清晰、历史可查、不出现空壳页面；页面状态以服务端数据为准，空态与失败态分开表达。

## Requirements

### Requirement: JD 输入

JD 输入功能 SHALL 从 `/evaluate` 页面迁移到 Agent Chat（`/agent`）。用户通过 Agent 对话输入 JD 文本/URL/截图触发评估。`/evaluate` 页面不再包含输入区和评估功能。

#### Scenario: 评估入口变更

- **WHEN** 用户需要评估 JD
- **THEN** 主要入口为 `/agent` 页面的 Agent Chat
- **AND** `/evaluate` 页面不再提供 JD 输入区

### Requirement: JD 管理概览

`/evaluate` 首页 SHALL 作为 JD 管理的总览页面，展示库统计并提供到 JD 库和报告库的快捷入口。

#### Scenario: 概览页展示

- **WHEN** 用户访问 `/evaluate`
- **THEN** 页面 SHALL 展示 JD 库统计（总数、按来源分类）和报告库统计（总数、平均分）
- **AND** 提供「查看 JD 库」和「查看报告库」的快捷按钮
- **AND** 提供「去 Agent 评估」的快捷入口

#### Scenario: 空状态引导

- **WHEN** 用户尚未评估过任何 JD（无数据）
- **THEN** 页面 SHALL 显示引导：「还没有评估记录。前往 Agent Chat 开始第一次评估 →」
