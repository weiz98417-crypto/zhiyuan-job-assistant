import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const batch = new Date().toISOString().replace(/\D/g, "") + "_" + randomBytes(4).toString("hex");
const directory = path.resolve(".private/fix19", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) fs.cpSync(path.resolve(name), path.join(appDirectory, name), { recursive: true, filter: (source) => !source.includes(path.sep + "__tests__") });
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) if (fs.existsSync(name)) fs.copyFileSync(name, path.join(appDirectory, name));
fs.symlinkSync(path.resolve("node_modules"), path.join(appDirectory, "node_modules"), "junction");
const target = new URL("postgresql://fix01_fixture@127.0.0.1:45441/postgres");
const databaseName = "fix19_reports_" + batch;
const admin = new pg.Client({ connectionString: target.toString() });
await admin.connect();
try { await admin.query('CREATE DATABASE "' + databaseName + '"'); } finally { await admin.end(); }
target.pathname = "/" + databaseName;
const database = new pg.Client({ connectionString: target.toString() });
await database.connect();
try {
  await database.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  const user = { id: "fix19-" + batch, username: "fix19_" + batch, password: randomBytes(24).toString("base64url") };
  await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,'FIX19 synthetic fixture','member','active')", [user.id, user.username, await bcrypt.hash(user.password, 10)]);
  const statuses = ['evaluated','applied','responded','interview','offer','rejected','discarded','skip'];
  const applications = {};
  for (const [index,status] of statuses.entries()) {
    const row = (await database.query("INSERT INTO applications(user_id,num,date,company,role,status,notes) VALUES($1,$2,'2026-10-29',$3,$4,$5,$6) RETURNING id,num,status", [user.id,index+1,'FIX19 '+status,'EXACT_ROLE_'+status,status,status === 'interview' ? 'Legacy interview note retained verbatim' : ''])).rows[0];
    applications[status] = row;
  }
  const offer = (await database.query("INSERT INTO offers(user_id,company,role,application_id,monthly_salary,months_per_year) VALUES($1,'FIX19 offer','EXACT_ROLE_offer',$2,30,13) RETURNING id",[user.id,applications.offer.id])).rows[0];
  applications.missing = (await database.query("INSERT INTO applications(user_id,num,date,company,role,status) VALUES($1,9,'2026-10-29','FIX19 missing','EXACT_ROLE_missing','offer') RETURNING id,num,status",[user.id])).rows[0];
  const sourceFiles = ['src/app/tracker/page.tsx','src/app/compare/page.tsx','src/app/api/data/applications/route.ts','src/app/api/offers/route.ts','src/app/api/offers/[id]/route.ts','src/app/evaluate/reports/page.tsx','src/lib/data-repositories.ts','src/lib/application-workflow.ts','src/lib/application-status.ts','src/lib/application-validation.ts','src/lib/offer-persistence-verifier.ts','src/lib/server/jd-evaluation-persistence.ts','src/lib/server/application-entity-service.ts','src/lib/postgres-schema.sql','src/types/index.ts'];
  const sourceHashes = Object.fromEntries(sourceFiles.map((file) => [file, createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  fs.writeFileSync('.private/fix19/browser-fixture.json', JSON.stringify({ batch, directory, appDirectory, databaseName, connectionString: target.toString(), user, applications,offerId:Number(offer.id),sourceHashes,jwtSecret:randomBytes(48).toString('base64url') },null,2), { mode:0o600 });
  console.log('FIX19 isolated application fixture prepared: '+batch);
} finally { await database.end(); }
