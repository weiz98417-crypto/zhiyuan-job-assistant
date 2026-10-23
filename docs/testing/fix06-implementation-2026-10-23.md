# FIX-06 implementation evidence — 2026-10-23

## Scope

FIX-06 isolates interview controls, durable Run lifecycle, answer provenance, anchored scoring evidence, trend admission, and historical-data review. The durable interview engine remains the only interview-state writer; Agent Chat projects its result.

## Red/green evidence

- `src/__tests__/fix06-interview-evidence.test.ts`: standalone help, metadata, and finish controls never enter scoring; non-contiguous citations are rejected.
- `src/__tests__/fix06-interview.postgres.test.ts`: real PostgreSQL fixture verifies forged session rejection, three completed evidence-backed sessions before trend candidates, natural/prepared Worker restart through controls and recap, zero-answer cancellation, owner isolation, and read-only audit byte stability.
- Final focused interview/runtime set: **138 passed, 1 skipped across 12 files**, including **5 real PostgreSQL cases**. The skip is the separately gated live-model calibration.
- Full suite: **337 files, 2,340 tests: 1,961 passed, 103 failed, 276 skipped**. Failed case keys (normalized file + full test name + duplicate count) and all 23 failed files exactly match the FIX-05 baseline; no new failures. Most baseline failures require the unavailable SQLite native binding; two misuse SQLite in PostgreSQL mode and one concerns a digest watermark.
- TypeScript passes. ESLint on the changed sources/new fixtures passes with four existing unused-variable warnings and zero errors. `git diff --check` passes.
- Logs: `.private/fix06-focused-final.log`, `.private/fix06-fullsuite-final.json`, `.private/fix06-typecheck-final.log`, `.private/fix06-lint-final.log`. Red/green logs cover prompt-citation rejection, controls, narrative references, budgets, unscored display, all-skip cancellation, derived audit completeness, and the unassociated-help negative case.

## Historical review

`auditInterviewEvidence` runs in a `REPEATABLE READ READ ONLY` transaction and emits IDs, reason codes, and SHA-256 fingerprints only. It does not repair, delete, migrate, or expose answer/CV contents. `scripts/audit-interview-evidence.mjs` is an owner-scoped CLI and writes only to a new output path when requested.

The report includes durable answers and original legacy answer/score links, weakness events, candidates, facts, source episodes, fact chunks, entity summaries, profile values, legacy evidence/items and interview/story indexes. Unassociated help turns are not labelled as contaminated answers. Fixture snapshots remain byte-equivalent before and after both the service audit and the real CLI subprocess. Statement and lock timeouts bound each query; artifacts use exclusive file creation and owner-only permissions where supported.

## Standards

The independent Standards review found zero hard violations and four judgement-call findings: duplicated answer parsing, audit query cost/timeouts, artifact file permissions, and trend-block indentation. All were addressed; the reviewer passed the follow-up. The explicit owner ID remains in the owner-scoped audit report for attribution.

## Spec

The independent Spec review found paused-skip status mismatch, zero-answer all-skip success, missing original legacy-shape auditing, and missing episode/entity/profile records. Red/green regressions cover all four. Follow-up also caught a false positive for unassociated help turns; answer/score Turn ID links now determine contamination, with a negative fixture. The reviewer confirmed the findings are closed. The worst initial findings on this axis were P1; none remain open from the review.

## Production build

`npm run build:production` passes on the final source, including Web compilation, type checking, all 146 static pages, and the Worker bundle (`.private/fix06-build-retry-final.log`). The first final attempt was interrupted by the installed Next.js dependency's security-advisory check; retrying the identical command completed while retaining the advisory warning. Dependencies are unchanged. The reported known vulnerability requires a separate Next.js security upgrade before a future release; this build success does not clear that warning.

## Known validation boundary

The PostgreSQL fixture uses an isolated local database and synthetic model responses. Production 38084, live DeepSeek/MiMo calls, and historical production scans remain separate acceptance work; this batch does not push or deploy.
