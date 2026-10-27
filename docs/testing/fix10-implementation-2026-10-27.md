# FIX-10 implementation evidence — 2026-10-27

## Scope

Implements FIX-10, Offer amount types, unknown facts and shared arithmetic, against baseline `ce87897`. The task source is `docs/testing/e2e-repair-task-plan-2026-10-20.md`, lines 100–104; ADR-0046 records the fact/assumption boundary. Agreed seams are Worker/tools, service, API, database and UI. Existing unrelated changes to CONTEXT, package.json and remediation/research documents remain excluded.

## Behavior

- Bonus values carry `annualBonusUnit` (`months`, `cny`, `unknown`) and `annualBonusIncludedInSalary`. Parser, image intake, Worker and browser tools, API storage, SQLite/PostgreSQL schemas, read-back verification and comparison workspace preserve them. Old untagged numbers retain their value and display a unit-review label; they are not guessed to be months or fixed CNY.
- Shared cash computation separates guaranteed annual cash and variable bonus. 20K × 13 plus guaranteed 10000 CNY is 270K, with monthly average 22.5K. An included guaranteed bonus is not added twice. An included non-guaranteed month is subtracted from guaranteed cash and listed separately: 20K × 13 with one variable month yields guaranteed 240K and variable 20K.
- Unknown bonus, explicit zero, no bonus, unconfirmed guarantee and no equity remain distinct. Twelve salaries do not prove no extra bonus. Unspecified employment remains unknown; negation, double negation and questions in the tested expressions do not create opposite facts.
- Multiple quantified bonuses whose amount, guarantee and inclusion cannot be paired produce a clarification error before any Offer/report write. Supporting arbitrary multi-component compensation remains outside this scalar schema; the system does not silently merge those conditions.
- Single-report API writes calculate from the owner-scoped linked Offer when present. Client arithmetic, evidence and take-home projections cannot replace authoritative calculations. Shared Markdown generation, tool summaries, report reading and comparison use the same cash result. Comparison renders exact annual differences and net-estimate interval differences; the worked 15-vs-13 salary and 15920-vs-14660 cases yield 40000 and 1260 CNY respectively.
- Contribution-basis type/value now persist and survive reload, so re-evaluation does not silently change estimate assumptions. Estimate precision is retained to the yuan, while values remain K-denominated in the existing report contract. City, estimate-rule version and `policyVerified: false` are explicit. The inherited percentage approximation is disclosed; it is not represented as a validated progressive-tax or city-policy calculation.
- Historical reports remain unchanged. No real-user data is repaired or migrated to a guessed unit.

## Local evidence

- TDD regressions reproduce the fixed-amount error before implementation. Additional failing regressions cover facts promoted from unknown, browser tool writes, UI unit-preserving edits, exact comparison differences, report API tampering, lost contribution basis, included/negated bonuses, conflicting client snapshots and mixed-bonus no-write clarification.
- Targeted run: 9 files, 97 passing tests, including 14 PostgreSQL cases. TypeScript passes. Native SQLite tests remain blocked by the pre-existing missing `better_sqlite3.node`; their failure does not substitute for SQLite execution evidence.
- PostgreSQL fixture uses `FIX10_DATABASE_URL=postgresql://fix01_fixture@127.0.0.1:45441/postgres`. Each suite creates a uniquely named database, runs the real schema/repositories/API/service, checks independent SQL and persisted reports, and drops only that fixture database. Schema reapplication preserves legacy untagged values. No external model is used.
- Independent Standards and Spec reviews ran from the pinned baseline. Initial findings were reproduced and fixed: negated employment, guarantee questions, bonus double counting, mixed bonus provenance and linked-report conflicts. Follow-up reviews close all identified blockers; the Spec reviewer independently reran service/browser and PostgreSQL regressions.

## Full suite

`.private/fix10-fullsuite-final.json` records 2456 tests: 2039 pass, 103 fail and 314 skip, across 23 failed files. `.private/fix10-baseline-delta.json` compares normalized file/test-name/duplicate-ordinal keys against FIX-09 and finds zero new failures. Existing failures remain the native SQLite binding, legacy PostgreSQL-mode SQLite callers and scheduler digest watermark. Skipped tests are not acceptance passes. TypeScript and `git diff --check` pass; ESLint reports zero errors and five pre-existing warnings in touched legacy files, plus two SQL-file ignored notices.

An earlier Web/Worker build passes in `.private/fix10-build.log`. After review fixes, `.private/fix10-build-final.log` compiles and checks types but exits on the existing Next.js 16.4.0 security advisory. This dependency issue is not repaired by FIX-10, and successful compilation alone is not a release pass.

The retry in `.private/fix10-build-releasecheck.log` completes Web and Worker builds. The final single-line parser regression also passes, followed by a successful Worker rebuild in `.private/fix10-worker-final.log` and TypeScript check. The successful retry does not clear the Next.js advisory.

## Release boundary

Real-model quality, live port 38084, full ISS-040/066 scenario expansion and the overall E2E release matrix still require separate acceptance evidence. This implementation does not mark those cases passed. No push, release, deployment, production credential change or historical-data repair is included. Existing native SQLite and unrelated suite failures are retained for baseline comparison.
