# Documentation Index

Start here when you need to understand, run, or change Zhiyuan.

## Core Docs

| Document | Use it for |
| --- | --- |
| [../README.md](../README.md) | Product overview, quick start, and high-level capabilities. |
| [../README.cn.md](../README.cn.md) | Chinese product overview, current release, complete Web/Worker setup, and operations. |
| [../src/app/changelog/release-notes.ts](../src/app/changelog/release-notes.ts) | User-facing release history, including production release 0.13.2. |
| [PRD.md](PRD.md) | Detailed product requirements, module map, Agent governance, eval gates, and loop engineering goals. |
| [course-system/README.md](course-system/README.md) | Full course system built from the project: requirements, POC, multi-agent architecture, evals, page collaboration, auth, privacy, and safety. |
| [SETUP.md](SETUP.md) | Local setup, LAN testing, auth, OCR, PostgreSQL, and embeddings. |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Runtime architecture, Agent loop, data layer, image intake, and memory. |
| [agent-harness-eval-ui-blueprint.md](agent-harness-eval-ui-blueprint.md) | Confirmed blueprint for safe Agent projections, composable task journeys, layered evals, and the `/agent` UI vertical slice. |
| [research/open-source-agent-harnesses.md](research/open-source-agent-harnesses.md) | Primary-source comparison of Codex, DeepSeek Harness, and thinking-orbs, including reuse and license boundaries. |
| [feature-system/28-Durable-Agent-Run与自恢复运行时.md](feature-system/28-Durable-Agent-Run与自恢复运行时.md) | Durable Run state machine, governed attempts, bounded recovery, observer separation, and rollout semantics. |
| [SCRIPTS.md](SCRIPTS.md) | npm scripts and operational commands. |
| [feature-system/evals/README.md](feature-system/evals/README.md) | Per-feature baseline, boundary, and regression eval specs for feature-system docs. |

## Architecture Decision Records

The `0.10.7` decisions remain `ADR-0023` through `ADR-0025`. The decisions introduced by the `dev` line are renumbered for the `0.10.8` integration so milestone references stay unambiguous:

| ADR | Scope |
| --- | --- |
| [0023](adr/0023-agent-runs-remain-bound-to-their-conversation.md) | Agent Run remains bound to its conversation (`0.10.7`). |
| [0024](adr/0024-jd-resume-matching-scope-follows-the-jd.md) | JD-scoped resume matching (`0.10.7`). |
| [0025](adr/0025-resume-diagnosis-does-not-require-a-jd.md) | Resume diagnosis without a JD (`0.10.7`). |
| [0026](adr/0026-worker-is-the-sole-execution-owner.md) | M1: durable worker is the sole execution owner. |
| [0027](adr/0027-governed-multi-agent-handoff-and-delegation.md) | M4: governed handoff and read-only delegation. |
| [0028](adr/0028-layered-memory-mastra-session-and-postgres-fact-ledger.md) | M5: Mastra session layer and Postgres fact ledger. |

## Operations

| Document | Use it for |
| --- | --- |
| [POSTGRES_MIGRATION.md](POSTGRES_MIGRATION.md) | PostgreSQL-only setup, checks, backup and rollback. |
| [MEMORY_EVALS.md](MEMORY_EVALS.md) | Long-term memory evals and embedding smoke checks. |
| [agent-interaction-review.md](agent-interaction-review.md) | Root-cause notes for Agent output/routing regressions. |
| [../deploy/agent-runtime/README.md](../deploy/agent-runtime/README.md) | Alibaba Cloud PM2 Worker release, shared artifact directory, preflight, rollback, and alerts. |

## Evolution Notes

The daily journal homepage research and implementation plan for the `0.13.1` / `0.13.2` releases are documented in [research/today-journal-homepage-research-2026-10-07.md](research/today-journal-homepage-research-2026-10-07.md) and [review/today-journal-homepage-upgrade-plan-2026-10-07.md](review/today-journal-homepage-upgrade-plan-2026-10-07.md).

The `docs/evolution/` files describe product modules and earlier design decisions. The most relevant current entries are:

| Document | Topic |
| --- | --- |
| [evolution/11-Agent聊天页-完整功能拆解.md](evolution/11-Agent聊天页-完整功能拆解.md) | Agent chat UI and interaction model. |
| [evolution/17-Agent工具生态.md](evolution/17-Agent工具生态.md) | Tooling ecosystem. |
| [evolution/18-服务端Agent-Loop.md](evolution/18-服务端Agent-Loop.md) | Server-side Agent loop. |
| [evolution/19-分层记忆系统.md](evolution/19-分层记忆系统.md) | Layered memory model. |
| [evolution/21-面试模拟引擎.md](evolution/21-面试模拟引擎.md) | Interview coach engine. |

## OpenSpec Changes

Implementation plans live under `openspec/changes/`. This PR includes plans for:

- PostgreSQL + pgvector foundation.
- PostgreSQL-only storage ([ADR-0047](adr/0047-postgres-only-server-storage.md)); historical migration plans are retained as records.
- Server data repository cutover.
- Vector long-term memory.
- Agent memory integration.
- Memory eval harness.
- Memory feedback promotion.
- Admin memory governance.
- Hardened memory and tool policy.
- Durable Agent Runtime with bounded self-recovery and asynchronous evidence projection.

Keep docs and OpenSpec changes aligned when a task changes runtime behavior, data schema, or user-facing workflow.
