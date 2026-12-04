import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(root, ".private", "qa-pm-lifecycle-20261127");
const runtimePath = path.join(fixtureDir, "runtime.env.json");
const credentialsPath = path.join(fixtureDir, "credentials.json");
const env = { ...process.env };

if (!env.E2E_USER_ADMIN_USERNAME || !env.E2E_USER_FRESH_USERNAME) {
  if (!fs.existsSync(runtimePath) || !fs.existsSync(credentialsPath)) {
    throw new Error("QA credentials are required: set E2E_USER_* or provide the dedicated local fixture.");
  }
  const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
  const fixture = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
  const database = new URL(runtime.DATABASE_URL);
  if (database.hostname !== "127.0.0.1" || database.port !== "45441" || database.pathname !== "/qa_pm_lifecycle_20261127") {
    throw new Error("Refusing to run browser smoke outside the dedicated QA database.");
  }
  if (runtime.APP_ORIGIN !== "http://127.0.0.1:38085") {
    throw new Error("Dedicated QA origin mismatch.");
  }
  Object.assign(env, runtime);
  env.E2E_BASE_URL ??= runtime.APP_ORIGIN;
  env.E2E_CDP_ENDPOINT ??= "http://127.0.0.1:39285";
  env.E2E_USER_ADMIN_USERNAME = fixture.users.admin.username;
  env.E2E_USER_ADMIN_PASSWORD = fixture.users.admin.password;
  env.E2E_USER_FRESH_USERNAME = fixture.users.fresh.username;
  env.E2E_USER_FRESH_PASSWORD = fixture.users.fresh.password;
}

const args = [
  "exec", "--", "e2e", "run", "--config", "e2e.browser.config.ts", "tests/browser/smoke",
  "--workers", "1", "--retries", "0", ...process.argv.slice(2),
];
const result = spawnSync("npm", args, { cwd: root, env, stdio: "inherit", shell: true });
if (result.error) console.error(result.error.message);
if (result.signal) console.error(`Browser smoke stopped by ${result.signal}`);
process.exit(result.status ?? 1);
