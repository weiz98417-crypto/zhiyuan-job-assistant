# FIX-07 implementation evidence — 2026-10-23

## Scope and authority

Implements FIX-07 in `e2e-repair-task-plan-2026-10-20.md`: readable pending proposals, refreshed natural apply requests, exact durable gates, approval, refusal, independent discard, replay, double tabs, stale snapshots and owner isolation. The pre-agreed seams remain Runtime / Worker / tools / database boundaries. FIX-04/05 are the local prerequisites; generic write-governance work in FIX-11 remains separately tracked.

## Behavior

- Proposal creation completes only after the real pending body is persisted and read back. It does not require formal CV application. The DTO exposes original/candidate text, stable ID, base version/hash, section patch and canonical-version provenance. The card shows its source and labels the next step “申请应用”.
- Explicit apply/discard/rollback requests, and unambiguous short requests resolved from refreshed persisted cards, continue through the Worker. Applying an existing ID does not run optimization or ask for its source materials again.
- Apply freezes owner-scoped proposal ID, section ID, base version/hash, candidate hash and a complete patch hash into the gate. The patch hash binds the original/candidate text, target, reason and risk flags. Current CV and proposal snapshots are validated before opening the gate and again inside the locked write transaction. Changed arguments cannot reuse old approval.
- A pending exact scope reuses its gate; duplicate responses cannot reverse the first decision or schedule a second write. A denied scope cannot be reopened by changing the attempt request ID. Refusal cancels this operation and leaves the proposal pending. Discard is a separate explicit approved action.
- Direct `/api/cv/edit-proposals/[id]/apply` writes return 409 `approval_required`; callers use Agent Chat and its durable gate. Explicit and inherited read restrictions are intersected before freezing private snapshots. No schema migration or dependency upgrade is included.

## Regression evidence

`fix07-resume-approval.postgres.test.ts` uses a fresh isolated local PostgreSQL database, real admission, Worker, server loop, tool governance, proposal repository, durable stimuli and gate decisions. Only the external model transport has synthetic responses. Each branch has a new owner/CV/proposal. No test manually inserts a gate; all downstream branches first create and refresh a real proposal and request its action. The database fixture counts physical CV UPDATE operations to verify exactly one approved write.

Covered branches (21 PostgreSQL cases): pending draft independent readback and unchanged full CV; explicit/short apply; approved restart and duplicate replies; denied application and attempted reversal; denied-scope replay under another attempt ID; cross-owner gate response and tool lookup; changed base version, candidate, target section, original text and risk flags; separate discard including affirmative prefixes and explicit “不要了，废弃”; changed parameters requiring a new gate; two tabs sharing one active Run/gate; explicit and inherited private-read restrictions before snapshot access.

Red/green logs are in `.private/fix07-*`, including the original implementation slices and review findings. Existing tests that assert final application now explicitly select `resumeEditMode: "apply"`; the generic optimization runtime case now supplies a pending-proposal receipt instead of an unsolicited application receipt.

## Validation

- Final targeted run: 19 files / 196 tests pass, including the 21 FIX-07 PostgreSQL cases, FIX-06 real PostgreSQL regression and prior input/context/approval regressions. Log: `.private/fix07-focused-final.log`.
- TypeScript: `tsc --noEmit` passes. Log: `.private/fix07-typecheck-review.log`.
- Changed source/test ESLint: 0 errors, 16 warnings (including unused legacy route parameters and existing warnings in touched files). Log: `.private/fix07-lint-reviewed.log`. `git diff --check` passes.
- Full suite: 338 files / 2,362 tests; 1,983 pass, 103 fail, 276 skip. Comparing normalized file path + full test name + duplicate ordinal against `.private/fix06-fullsuite-final.json` yields no new or resolved failures. The same 103 baseline failures remain in 18 files: 100 unavailable SQLite native bindings, 2 PostgreSQL-mode SQLite calls and 1 digest watermark. Report: `.private/fix07-fullsuite-reviewed.json`.
- An initial broader regression command supplied the 45441 fixture to two older suites that require 55441. Both guards rejected the target before execution; no wrong-instance database mutation occurred. The final targeted run uses the available 45441 fixtures for FIX-06/07 and pure regressions for FIX-03/05. Those two older PostgreSQL suites are not claimed as rerun successfully.
- Production Web + Worker build: the first attempt compiled, then stopped on the existing Next.js 16.4.0 `SecurityFatalError` advisory. Retrying the same build command passes both Web and Worker builds; the advisory and middleware deprecation warning remain. Logs: `.private/fix07-build-final.log`, `.private/fix07-build-retry.log`. Dependency security remediation remains separate.

## Review

- Standards axis: 2 initial findings, both closed; 0 remaining findings. The fixes intersect inherited and explicit scopes before private reads, and bind the complete patch identity into approval and locked application.
- Spec axis: 2 initial findings, both closed; 0 remaining findings. The fixes distinguish affirmative discard commands from application and freeze the complete section/patch identity. The shared snapshot finding appears in both axes; these are 3 distinct issues in total.
- Both reviewers independently rechecked the working diff and ran direct parser/snapshot probes. Natural-chain PostgreSQL red/green tests reproduce the findings before their fixes and pass afterward. No production browser or real-model acceptance is inferred from these checks.

## Validation boundary

This is controlled local integration evidence. It is not a real-model quality verdict or a production 38084 browser run. Production acceptance, historical production review, remaining FIX-08 version-history work, FIX-11 global write authorization, the 671-case release gate and the pre-existing Next.js advisory remain separate work. This task does not publish, push or deploy.
