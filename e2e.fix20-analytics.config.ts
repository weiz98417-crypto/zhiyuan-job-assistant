import fs from "node:fs";
import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";
const fixture = JSON.parse(fs.readFileSync(".private/fix20/browser-fixture.json", "utf8"));
export default {
  tests: "tests/fix20-analytics/**/*.e2e.ts", workers: 1, timeout: 240_000, launchTimeout: 120_000, assertionTimeout: 45_000,
  output: path.join(fixture.directory, "e2e"), reporters: ["list", "junit", "markdown"],
  credentials: { analyticsOwner: { username: fixture.user.username, password: fixture.user.password } },
  targets: [{ name: "fix20-isolated-chromium", engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai" }),
    app: { url: "http://127.0.0.1:0", readyUrl: "http://127.0.0.1:{port}/api/auth/login", command: { executable: process.execPath, args: ["scripts/run-fix20-analytics-app.mjs", "{port}"], startupTimeout: 120_000, log: path.join(fixture.directory, "app.log") } } }],
} satisfies E2EConfig;
