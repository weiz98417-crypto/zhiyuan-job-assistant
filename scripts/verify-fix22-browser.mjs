import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";

const require = createRequire(path.join(process.cwd(), "package.json"));
const pg = require("pg");
const { createClient } = require("redis");
const bcrypt = require("bcryptjs");
const fixture = JSON.parse(fs.readFileSync(path.resolve(".private/fix22/browser-fixture.json"), "utf8"));
if (fixture.redisUrl !== "redis://127.0.0.1:56342/0") throw new Error("Dedicated FIX22 Redis required");
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const checks = Object.entries(fixture.sourceHashes).map(([file, expected]) => ({
  file,
  currentMatches: digest(file) === expected,
  frozenMatches: digest(path.join(file.startsWith("src/") ? fixture.appDirectory : path.join(fixture.directory, "frozen-harness"), file)) === expected,
}));
const reportFile = path.join(fixture.directory, "e2e/report.json");
const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
const multiTab = JSON.parse(fs.readFileSync(path.join(fixture.directory, "multitab-readback.json"), "utf8"));
const database = new pg.Client({ connectionString: fixture.connectionString });
const redis = createClient({ url: fixture.redisUrl });
await database.connect();
await redis.connect();
try {
  const registration = (await database.query("SELECT display_name,password_hash,role,status FROM users WHERE username=$1", [`fix22new_${fixture.batch.slice(-8)}`])).rows;
  const registered = registration.length === 1 && registration[0].display_name === "👩‍💻 Élodie·张三" && registration[0].role === "member" && registration[0].status === "pending" && await bcrypt.compare(`Q7#${fixture.batch.slice(0, 9)}`, registration[0].password_hash);
  const cv = (await database.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.users.a.id])).rows;
  const canonicalCvUnchanged = cv.length === 1 && isDeepStrictEqual(cv[0].data_json, fixture.cv);
  const recovery = (await database.query("SELECT user_id,status FROM password_recovery_requests ORDER BY id")).rows;
  const recoveryOnlyKnownOwner = recovery.length === 1 && recovery[0].user_id === fixture.users.a.id && recovery[0].status === "pending";
  const hmac = value => createHmac("sha256", fixture.jwtSecret).update(value).digest("hex");
  const accountKey = `auth:password-recovery:account:${hmac(fixture.users.a.username.toLowerCase())}`;
  const counter = await redis.get(accountKey);
  const pttl = await redis.pTTL(accountKey);
  const realRecoveryCounter = counter === "1" && pttl > 0 && pttl <= 3_600_000;
  const accepted = checks.every(check => check.currentMatches && check.frozenMatches) && report.run.status === "passed" && report.run.exitCode === 0 && report.run.summary.passed === 5 && report.run.summary.failed === 0 && multiTab.accepted && registered && canonicalCvUnchanged && recoveryOnlyKnownOwner && realRecoveryCounter;
  const result = { batch: fixture.batch, accepted, productionTouched: false, sourceCount: checks.length, allSourcesMatch: checks.every(check => check.currentMatches && check.frozenMatches), reportHash: digest(reportFile), runId: report.run.id, summary: report.run.summary, checks, independentPostgres: { registered, canonicalCvUnchanged, recoveryOnlyKnownOwner }, independentRedis: { realRecoveryCounter, count: counter, pttl, completeHourWitness: false }, multitab: multiTab.scenarios };
  fs.writeFileSync(path.join(fixture.directory, "final-source-validation.json"), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.resolve(".private/fix22/browser-final-source-validation.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ batch: result.batch, accepted, sourceCount: result.sourceCount, allSourcesMatch: result.allSourcesMatch, summary: result.summary, independentPostgres: result.independentPostgres, independentRedis: result.independentRedis }, null, 2));
  if (!accepted) process.exitCode = 1;
} finally {
  await database.end();
  await redis.quit();
}
