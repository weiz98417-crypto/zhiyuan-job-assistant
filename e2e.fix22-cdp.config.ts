import fs from "node:fs";
import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

const fixture = JSON.parse(fs.readFileSync(path.resolve(".private/fix22/browser-fixture.json"), "utf8"));
const cdp = process.env.FIX22_CDP_ENDPOINT || "http://127.0.0.1:39285";
if (cdp !== "http://127.0.0.1:39285") throw new Error("Only the dedicated local browser is allowed");

export default {
  tests: "tests/fix22-browser-owner.e2e.ts",
  workers: 1,
  timeout: 180_000,
  launchTimeout: 120_000,
  assertionTimeout: 45_000,
  output: path.join(fixture.directory, "e2e"),
  reporters: ["list", "junit", "markdown"],
  credentials: {
    ownerA: { username: fixture.users.a.username, password: fixture.users.a.password },
    ownerB: { username: fixture.users.b.username, password: fixture.users.b.password },
  },
  targets: [{
    name: "fix22-browser-cdp",
    engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai", connect: { cdpEndpoint: () => cdp } }),
    app: {
      url: "http://127.0.0.1:0",
      readyUrl: "http://127.0.0.1:{port}/login",
      command: {
        executable: process.execPath,
        args: ["scripts/run-fix22-browser-app.mjs", "{port}"],
        cwd: path.resolve("."),
        startupTimeout: 120_000,
        log: path.join(fixture.directory, "app-cdp.log"),
      },
    },
  }],
} satisfies E2EConfig;
