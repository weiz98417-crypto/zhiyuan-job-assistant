## Purpose

规定 CLI 脚本写入 SQLite 的范围与幂等要求，确保脚本操作不覆盖用户数据且可重复执行；调用受白名单与治理约束，失败时保留可诊断字段与用户可读的下一步。

## Requirements

### Requirement: CLI 脚本写 SQLite

scan.mjs 等 CLI 脚本 SHALL 直接写 SQLite 而非 Markdown/TSV 文件。

#### Scenario: 扫描结果写入

- **WHEN** scan.mjs 扫描到新岗位
- **THEN** 结果 SHALL 写入 SQLite applications 表
