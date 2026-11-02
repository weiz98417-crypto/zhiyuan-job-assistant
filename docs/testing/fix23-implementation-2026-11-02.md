# FIX-23 implementation evidence (2026-11-02)

FIX-23 hardens the agent surface around durable attachments, error states, scrolling, focus, and keyboard interaction. The worker remains the only writer and attachment material is read back from PostgreSQL session memory using the source hash and run/owner binding.

## Delivered

- CV and interview material failures now show an actionable error and block interview admission until a successful retry.
- News failures keep the error state visible instead of rendering an empty success state.
- Attachment validation reports each rejected file while retaining valid files; failed sends retain the draft and attachment bytes.
- Image intake records the original source hash, inspection result, and failure state durably; a fresh Worker can recover the run without writing CV or reference-resume records.
- Agent input uses an internal bounded scroll area; the outer page remains locked across five viewports and both themes.
- Dialog, AlertDialog, Canvas, command palette, labels, keyboard navigation, Escape, and focus restoration have regression coverage.
- Profile skill values preserve `0`, `50`, `100`, and `null`; explicit unlock survives PostgreSQL save and reload.

## Verification

- FIX-23 targeted suite: 31 tests passed.
- TypeScript: `tsc --noEmit` passed.
- ESLint: 0 errors; existing warnings remain.
- Full Vitest with one `threads` worker: 371 suites passed, 2,546 tests passed, 25 suites and 345 tests skipped by their existing opt-in/fixture gates. The first aggregate run had one environment-only Chromium failure in FIX-18; rerunning that suite with `FIX18_CHROMIUM_EXECUTABLE` passed all 13 tests.
- Isolated browser fixture: 20/20 static scroll cases passed, plus controlled stream, palette, CV readiness, skills, Canvas, and persistence checks; source hashes matched the frozen fixture.

The full suite still contains intentionally skipped PostgreSQL, real-model, and long-running opt-in branches. This document does not claim those independent gates are closed. The Next.js dependency also reports an upstream security upgrade recommendation; upgrading it remains a separate task.
