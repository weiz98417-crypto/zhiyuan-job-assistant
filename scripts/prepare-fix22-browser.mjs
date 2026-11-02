import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(path.join(process.cwd(), "package.json"));
const bcrypt = require("bcryptjs");
const pg = require("pg");

const root = process.cwd();
const batch = `${new Date().toISOString().replace(/\D/g, "")}_${randomBytes(4).toString("hex")}`;
const directory = path.resolve(".private/fix22/browser", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) fs.cpSync(path.join(root, name), path.join(appDirectory, name), { recursive: true, filter: source => !source.includes(`${path.sep}__tests__`) });
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) if (fs.existsSync(path.join(root, name))) fs.copyFileSync(path.join(root, name), path.join(appDirectory, name));
fs.symlinkSync(path.join(root, "node_modules"), path.join(appDirectory, "node_modules"), "junction");

const adminUrl = new URL("postgresql://fix01_fixture@127.0.0.1:45441/postgres");
const databaseName = `fix22_browser_${batch}`;
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect(); try { await admin.query(`CREATE DATABASE "${databaseName}"`); } finally { await admin.end(); }
const databaseUrl = new URL(adminUrl.toString()); databaseUrl.pathname = `/${databaseName}`;
const database = new pg.Client({ connectionString: databaseUrl.toString() }); await database.connect();
const password = randomBytes(24).toString("base64url");
const users = { a: { id: `fix22-browser-A-${batch}`, username: `fix22ownerA_${batch.slice(-8)}`, displayName: "FIX22 浏览器账号 A" }, b: { id: `fix22-browser-B-${batch}`, username: `fix22ownerB_${batch.slice(-8)}`, displayName: "FIX22 浏览器账号 B" } };
const cv = { activeVersion: "v1", versions: { v1: { id: "v1", label: "FIX22 synthetic CV", createdAt: "2026-11-02T00:00:00.000Z", source: "manual", sections: [{ id: "summary", title: "个人概述", content: "FIX22_OWNER_A_CANONICAL_CV" }] } } };
const productFiles = fs.readdirSync(path.join(root, "src"), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && !entry.parentPath.split(path.sep).includes("__tests__"))
  .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"));
const harnessFiles = ["scripts/prepare-fix22-browser.mjs", "scripts/run-fix22-browser-app.mjs", "tests/helpers/fix22-multitab.mjs", "tests/fix22-browser-owner.e2e.ts", "e2e.fix22.config.ts"];
const sourceHashes = Object.fromEntries(productFiles.concat(harnessFiles).map(file => [file, createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex")]));
for (const file of harnessFiles) {
  const target = path.join(directory, "frozen-harness", file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, file), target);
}
try {
  await database.query(fs.readFileSync(path.join(root, "src/lib/postgres-schema.sql"), "utf8"));
  for (const user of [users.a, users.b]) await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,$4,'member','active')", [user.id, user.username, await bcrypt.hash(password, 10), user.displayName]);
  await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,'FIX22 fixture admin','superadmin','active')", [`fix22-browser-admin-${batch}`, `fix22admin_${batch.slice(-8)}`, await bcrypt.hash(randomBytes(24).toString("base64url"), 10)]);
  await database.query("INSERT INTO cv_data(user_id,data_json,write_revision) VALUES($1,$2,'fix22-browser-revision')", [users.a.id, JSON.stringify(cv)]);
  const fixture = { batch, directory, appDirectory, databaseName, connectionString: databaseUrl.toString(), redisUrl: "redis://127.0.0.1:56342/0", jwtSecret: randomBytes(48).toString("base64url"), users: { a: { ...users.a, password }, b: { ...users.b, password } }, cv, sourceHashes };
  fs.writeFileSync(path.join(directory, "fixture.json"), JSON.stringify(fixture, null, 2), { mode: 0o600 }); fs.writeFileSync(path.resolve(".private/fix22/browser-fixture.json"), JSON.stringify(fixture, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ batch, directory, databaseName }, null, 2));
} finally { await database.end(); }
