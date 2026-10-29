import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const batch = new Date().toISOString().replace(/\D/g, "") + "_" + randomBytes(4).toString("hex");
const directory = path.resolve(".private/fix18", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) fs.cpSync(path.resolve(name), path.join(appDirectory, name), { recursive: true, filter: (source) => !source.includes(path.sep + "__tests__") });
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) if (fs.existsSync(name)) fs.copyFileSync(name, path.join(appDirectory, name));
fs.symlinkSync(path.resolve("node_modules"), path.join(appDirectory, "node_modules"), "junction");
const target = new URL("postgresql://fix01_fixture@127.0.0.1:45441/postgres");
const databaseName = "fix18_reports_" + batch;
const admin = new pg.Client({ connectionString: target.toString() });
await admin.connect();
try { await admin.query('CREATE DATABASE "' + databaseName + '"'); } finally { await admin.end(); }
target.pathname = "/" + databaseName;
const database = new pg.Client({ connectionString: target.toString() });
await database.connect();
try {
  await database.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  const user = { id: "fix18-" + batch, username: "fix18_" + batch, password: randomBytes(24).toString("base64url") };
  await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,'FIX18 synthetic fixture','member','active')", [user.id, user.username, await bcrypt.hash(user.password, 10)]);
  for (const num of [601, 602, 603]) {
    const blocks = num === 603 ? {} : Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((key) => [key, key === "a" ? "EXACT_REPORT_BODY_" + num : { content: key === "b" ? "SQL 已记载，不会 Python" : key === "d" ? "24000–42000 元/月，中位 33000" : "FIX18 " + num + " block " + key, score: 4 }]));
    await database.query("INSERT INTO reports(user_id,report_num,date,company,role,archetype,overall_score,legitimacy,blocks_json,keywords_json) VALUES($1,$2,'2026-10-29','FIX18 Same Company',$3,'builder',4,'normal',$4,'[]')", [user.id, num, "FIX18 Role " + num, JSON.stringify(blocks)]);
  }
  const sourceFiles = ["src/app/evaluate/reports/page.tsx", "src/lib/report-content.ts", "src/lib/report-links.ts", "src/app/api/data/reports/[reportNum]/route.ts", "src/app/api/reports/[reportNum]/pdf/route.ts", "src/lib/server/report-pdf-service.ts", "src/lib/agent/tools/query/get-report-detail.ts"];
  const sourceHashes = Object.fromEntries(sourceFiles.map((file) => [file, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
  fs.writeFileSync(".private/fix18/browser-fixture.json", JSON.stringify({ batch, directory, appDirectory, databaseName, connectionString: target.toString(), user, sourceHashes, jwtSecret: randomBytes(48).toString("base64url") }, null, 2), { mode: 0o600 });
  console.log("FIX18 isolated report fixture prepared: " + batch);
} finally { await database.end(); }
