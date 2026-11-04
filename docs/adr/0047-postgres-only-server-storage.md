# PostgreSQL 是唯一服务端存储

日期：2026-10-28。状态：已接受。

用户明确要求移除旧 SQLite。此前生产已使用 PostgreSQL，但开发测试、归档读取、旧运维脚本及文档仍保留第二条存储路径，使失败回归和运行行为不一致。

服务端业务、Agent/扫描 Worker 及持久化集成测试统一使用 PostgreSQL + pgvector。`DATABASE_URL` 必填；`DB_DRIVER` 未提供时默认 PostgreSQL，显式其他驱动报错。删除旧 SQLite/Turso 适配器、schema、迁移/同步脚本及直接依赖，启动检查禁止重新引入旧运行路径。

旧磁盘文件保留，本次不自动删除、导入或认领历史用户数据。浏览器 IndexedDB 的 owner 隔离和旧缓存隔离规则继续有效。原 SQLite 行为测试迁移到专用 PostgreSQL 独立数据库；只有已删除实现专属的迁移/归档测试退役，不能删除有效业务断言消除失败。

本决定取代 ADR-0003 中的 SQLite 本地兼容约定，以及旧架构、PRD、演进和 OpenSpec 文档中的 fallback/archive 运行约定。历史报告保留原始事实；当前操作遵循 `docs/POSTGRES_MIGRATION.md`。
