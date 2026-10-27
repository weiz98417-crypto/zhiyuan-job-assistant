# FIX-09 implementation evidence — 2026-10-27

## Scope and authority

Implements FIX-09 in `e2e-repair-task-plan-2026-10-20.md`: personal evidence, education and contribution boundaries, unknown versus absence, selected CV consumption, and sourced salary output. Baseline: `13da0e52ce463c1021e0a29a3cfdbbf87e2013c3`.

The agreed seams remain Worker/tool, UI, API, service and database boundaries. Existing changes to CONTEXT, package.json and other remediation documents, and unrelated untracked research/E2E files, are excluded. No production data, credentials, dependency versions or deployment configuration are changed.

## Behavior

- Positioning conclusions are rebuilt from user evidence rather than forwarding unchecked model prose, including questions with invented premises. Education levels are retained separately, so denying a doctorate cannot erase a known bachelor's degree. Personal contribution is retained alongside learning state and explicit inability; team outcomes retain their team attribution. A short degree answer requires its immediately preceding education question. Third-party/example clauses remain excluded, and previous-turn withdrawal removes that turn's evidence. Server-owned SOP questions continue to guide incomplete collection.
- Conclusions show user-statement labels, known information, unknowns, actionable next steps and an expandable source audit with quotes and stable evidence IDs. Independent verification is distinguished from user statements; example material does not establish personal facts. Actions remain visible outside the collapsed audit. Insufficient evidence produces explicit unknown text rather than empty headings.
- The Worker JD tools read the owner-scoped selected CV version. Model-rewritten `cv_text` cannot replace this source. Current-CV material is excluded from background-memory retrieval, and remaining background memory is supplied separately from the CV. Missing requested versions fail instead of falling back to another version. Report B retains the selected version and content hash.
- JD report generation checks free-text and structured output against source evidence. A contradiction receives one correction attempt with the same source, then fails before persistence. Checks cover skill presence/proficiency, known education, unrecorded versus nonexistent degrees, contribution boundaries, keyword absence and unqualified skill-gap claims. These deterministic checks are bounded safeguards, not a proof of arbitrary model prose.
- Both the JSON and streaming evaluation endpoints read the same owner-scoped selected CV; model-rewritten text cannot replace that version. The streaming endpoint buffers each block until checking succeeds, and B/E/F receive complete CV text. Repeated factual violations terminate the result without publishing the rejected block. Phase/progress events continue while content is being checked.
- Salary D is generated from the JD and server-loaded benchmark metadata. It separates original JD amounts, a range's arithmetic midpoint, static estimates, time-limited references, and observed sample medians. Unsourced market statistics cannot be invented in other blocks. A 24–42K monthly range becomes 24000–42000 CNY/month with midpoint 33000; the midpoint is not presented as a market median.
- P-level seed values are converted from thousands to CNY/month before applying the existing industry multiplier. Stale references retain their source names/date and do not produce exact market claims. Unsupported foreign-currency and annual-K amounts preserve original text instead of becoming CNY monthly facts; tax basis remains gross, net or unspecified according to the source. English reports receive an English salary template. D is explicitly unscored and excluded from the weighted total in both generation paths. Canonical report serialization is rebuilt after source annotations and question-bank additions, keeping returned blocks and fullMarkdown consistent.

## Local evidence

- Final targeted run: 16 files, 161 tests passing, including the three PostgreSQL cases. TypeScript check passes. ESLint reports zero errors and eight pre-existing warnings in touched legacy files; `git diff --check` passes.
- Isolated PostgreSQL runs via `FIX09_DATABASE_URL=postgresql://fix01_fixture@127.0.0.1:45441/postgres`. The suite creates and drops a dedicated database and removes temporary export artifacts.
- The PostgreSQL journey runs the real read service, repositories, evaluation service, report persistence, Chromium PDF export and PDF text extraction. It verifies v1 with SQL while v2 is active, source annotation after read-back, retained Python inability and correct salary arithmetic in the exported PDF. Missing/other-owner version and repeated-provider-contradiction cases leave no report or JD.
- Model transport uses controlled synthetic responses. Real-model quality, live 38084 behavior, and the full 671-case release gate remain pending.

## Standards review

Independent review found no documented-standard violations. The initial negated-leadership bypass and tax-basis mistake were reproduced with failing tests and corrected; follow-up also checked English templates and matching score treatment. The reviewer retains a non-blocking maintainability concern about dense string rules in the bounded factuality checker. Final API/legacy parameter changes pass the reviewer follow-up.

## Spec review

Independent review found and closed education overwrite, leading-question bypass, proficiency/degree wording variants and foreign-currency conversion errors. Each received a failing regression before correction. Final source-selection and full-CV input changes also pass follow-up. No high-confidence implementation blocker remains on either review axis. This does not close real-model quality or live acceptance.

## Full-suite and build evidence

- `.private/fix09-fullsuite-complete.json`: 2412 tests, 1995 passing, 103 failing and 314 skipped; 23 failed files. Comparison against `.private/fix08-fullsuite-reviewed.json`, keyed by normalized file, full test name and duplicate ordinal, finds zero new failures. `.private/fix09-baseline-delta.json` records that comparison. Existing failures remain the unavailable native SQLite binding, its PostgreSQL-mode legacy callers, and the prior scheduler-digest test. Skipped environmental suites are not passes.
- Final API-inclusive Web and Worker production builds pass on retry in `.private/fix09-build-releasecheck.log`. The preceding `.private/fix09-build-complete.log` compiles and typechecks but exits on the existing Next.js 16.4.0 security advisory before the Worker build. The successful retry does not clear the dependency risk.

## Release boundary

No push, release or deployment is included. Historical affected records still require the agreed read-only inventory and individually authorized repair. Native SQLite execution remains subject to the existing unavailable native binding. The existing Next.js security advisory requires its own dependency work before release.
