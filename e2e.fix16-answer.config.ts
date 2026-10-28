import fs from "node:fs";
import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

const fixture = JSON.parse(fs.readFileSync(".private/fix16/fixture.json", "utf8"));
const endpoint = process.env.FIX16_CDP_ENDPOINT;
export default {
  tests: "tests/fix16-answer/**/*.e2e.ts", workers: 1, timeout: 240_000, launchTimeout: 120_000,
  assertionTimeout: 45_000, output: path.join(fixture.directory, "e2e"), reporters: ["list", "junit", "markdown"],
  credentials: { answerOwner: { username: fixture.user.username, password: fixture.user.password } },
  targets: [{ name: "fix16-isolated-chromium", engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai",
    ...(endpoint ? { connect: { cdpEndpoint: () => endpoint } } : {}) }),
    app: { url: "http://127.0.0.1:0", readyUrl: "http://127.0.0.1:{port}/login", command: { executable: process.execPath,
      args: ["scripts/run-fix16-answer-app.mjs", "{port}"], startupTimeout: 120_000, log: path.join(fixture.directory, "app.log") } } }],
} satisfies E2EConfig;
