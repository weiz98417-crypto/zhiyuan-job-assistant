# Data Contract

This document defines which files belong to the **system** (auto-updatable) and which belong to the **user** (never touched by updates).

## User Layer (NEVER auto-updated)

These files contain your personal data, customizations, and work product. Updates will NEVER modify them.

| File | Purpose |
|------|---------|
| `cv.md` | Your CV in markdown |
| `config/profile.yml` | Your identity, targets, comp range |
| `modes/_profile.md` | Your archetypes, narrative, negotiation scripts |
| `article-digest.md` | Your proof points from portfolio |
| `interview-prep/story-bank.md` | Your accumulated STAR+R stories |
| `portals.yml` | Your customized company list |
| `data/applications.md` | Your application tracker (read-only legacy — canonical data in SQLite) |
| `data/pipeline.md` | Your URL inbox (read-only legacy — canonical data in SQLite) |
| `data/scan-history.tsv` | Your scan history |
| `data/follow-ups.md` | Your follow-up history |
| `data/zhiyuan.db` | Your canonical data store (SQLite — applications, reports, JDs, profiles) |
| `data/zhiyuan.db-shm` | SQLite WAL shared memory (auto-generated) |
| `data/zhiyuan.db-wal` | SQLite WAL journal (auto-generated) |
| `reports/*` | Your evaluation reports |
| `output/*` | Your generated PDFs |
| `jds/*` | Your saved job descriptions |

## System Layer (safe to auto-update)

These files contain system logic, scripts, templates, and instructions that improve with each release.

| File | Purpose |
|------|---------|
| `modes/_shared.md` | Scoring system, global rules, tools |
| `modes/oferta.md` | Evaluation mode instructions |
| `modes/pdf.md` | PDF generation instructions |
| `modes/scan.md` | Portal scanner instructions |
| `modes/batch.md` | Batch processing instructions |
| `modes/apply.md` | Application assistant instructions |
| `modes/auto-pipeline.md` | Auto-pipeline instructions |
| `modes/contacto.md` | LinkedIn outreach instructions |
| `modes/deep.md` | Research prompt instructions |
| `modes/ofertas.md` | Comparison instructions |
| `modes/pipeline.md` | Pipeline processing instructions |
| `modes/project.md` | Project evaluation instructions |
| `modes/tracker.md` | Tracker instructions |
| `modes/training.md` | Training evaluation instructions |
| `modes/patterns.md` | Pattern analysis instructions |
| `modes/followup.md` | Follow-up cadence instructions |
| `modes/de/*` | German language modes |
| `modes/fr/*` | French language modes |
| `modes/ja/*` | Japanese language modes |
| `modes/pt/*` | Portuguese language modes |
| `modes/ru/*` | Russian language modes |
| `CLAUDE.md` | Agent instructions |
| `AGENTS.md` | Codex instructions |
| `*.mjs` | Utility scripts |
| `batch/batch-prompt.md` | Batch worker prompt |
| `batch/batch-runner.sh` | Batch orchestrator |

| `templates/*` | Base templates |
| `fonts/*` | Self-hosted fonts |
| `.claude/skills/*` | Skill definitions |
| `docs/*` | Documentation |
| `VERSION` | Current version number |
| `DATA_CONTRACT.md` | This file |

## Data Layer Migration (2026-05-04)

**SQLite (`data/zhiyuan.db`) is now the canonical data store.** User Layer Markdown/TSV files below are **read-only legacy storage**. New writes go to SQLite via `/api/data/*` endpoints or `server-db.ts`.

CLI scripts that previously wrote Markdown/TSV files are deprecated. Use `frontend/src/lib/server-db.ts` or REST API.

## The Rule

Explicit user-requested recovery is the sole exception to the legacy-file read prohibition: authenticated `/api/data/import` may read only files listed in an operator-maintained `config/cli-import-manifest.json`, with version `1`, exact owner ID, and SHA-256 for each relative file path. Manifest and sources must resolve inside the application root. Missing ownership, a different owner, changed bytes, or an unsupported path must deny the read. This permission does not apply to ordinary profile or Agent reads, which use the current owner's PostgreSQL records.

The existing Settings import creates a local account-scoped working copy and explicitly reports that it does not upload to PostgreSQL. It is not evidence of server migration or durable server persistence. Cloud import remains a separate authenticated transaction and readback requirement; no automatic legacy ownership or file deletion is permitted.

**If a file is in the User Layer, no update process may read, modify, or delete it.**

**If a file is in the System Layer, it can be safely replaced with the latest version from the upstream repo.**
