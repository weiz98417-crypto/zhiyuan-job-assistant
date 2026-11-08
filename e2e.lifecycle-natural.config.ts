import fs from "node:fs";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

const fixture = JSON.parse(fs.readFileSync(".private/lifecycle-repair/credentials.json", "utf8"));
if (fixture.origin !== "http://127.0.0.1:38085") throw new Error("Requires the isolated local fixture");
const cdp = "http://127.0.0.1:39285";
export default {
  tests: "tests/lifecycle-positioning-repair.e2e.ts",
  output: ".private/lifecycle-natural/e2e",
  credentials: { member: { username: fixture.users.secondary.username, password: fixture.users.secondary.password } },
  targets: [{ name: "natural-local", engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai", connect: { cdpEndpoint: () => cdp } }), app: { url: fixture.origin } }],
} satisfies E2EConfig;
