import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "redis";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(root, ".private", "qa-pm-lifecycle-20261127");
const fixture = JSON.parse(fs.readFileSync(path.join(fixtureDir, "pg-f1-fixture.json"), "utf8"));
const qaCredentials = JSON.parse(fs.readFileSync(path.join(fixtureDir, "credentials.json"), "utf8"));
const database = new URL(fixture.connectionString);
if (database.hostname !== "127.0.0.1" || database.port !== "45441" || !database.pathname.startsWith("/qa_pg_f1_")) {
  throw new Error("Refusing to run PG-F1 browser tests outside the dedicated fixture database.");
}
if (fixture.appOrigin !== "http://127.0.0.1:38086") throw new Error("PG-F1 origin mismatch.");

const runtime = JSON.parse(fs.readFileSync(path.join(fixtureDir, "runtime.env.json"), "utf8"));
const skipAuthReset = process.argv.includes("--skip-auth-reset");
if (!skipAuthReset) {
  const redisUrl = new URL(runtime.REDIS_URL);
  if (redisUrl.hostname !== "127.0.0.1" || redisUrl.port !== "16379") {
    throw new Error("Refusing to reset auth limits outside the dedicated QA Redis.");
  }
  const redis = createClient({ url: runtime.REDIS_URL });
  await redis.connect();
  try {
    for (const pattern of ["auth:login:*", "auth:password-recovery:*", "auth:step-up:failure:*"]) {
      let cursor = "0";
      do {
        const reply = await redis.scan(cursor, { MATCH: pattern, COUNT: 100 });
        cursor = reply.cursor;
        if (reply.keys.length > 0) await redis.del(reply.keys);
      } while (cursor !== "0");
    }
  } finally {
    await redis.quit();
  }
}

const env = {
  ...process.env,
  E2E_BASE_URL: fixture.appOrigin,
  E2E_CDP_ENDPOINT: process.env.E2E_PG_F1_CDP_ENDPOINT ?? "http://127.0.0.1:39285",
  E2E_USER_ADMIN_USERNAME: qaCredentials.users.admin.username,
  E2E_USER_ADMIN_PASSWORD: qaCredentials.users.admin.password,
  E2E_USER_FRESH_USERNAME: qaCredentials.users.fresh.username,
  E2E_USER_FRESH_PASSWORD: qaCredentials.users.fresh.password,
  E2E_USER_PGF1_USERNAME: fixture.users.f1.username,
  E2E_USER_PGF1_PASSWORD: fixture.users.f1.password,
  E2E_USER_PGF0_USERNAME: fixture.users.f0.username,
  E2E_USER_PGF0_PASSWORD: fixture.users.f0.password,
  E2E_USER_PGF1R_USERNAME: fixture.users["f1-r"].username,
  E2E_USER_PGF1R_PASSWORD: fixture.users["f1-r"].password,
  E2E_USER_PGF1I_USERNAME: fixture.users["f1-i"].username,
  E2E_USER_PGF1I_PASSWORD: fixture.users["f1-i"].password,
  E2E_USER_AUTHADMIN_USERNAME: fixture.users["auth-admin"].username,
  E2E_USER_AUTHADMIN_PASSWORD: fixture.users["auth-admin"].password,
  E2E_USER_AUTHMEMBER_USERNAME: fixture.users["auth-member"].username,
  E2E_USER_AUTHMEMBER_PASSWORD: fixture.users["auth-member"].password,
  E2E_USER_AUTHPENDING_USERNAME: fixture.users["auth-pending"].username,
  E2E_USER_AUTHPENDING_PASSWORD: fixture.users["auth-pending"].password,
  E2E_USER_AUTHREJECTED_USERNAME: fixture.users["auth-rejected"].username,
  E2E_USER_AUTHREJECTED_PASSWORD: fixture.users["auth-rejected"].password,
  E2E_USER_AUTHDISABLED_USERNAME: fixture.users["auth-disabled"].username,
  E2E_USER_AUTHDISABLED_PASSWORD: fixture.users["auth-disabled"].password,
  E2E_USER_AUTHFORCED_USERNAME: fixture.users["auth-forced"].username,
  E2E_USER_AUTHFORCED_PASSWORD: fixture.users["auth-forced"].password,
  E2E_USER_AUTHRESET_USERNAME: fixture.users["auth-reset"].username,
  E2E_USER_AUTHRESET_PASSWORD: fixture.users["auth-reset"].password,
};
const filesArgument = process.argv.find((arg) => arg.startsWith("--files="))?.slice("--files=".length);
const forwardedArgs = process.argv.slice(2).filter((arg) => !arg.startsWith("--files=") && arg !== "--skip-auth-reset");
const testFiles = filesArgument
  ? filesArgument.split(",").map((file) => file.trim()).filter(Boolean)
  : ["tests/browser/pages/pg-f1-fixture.e2e.ts", "tests/browser/pages/nav-matrix.e2e.ts", "tests/browser/pages/pg-auth-matrix.e2e.ts"];
if (testFiles.length === 0 || testFiles.some((file) => !file.startsWith("tests/browser/"))) {
  throw new Error("Only tests/browser files may be selected.");
}
const args = [
  "exec", "--", "e2e", "run", "--config", "e2e.browser.config.ts", ...testFiles,
  "--workers", "1", "--retries", "0", ...forwardedArgs,
];
const result = spawnSync("npm", args, { cwd: root, env, stdio: "inherit", shell: true });
if (result.error) console.error(result.error.message);
if (result.signal) console.error(`PG-F1 browser test stopped by ${result.signal}`);
process.exit(result.status ?? 1);
