# FIX-08 implementation evidence — 2026-10-27

## Scope and authority

Implements the CV persistence work in FIX-08 of `e2e-repair-task-plan-2026-10-20.md`. The agreed seams are the authenticated API, browser persistence, Runtime/tool approval, service and database boundaries. This record separates controlled local evidence from outstanding real-model and production acceptance.

The working baseline is `b916d2e`. Existing edits to `CONTEXT.md`, `package.json`, the remediation specifications and unrelated untracked E2E material are excluded from this commit. No production credentials, historical records or deployment configuration are changed.

## Behavior

- Version allocation includes archived document IDs. The server read model exposes reserved IDs for manual creation, and a transactional server check rejects an attempt to reuse an archived ID. Clearing the CV projection retains archived documents and their original sources.
- The write token covers the complete persisted CV and a server-owned `cv_data.write_revision`. Every CV mutation rotates that independent database field. Returning to identical visible content cannot revive an old token, and concurrent writes from one snapshot allow only one commit. The revision is not injected into business JSON. Browser PUT requires the complete token; missing or stale tokens return 409.
- PostgreSQL reads CV data, the active canonical document and reserved IDs in one SQL snapshot. SQLite uses a synchronous read transaction. A token cannot be paired with a document from another commit. PostgreSQL writers serialize on the owner row before locking proposal/CV rows, including the initially absent-CV case.
- Intake verifies its starting snapshot inside the write transaction. The committed intake returns its own token; later activation is bound to that receipt rather than a token fetched after another user's edit. A conflicting activation leaves the new intake pending, retains its evidence, and does not overwrite the intervening update.
- Approved proposal application creates a new version and canonical document while retaining every earlier version. Rollback also creates a new version. Proposals persist `applied_version`, `applied_cv_token` and `rollback_version`, so refreshed cards and reconciliation read the particular historical result. A completed rollback replay only reads its saved result; subsequent writes, including switch-away/switch-back, block a first stale rollback.
- Derived documents receive distinct document, artifact and chunk IDs. They copy the original source payload/chunks and record parent-document/proposal lineage without editing the original artifact. Manual creation and renaming synchronize canonical document status/labels, and switching to an older version survives reload.
- Import reconciliation excludes proposal/manual descendants. Distinct source payloads with identical recognized text retain separate artifacts; extraction metadata includes an original-payload hash. Vision prompts require visible personal entities, dates and numbers, and parsing retains top-level name/phone/email/location fields. Image-derived evidence remains pending for human review.
- The CV target-report selector loads owner-scoped server reports and maps full blocks, scores and keywords without requiring IndexedDB contents. Its JD fallback also uses the server. Report-load failure is visible rather than silently substituting stale local data.

Schema changes are additive and repeatable: `write_revision` on `cv_data`, plus the three proposal result columns. PostgreSQL bootstrap and SQLite initialization apply them to existing databases. Legacy proposals retain their existing version fallback; this change does not invent missing historical proposal IDs or automatically repair ambiguous old records.

## Regression evidence

`fix08-resume-integrity.postgres.test.ts` creates an isolated database on the dedicated local PostgreSQL fixture at port 45441 and drops it afterward. It uses real repositories, services and governed tool approval. External model transport is synthetic; the image cases use synthetic byte buffers, not real image-decoder fixtures.

The 14 PostgreSQL cases cover archived-ID import allocation; concurrent intake with no partial artifacts; ABA token rejection; usable read-model tokens and double writes; manual create/rename/switch/reload; rejected manual reuse of an archived ID; activation conflicting with a post-intake edit; approved new-version application and preserved source; excluding edited descendants from original-source reconciliation; distinct PNG/JPG/WEBP payloads and retained personal entities; refreshed new-version rollback with read-only replay; and rejected stale rollback after later edits.

Browser/API/read-service tests additionally cover reserved-ID allocation, carrying the server token, server-only report options, visible report-fetch failure, missing-token 409, and a single canonical read snapshot. Review findings were reproduced before their fixes. Red/green logs include `.private/fix08-review-*`, `fix08-source-*`, `fix08-read-snapshot-*`, `fix08-manual-reserved-*`, `fix08-archive-reuse-*` and `fix08-reports-*`.

## Validation

- Final focused regression: 18 files / 105 tests pass, including all 14 FIX-08 and 21 FIX-07 PostgreSQL cases. Files run sequentially to avoid the older immediate-claim fixture's timing sensitivity. Log: `.private/fix08-focused-final.log`.
- TypeScript passes: `.private/fix08-typecheck-final.log`. Changed TypeScript ESLint reports 0 errors and 5 existing warnings in the CV page. Log: `.private/fix08-lint-final.log`. `git diff --check` passes.
- Full suite after the final archive-ID guard: 2,381 tests; 2,002 pass, 103 fail, 276 skip. Comparing file name, full test name and duplicate ordinal against `.private/fix07-fullsuite-reviewed.json` yields zero new/resolved failures and the same 23 failed files. Of the 103 failed assertions, 100 require unavailable SQLite native bindings, 2 touch SQLite in PostgreSQL mode, and 1 is the existing scheduler digest watermark case. Evidence: `.private/fix08-fullsuite-reviewed.json` and `.private/fix08-baseline-delta.json`. This is not an all-green full suite.
- Production Web and Worker builds pass on retry: `.private/fix08-build-retry.log`. The first attempt compiled the Web application but exited on the existing Next.js 16.4.0 security advisory (`.private/fix08-build-final.log`). The advisory remains an unresolved dependency risk requiring a separate security upgrade; the successful retry does not clear it.

## Standards review

The independent Standards reviewer found two initial P1 issues: mixed CV/document read snapshots and activation borrowing a later write token. Both have dedicated regressions and are closed. Follow-up confirms one-snapshot reads, receipt-bound activation, consistent writer lock order and matching SQLite/PostgreSQL parameter shapes. Zero remaining blocking findings on this axis. Native SQLite execution is not inferred from static review.

## Spec review

The independent Spec reviewer found five initial implementation gaps: manual versions reverting after refresh, the activation window, source reconciliation/payload identity, local-only report options, and dropped personal entities. All are closed in the implementation and rechecked. Follow-up also verifies independent source/chunk copies, retained version history and read-only rollback replay. Zero remaining high-confidence implementation blockers; real-model/production acceptance remains open.

## Outstanding acceptance and release boundary

- Run the real 38084 browser journeys with fresh fixtures: import, complete fields, create, switch, refresh, natural approval, denial, rollback, stale and double-tab branches. Local tests do not close the full 671-case release gate.
- Run full/STAR/quantify/keywords with the real configured model. Verify assistance versus ownership, SQL, the team result from 5 to 2, and conservative output when evidence is insufficient. Synthetic transport cannot establish this quality verdict.
- Use real PNG/JPG/WEBP and scanned-PDF fixtures, checking visible name/contact/employer/date/numeric entities at extraction, persisted artifact, read model and UI stages. Source-byte preservation tests do not establish OCR or vision accuracy.
- Perform the agreed read-only historical inventory before individually confirmed repairs. Missing legacy card IDs, reference-contaminated versions and ambiguous sources are not silently rewritten.
- Validate the additive schema migration and native SQLite path in an environment with the existing native dependency available. Resolve the known Next.js security advisory before a release decision.

This batch is a local implementation and regression commit. It does not push, publish, deploy or modify production data. No successful live-model generation or production acceptance is claimed. FIX-08 production acceptance stays pending; the next planned implementation task is FIX-09.
