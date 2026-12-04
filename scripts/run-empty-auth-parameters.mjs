import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "redis";

// Runs only disposable PG-F1 authentication scenarios, serially, with a fresh
// auth-limit namespace before EACH file. It never mutates fixture rows itself.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(root, ".private", "qa-pm-lifecycle-20261127");
const fixture = JSON.parse(fs.readFileSync(path.join(fixtureDir, "pg-f1-fixture.json"), "utf8"));
const qaCredentials = JSON.parse(fs.readFileSync(path.join(fixtureDir, "credentials.json"), "utf8"));
const runtime = JSON.parse(fs.readFileSync(path.join(fixtureDir, "runtime.env.json"), "utf8"));
const database = new URL(fixture.connectionString);
if (database.hostname !== "127.0.0.1" || database.port !== "45441" || !database.pathname.startsWith("/qa_pg_f1_")) {
  throw new Error("Refusing to run authentication parameters outside the PG-F1 database on port 45441.");
}
if (fixture.appOrigin !== "http://127.0.0.1:38086") throw new Error("PG-F1 origin mismatch.");
const redisUrl = new URL(runtime.REDIS_URL);
if (redisUrl.hostname !== "127.0.0.1" || redisUrl.port !== "16379") throw new Error("Refusing to reset limits outside the dedicated QA Redis.");

const forwarded = process.argv.slice(2);
const outputIndex = forwarded.indexOf("--output");
const output = path.resolve(root, outputIndex >= 0 ? forwarded[outputIndex + 1] : path.join(".private", "full-browser-20261130", `auth-parameters-${Date.now()}`));
if (outputIndex >= 0 && !output) throw new Error("--output requires a directory.");
const only = forwarded.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const extraArgs = forwarded.filter((arg, index) => index !== outputIndex && index !== outputIndex + 1 && !arg.startsWith("--only="));
const allSuites = [
  "tests/browser/pages/auth-parameters.e2e.ts",
  "tests/browser/pages/auth-rate-limit.e2e.ts",
  "tests/browser/pages/auth-session-lifecycle.e2e.ts",
];
const suites = only ? allSuites.filter((file) => file.includes(only)) : allSuites;
if (suites.length === 0) throw new Error("No authentication suite matched --only.");
const redis = createClient({ url: runtime.REDIS_URL });
await redis.connect();
try {
  for (const file of suites) {
    for (const pattern of ["auth:login:*", "auth:password-recovery:*", "auth:step-up:failure:*"]) {
      let cursor = "0";
      do {
        const reply = await redis.scan(cursor, { MATCH: pattern, COUNT: 100 });
        cursor = reply.cursor;
        if (reply.keys.length > 0) await redis.del(reply.keys);
      } while (cursor !== "0");
    }
    const name = path.basename(file, ".e2e.ts");
    const runDirectory = path.join(output, name);
    fs.mkdirSync(runDirectory, { recursive: true });
    // Generated at the root because e2e anchors projectRoot to the config's
    // directory; removed in finally so no shared config is changed.
    const configPath = path.join(root, `.auth-parameters-${process.pid}-${name}.config.ts`);
    fs.writeFileSync(configPath, `import base from './e2e.browser.config';\nexport default { ...base, tests: [${JSON.stringify(file)}] };\n`, "utf8");
    const env = {
      ...process.env,
      E2E_BASE_URL: fixture.appOrigin,
      E2E_CDP_ENDPOINT: "http://127.0.0.1:39285",
      E2E_PG_F1_MANIFEST: path.join(fixtureDir, "pg-f1-fixture.json"),
      E2E_AUTH_EVIDENCE_DIR: path.join(output, name, "evidence"),
      E2E_USER_ADMIN_USERNAME: qaCredentials.users.admin.username,
      E2E_USER_ADMIN_PASSWORD: qaCredentials.users.admin.password,
      E2E_USER_FRESH_USERNAME: qaCredentials.users.fresh.username,
      E2E_USER_FRESH_PASSWORD: qaCredentials.users.fresh.password,
      E2E_USER_AUTHADMIN_USERNAME: fixture.users["auth-admin"].username,
      E2E_USER_AUTHADMIN_PASSWORD: fixture.users["auth-admin"].password,
      E2E_USER_AUTHMEMBER_USERNAME: fixture.users["auth-member"].username,
      E2E_USER_AUTHMEMBER_PASSWORD: fixture.users["auth-member"].password,
      E2E_USER_AUTHPENDING_USERNAME: fixture.users["auth-pending"].username,
      E2E_USER_AUTHPENDING_PASSWORD: fixture.users["auth-pending"].password,
      E2E_USER_AUTHRESET_USERNAME: fixture.users["auth-reset"].username,
      E2E_USER_AUTHRESET_PASSWORD: fixture.users["auth-reset"].password,
    };
    let result;
    try {
      result = spawnSync("npm", [
        "exec", "--", "e2e", "run", "--config", configPath,
        "--workers", "1", "--retries", "0", "--output", runDirectory, ...extraArgs,
      ], { cwd: root, env, stdio: "inherit", shell: true, windowsHide: true });
      if (result.status !== 0) process.exitCode = result.status ?? 1;
    } finally {
      fs.rmSync(configPath, { force: true });
    }
  }
} finally {
  await redis.quit();
}
if (!process.exitCode) console.log(JSON.stringify({ status: "passed", output, suites: suites.length }));
