# FIX-07 implementation evidence — 2026-10-23

## Scope and authority

Implements FIX-07 in `e2e-repair-task-plan-2026-10-20.md`: readable pending proposals, refreshed natural apply requests, exact durable gates, approval, refusal, independent discard, replay, double tabs, stale snapshots and owner isolation. The pre-agreed seams remain Runtime / Worker / tools / database boundaries. FIX-04/05 are the local prerequisites; generic write-governance work in FIX-11 remains separately tracked.

## Behavior

- Proposal creation completes only after the real pending body is persisted and read back. It does not require formal CV application. The DTO exposes original/candidate text, stable ID, base version/hash, section patch and canonical-version provenance. The card shows its source and labels the next step “申请应用”.
- Explicit apply/discard/rollback requests, and unambiguous short requests resolved from refreshed persisted cards, continue through the Worker. Applying an existing ID does not run optimization or ask for its source materials again.
- Apply freezes owner-scoped proposal ID, base version/hash and candidate hash into the gate. Current CV and proposal snapshots are validated before opening the gate and again inside the locked write transaction. Changed arguments cannot reuse old approval.
- A pending exact scope reuses its gate; duplicate responses cannot reverse the first decision or schedule a second write. A denied scope cannot be reopened by changing the attempt request ID. Refusal cancels this operation and leaves the proposal pending. Discard is a separate explicit approved action.
- Direct `/api/cv/edit-proposals/[id]/apply` writes return 409 `approval_required`; callers use Agent Chat and its durable gate. Restricted read requests are denied before freezing private snapshots. No schema migration or dependency upgrade is included.

## Regression evidence

`fix07-resume-approval.postgres.test.ts` uses a fresh isolated local PostgreSQL database, real admission, Worker, server loop, tool governance, proposal repository, durable stimuli and gate decisions. Only the external model transport has synthetic responses. Each branch has a new owner/CV/proposal. No test manually inserts a gate; all downstream branches first create and refresh a real proposal and request its action. The database fixture counts physical CV UPDATE operations to verify exactly one approved write.

Covered branches: pending draft independent readback and unchanged full CV; explicit/short apply; approved restart and duplicate replies; denied application and attempted reversal; denied-scope replay under another attempt ID; cross-owner gate response and tool lookup; changed base version and changed candidate; separate discard; changed parameters requiring a new gate; two tabs sharing one active Run/gate; private-read restriction before snapshot access.

Red/green logs are in `.private/fix07-*`. Targeted tests, final typecheck/lint/build, full-suite baseline comparison and both review axes are recorded after final validation.

## Validation boundary

This is controlled local integration evidence. It is not a real-model quality verdict or a production 38084 browser run. Production acceptance, historical production review, remaining FIX-08 version-history work, FIX-11 global write authorization, the 671-case release gate and the pre-existing Next.js advisory remain separate work. This task does not publish, push or deploy.
