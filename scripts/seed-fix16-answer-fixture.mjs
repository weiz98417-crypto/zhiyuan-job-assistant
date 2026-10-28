import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";
import { build } from "esbuild";

const target = new URL("postgresql://fix01_fixture@127.0.0.1:45441/postgres");
const batch = new Date().toISOString().replace(/[^0-9]/g, "") + "_" + randomBytes(4).toString("hex");
const directory = path.resolve(".private/fix16", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) {
  fs.cpSync(path.resolve(name), path.join(appDirectory, name), { recursive: true, filter: (source) => !source.includes(path.sep + "__tests__") });
}
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) {
  if (fs.existsSync(name)) fs.copyFileSync(name, path.join(appDirectory, name));
}
fs.symlinkSync(path.resolve("node_modules"), path.join(appDirectory, "node_modules"), "junction");
await build({ entryPoints: ["src/worker/agent-worker.ts"], outfile: path.join(directory, "worker.mjs"), bundle: true,
  platform: "node", format: "esm", target: "node20", packages: "external", tsconfig: "tsconfig.json", logLevel: "silent",
  banner: { js: 'import { createRequire as fixtureCreateRequire } from "node:module"; const require = fixtureCreateRequire(import.meta.url);' } });
const databaseName = "fix16_answer_" + batch;
const administrative = new pg.Client({ connectionString: target.toString() });
await administrative.connect();
try { await administrative.query('CREATE DATABASE "' + databaseName + '"'); } finally { await administrative.end(); }
target.pathname = "/" + databaseName;
const database = new pg.Client({ connectionString: target.toString() });
await database.connect();
try {
  await database.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  const user = { id: "fix16-" + batch, username: "fix16_" + batch, password: randomBytes(24).toString("base64url") };
  await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,'FIX-16 synthetic fixture','member','active')", [user.id, user.username, await bcrypt.hash(user.password, 10)]);
  await database.query("INSERT INTO cv_data(user_id,data_json) VALUES($1,$2)", [user.id, JSON.stringify({ activeVersion: "v1", versions: { v1: { id: "v1", label: "fixture", sections: [{ id: "summary", title: "个人概述", content: "FIX16_SAVED_RESUME：我协助 SQL 核对。" }] } } })]);
  const history = [{ role: "user", content: "核对历史答案", timestamp: "2026-10-01T00:00:00Z" },
    { role: "assistant", content: "<think>FIX16_HISTORY_PRIVATE</think>历史公开结论。\n```xml\n<think>literal code</think>\n```", timestamp: "2026-10-01T00:00:01Z" },
    { role: "assistant", content: '{"id":"old-call","name":"read_file","arguments":{"path":"FIX16_HISTORY_PARAMETERS"}}', timestamp: "2026-10-01T00:00:02Z" }];
  const session = await database.query("INSERT INTO sessions(user_id,title,messages_json) VALUES($1,'FIX-16 dirty legacy history',$2) RETURNING id", [user.id, JSON.stringify(history)]);
  const files = ["src/lib/agent/assistant-text-projection.ts", "src/lib/agent/loop/dsml-tool-calls.ts", "src/lib/agent/runtime/run-event-projection.ts"];
  const sourceHashes = Object.fromEntries(files.map((file) => [file, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
  fs.writeFileSync(".private/fix16/fixture.json", JSON.stringify({ batch, directory, appDirectory, databaseName, connectionString: target.toString(),
    user, sourceHashes, historySessionId: Number(session.rows[0].id), jwtSecret: randomBytes(48).toString("base64url") }, null, 2), { mode: 0o600 });
  console.log("FIX-16 isolated fixture prepared: " + batch);
} finally { await database.end(); }
