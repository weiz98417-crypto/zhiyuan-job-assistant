# FIX-02 implementation record — 2026-10-20

## Scope

This slice hardens the deterministic personal-capture boundary. Automatic extraction remains a candidate until authenticated confirmation. Explicit salary bounds are preserved (`20K` remains `max: null`), and model enrichment cannot add an upper bound or promote candidate role/deal-breaker signals.

The versioned `profile-capture/v1` policy now carries subject, purpose, allowed write domains, owner, conversation, run, and request identity. The client collector, signal APIs, profile analysis, memory writeback, and memory indexing use server-verified run inputs. Hidden turns are never capture sources. A later explicit authorization can reopen capture, but it cannot retroactively authorize an earlier turn.

Tool and background writes are covered by the same boundary. The execution context carries the exact consumed request through foreground and persisted background jobs. Memory admission and indexing verify that evidence belongs to an allowed input, re-check the live run lease before writing, reject cancelled or fenced runs, and reject delayed writes after withdrawal. Career-positioning confirmation checks the complete conversation history before writing.

Persisted business documents are loaded by owner and source identity. Their text retains field labels and original multiline, quote, and backslash content. Document writeback is classified as `source_document`/quotation and cannot become a personal memory candidate.

## Verification

- Dedicated PostgreSQL FIX-02 regression: 33 tests passed, including operation-first-person negatives, English single-domain prohibitions, multiline Offer evidence, hidden/third-party material followed by `继续`, career-positioning privacy, background capture binding, cancellation/fencing checks, a slow embedding withdrawal race, and a verified-task artifact positive path.
- TypeScript: `npx tsc --noEmit --pretty false` passed.
- Targeted ESLint: 0 errors; two pre-existing unused-variable warnings remain in `server-runner.ts`.
- The final full-suite artifact reports 2,141 tests: 1,783 passed, 103 failed, and 255 skipped. The 103 failures match the baseline count (100 missing `better-sqlite3` bindings, 2 existing PostgreSQL/SQLite isolation cases, and 1 existing watermark assertion); the additional tests are FIX-02 coverage and do not add a failure.
- Production build completed successfully before the final boundary refinements; a post-refinement build is still required before release.

## Remaining acceptance gates

Direct non-governed domain services that call `admitMemory` outside an Agent Tool execution context still need their own source-specific acceptance; this slice does not claim every FIX-02 admission path is closed. Real browser/agent execution, real model semantics, handoff/restart matrices, historical DATA-01 read-only scan, and the full 392-case E2E acceptance remain open. No production data was changed, pushed, or deployed in this slice.
