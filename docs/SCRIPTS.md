# Scripts Reference

All commands below are exposed through `package.json`.

## Development

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Next.js development server. |
| `npm run build` | Build the production app. |
| `npm run start` | Start the built app. Runs `prestart` first. |
| `npm run build:railway` | Build for Railway with browser downloads skipped. |
| `npm run doctor` | Validate local prerequisites and project setup. |
| `npm run check-onboarding` | First-run onboarding validation. |

## Testing And Evals

| Command | Purpose |
| --- | --- |
| `npm run test` | Run the Vitest suite. |
| `npm run eval:memory` | Run deterministic long-term memory evals. |
| `npm run eval:agent-pr` | Run PR-safe deterministic Agent projections, task journeys, Eval metadata, and hard-veto rubric tests. |
| `npm run eval:agent-deterministic` | Replay deterministic Agent runtime and journey fixtures. |
| `npm run eval:agent-staging` | Run a pinned staging benchmark; requires fixed `AGENT_EVAL_*_VERSION` variables. |
| `npm run eval:agent-release` | Run the release benchmark with the same fixed-version requirement. |
| `npm run smoke:embedding` | Opt-in live embedding provider smoke test. |
| `npx tsc --noEmit` | Type-check without emitting files. |

`eval:memory` uses local fixtures and deterministic keyword embeddings. It does not call PostgreSQL, pgvector, OCR, or a live model provider.

The full Vitest suite requires the dedicated local PostgreSQL fixture at `127.0.0.1:45441/postgres`. Integration helpers create isolated databases and drop only those databases. See [PostgreSQL operations](POSTGRES_MIGRATION.md) for environment requirements.

Staging/release Agent commands fail closed when model, prompt, tool, or fixture versions are missing. They print the pinned metadata before running the bounded adapter checks; live model execution and Eval Run persistence are enabled only in an explicitly configured staging environment.

`smoke:embedding` reads local secrets and must not print API keys or authorization headers.

## PostgreSQL Operations

| Command | Script | Purpose |
| --- | --- | --- |
| `npm run check:postgres` | `scripts/check-postgres.mjs` | Verify `DATABASE_URL`, connectivity, and pgvector availability. |
| `npm run check:postgres-cutover -- --strict` | `scripts/check-postgres-cutover.mjs` | Verify PostgreSQL configuration, connectivity, pgvector and absence of removed storage paths. |
| `npm run backup:postgres` | `scripts/backup-postgres.mjs` | Write a self-contained JSON backup for local/LAN PostgreSQL deployments. |
| `npm run restore:postgres` | `scripts/restore-postgres.mjs` | Dry-run or apply a JSON backup restore into PostgreSQL. |
| `npm run security:promote-superadmin` | `scripts/promote-sole-admin.mjs` | Safely dry-run or apply the sole-admin to superadmin migration. |
| `npm run security:preflight` | `scripts/check-auth-security-preflight.mjs` | Fail deployment unless auth secrets, HTTPS, Postgres schema, superadmin, Redis persistence, and HSTS are ready. |
| `npm run security:retry-alerts` | `scripts/retry-security-alerts.mjs` | Retry due webhook alert failures once under a PostgreSQL advisory lock. |

Common sequence:

```bash
npm run check:postgres
npm run check:postgres-cutover -- --strict
npm run backup:postgres -- --output data/backups/postgres-after-cutover.json
```

## Memory And Profile Maintenance

| Command | Script | Purpose |
| --- | --- | --- |
| `npm run backfill:memory` | `scripts/backfill-memory.mjs` | Backfill memory chunks/embeddings for existing reference resumes. |
| `npm run cleanup:profile-signals` | `scripts/cleanup-profile-signals.mjs` | Remove low-quality profile signals and duplicate fragments. |

Use `cleanup:profile-signals` after changing extraction quality gates or after importing noisy conversation history.

## Discovery Scanner

| Command | Script | Purpose |
| --- | --- | --- |
| `npm run scan` | `scan.mjs` | Legacy zero-token portal scan. |
| `npm run scan:worker` | `scripts/scan-worker.mjs` | Run the discovery worker loop. |
| `npm run scan:once` | `scripts/scan-worker.mjs --once` | Process one discovery cycle. |
| `npm run scan-risks` | `scripts/scan-risks.mjs` | Run JD risk pattern detection. |

The web app discovery UI uses `/api/scan/*` routes and PostgreSQL `scan_queue`/`scan_jobs` tables. Workers execute the confirmed company scope stored in the queue.

## Legacy Career-Ops Utilities

These remain for compatibility with the original project data files:

| Command | Purpose |
| --- | --- |
| `npm run verify` | Check legacy pipeline data integrity. |
| `npm run normalize` | Normalize legacy application statuses. |
| `npm run dedup` | De-duplicate legacy tracker entries. |
| `npm run merge` | Merge legacy batch TSV tracker additions. |
| `npm run pdf` | Convert HTML to PDF. |
| `npm run sync-check` | Validate legacy CV/profile consistency. |
| `npm run liveness` | Check whether job URLs still look active. |

## Startup Gate

`npm run prestart` runs the strict PostgreSQL checks before `npm start`. Former local database migration and Turso synchronization commands are removed; existing database files on disk are preserved.

PostgreSQL/pgvector is now the strategic database path for durable server data and long-term memory. Turso commands are retained for existing deployments.
