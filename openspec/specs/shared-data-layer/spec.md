## Purpose

规定前端与 CLI 共享同一数据层的读写约定，确保两侧看到一致的数据且写入互不覆盖；写入路径唯一且幂等，每笔变更都可独立读回核对。

## Requirements

### Requirement: 前端和 CLI 共享 SQLite

前端和 CLI SHALL 共享同一 SQLite 数据库，不再各自维护独立数据层。

#### Scenario: CLI 写入前端可见

- **WHEN** CLI 脚本写入 SQLite
- **THEN** 前端 API 立即能读到最新数据
