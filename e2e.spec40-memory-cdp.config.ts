import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { readMemoryBrowserFixture } from "./scripts/lib/spec40-memory-browser-build.mjs";
import { requireInterviewEvidenceId, reserveInterviewEvidence } from "./scripts/lib/spec40-interview-evidence.mjs";

const directory = path.resolve(".private/spec40/memory-browser");
const fixtureId = process.env.SPEC40_MEMORY_BROWSER_FIXTURE_ID || "c28926c35f97e886";
const { fixture, manifestSha256 } = readMemoryBrowserFixture(directory, fixtureId);
const evidenceId = requireInterviewEvidenceId(process.env.SPEC40_MEMORY_BROWSER_EVIDENCE_ID || "full-run-20261105");
reserveInterviewEvidence({ evidenceRoot: path.resolve(".e2e/spec40-fourth-memory"), evidenceId });
const cdp = process.env.SPEC40_MEMORY_BROWSER_CDP_ENDPOINT || "http://127.0.0.1:39285";
if (cdp !== "http://127.0.0.1:39285") throw new Error("Only the dedicated local browser is allowed");

export default {
  tests: "tests/spec40-memory/**/*.e2e.ts",
  workers: 1,
  launchTimeout: 120_000,
  timeout: 150_000,
  assertionTimeout: 30_000,
  cache: "off",
  output: ".e2e/spec40-fourth-memory/" + evidenceId,
  reporters: ["list", "junit", "markdown"],
  credentials: Object.fromEntries(Object.entries(fixture.users).map(([name, user]) => [name, { username: (user as { username: string }).username, password: (user as { password: string }).password }])),
  targets: [{
    name: "spec40-memory-cdp",
    engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai", connect: { cdpEndpoint: () => cdp } }),
    app: { url: "http://127.0.0.1:0", readyUrl: "http://127.0.0.1:{port}/login", environment: "staging",
      command: { executable: process.execPath, args: ["scripts/run-spec40-memory-browser-app.mjs", "{port}"],
        env: { SPEC40_MEMORY_BROWSER_FIXTURE_ID: fixtureId, SPEC40_MEMORY_BROWSER_EVIDENCE_ID: evidenceId, SPEC40_MEMORY_BROWSER_MANIFEST_SHA256: manifestSha256 },
        startupTimeout: 120_000, log: ".private/spec40/memory-browser/app-" + evidenceId + "-cdp.log" } },
  }],
} satisfies E2EConfig;
