# PostgreSQL Operations

PostgreSQL with pgvector is the only supported server database. The former local database migration, synchronization, archive-reading and fallback code is removed. Existing files on disk are preserved; this release does not delete or import them.

## New Environment

1. Provision a dedicated PostgreSQL database and role with permission to install/use pgvector.
2. Set `DATABASE_URL`. If `DB_DRIVER` is present, it must equal `postgres`.
3. Apply `src/lib/postgres-schema.sql` using the deployment procedure in `deploy/agent-runtime/README.md`.
4. Run `npm run check:postgres` and `npm run check:postgres-cutover -- --strict`.
5. Start the web application and Agent/scan Workers with the same database configuration.

`npm start` runs the PostgreSQL configuration, connection, pgvector and removed-storage-path checks before starting the web server. Invalid database configuration must fail explicitly.

## Backup And Restore

Use `npm run backup:postgres` and `npm run restore:postgres -- --help`. Restore only a reviewed PostgreSQL backup into the intended target. Retain shared files and follow memory-erasure witness requirements in `docs/agent-system-specs/13-memory-migration-and-release-gates.md`.

Application rollback preserves the PostgreSQL database and shared artifacts. It must not select a removed storage driver or read an old local database. Do not run historical migration commands from older design documents against production.

## Regression Tests

`src/__tests__/helpers/postgres-fixture.ts` creates and drops uniquely named databases on the dedicated local fixture at `127.0.0.1:45441`. Set `TEST_DATABASE_URL` to that fixture's `postgres` database when needed. It rejects other hosts, ports and database names before writes. Missing infrastructure fails tests; it does not silently skip them or substitute another database.

The remediation inventory is recorded in `docs/testing/postgres-only-remediation-2026-10-28.md`.

The FIX-09 PDF integration test launches a real Chromium browser and parses the resulting PDF. If the bundled Playwright browser is unavailable, set `FIX09_CHROMIUM_EXECUTABLE` to an existing Chrome/Chromium executable for that test; this only selects the test browser and does not replace rendering or PDF assertions.
