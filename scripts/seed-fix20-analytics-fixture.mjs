import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const batch = new Date().toISOString().replace(/\D/g, "") + "_" + randomBytes(4).toString("hex");
const directory = path.resolve(".private/fix20", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) fs.cpSync(path.resolve(name), path.join(appDirectory, name), { recursive: true, filter: (source) => !source.includes(path.sep + "__tests__") });
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) if (fs.existsSync(name)) fs.copyFileSync(name, path.join(appDirectory, name));
fs.symlinkSync(path.resolve("node_modules"), path.join(appDirectory, "node_modules"), "junction");
const target = new URL("postgresql://fix01_fixture@127.0.0.1:45441/postgres");
const databaseName = "fix20_analytics_" + batch;
const admin = new pg.Client({ connectionString: target.toString() });
await admin.connect();
try { await admin.query('CREATE DATABASE "' + databaseName + '"'); } finally { await admin.end(); }
target.pathname = "/" + databaseName;
const database = new pg.Client({ connectionString: target.toString() });
await database.connect();
try {
  await database.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  const user = { id: "fix20-" + batch, username: "fix20_" + batch, password: randomBytes(24).toString("base64url") };
  const now = new Date(), today = now.toISOString(), old = new Date(now.getTime() - 70 * 86400000).toISOString();
  await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,'FIX20 synthetic fixture','admin','active')", [user.id, user.username, await bcrypt.hash(user.password, 10)]);
  const applications = {};
  for (const [index, status] of ['evaluated','applied','responded','interview','offer','rejected','discarded','skip'].entries()) {
    applications[status] = (await database.query("INSERT INTO applications(user_id,num,date,company,role,status) VALUES($1,$2,$3,$4,'PM',$5) RETURNING id", [user.id, index + 1, today, 'FIX20 ' + status, status])).rows[0];
  }
  const historic = (await database.query("INSERT INTO applications(user_id,num,date,company,role,status) VALUES($1,9,$2,'FIX20 old','PM','offer') RETURNING id", [user.id, old])).rows[0];
  await database.query("INSERT INTO application_events(user_id,application_id,event_type,to_status,source,created_at) VALUES($1,$2,'status_changed','applied','fixture',$3),($1,$2,'status_changed','offer','fixture',$3),($1,$4,'note','offer','fixture',$3)", [user.id, historic.id, today, applications.rejected.id]);
  await database.query("INSERT INTO application_interviews(user_id,application_id,round,scheduled_at) VALUES($1,$2,1,$3)", [user.id, historic.id, today]);
  const sourceFiles = ['src/app/analytics/page.tsx','src/app/admin/insights/page.tsx','src/app/api/analytics/route.ts','src/app/api/analytics/weekly-report/route.ts','src/app/api/admin/insights/route.ts','src/lib/analytics-snapshot.ts','src/lib/server/analytics-service.ts','src/lib/team-insights.ts','src/lib/analytics.ts','src/lib/application-status.ts','src/lib/server/rejection-parsing.ts','src/lib/rejection-fact-identity.ts','src/lib/agent/tools/action/log-rejection-notice.ts','src/lib/memory/admission.ts'];
  const sourceHashes = Object.fromEntries(sourceFiles.map((file) => [file, createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  fs.writeFileSync('.private/fix20/browser-fixture.json', JSON.stringify({ batch, directory, appDirectory, databaseName, connectionString: target.toString(), user, applications, historic, sourceHashes, jwtSecret: randomBytes(48).toString('base64url') }, null, 2), { mode: 0o600 });
  console.log('FIX20 isolated analytics fixture prepared: ' + batch);
} finally { await database.end(); }
