import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const batch = new Date().toISOString().replace(/\D/g, "") + "_" + randomBytes(4).toString("hex");
const directory = path.resolve(".private/fix17", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) fs.cpSync(path.resolve(name), path.join(appDirectory, name), { recursive: true, filter: (source) => !source.includes(path.sep + "__tests__") });
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) {
  if (fs.existsSync(name)) fs.copyFileSync(name, path.join(appDirectory, name));
}
fs.symlinkSync(path.resolve("node_modules"), path.join(appDirectory, "node_modules"), "junction");
const target = new URL("postgresql://fix01_fixture@127.0.0.1:45441/postgres");
const databaseName = "fix17_sessions_" + batch;
const admin = new pg.Client({ connectionString: target.toString() });
await admin.connect();
try { await admin.query('CREATE DATABASE "' + databaseName + '"'); } finally { await admin.end(); }
target.pathname = "/" + databaseName;
const database = new pg.Client({ connectionString: target.toString() });
await database.connect();
try {
  await database.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  const user = { id: "fix17-" + batch, username: "fix17_" + batch, password: randomBytes(24).toString("base64url") };
  await database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES($1,$2,$3,'FIX17 synthetic fixture','member','active')", [user.id, user.username, await bcrypt.hash(user.password, 10)]);
  const sessions = [];
  for (const title of ["FIX17 Conversation A", "FIX17 Conversation B"]) {
    const result = await database.query("INSERT INTO sessions(user_id,title,messages_json) VALUES($1,$2,$3) RETURNING id", [user.id, title, JSON.stringify([{ role: "user", content: title + " original body", timestamp: new Date().toISOString() }])]);
    sessions.push({ id: Number(result.rows[0].id), title });
  }
  const sourceFiles = ["src/lib/server/session-metadata.ts", "src/lib/agent/sessions.ts", "src/lib/agent/session-drafts.ts", "src/lib/agent/agent-session-url.ts", "src/lib/db.ts", "src/components/agent/AgentChat.tsx", "src/components/agent/SessionList.tsx", "src/components/agent/use-agent-conversation.tsx"];
  const sourceHashes = Object.fromEntries(sourceFiles.map((file) => [file, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
  fs.writeFileSync(path.join(directory, "draft.pdf"), "%PDF-fixture-FIX17-A");
  fs.writeFileSync(".private/fix17/browser-fixture.json", JSON.stringify({ batch, directory, appDirectory, databaseName, connectionString: target.toString(), user, sessions, sourceHashes, jwtSecret: randomBytes(48).toString("base64url") }, null, 2), { mode: 0o600 });
  console.log("FIX17 isolated session fixture prepared: " + batch);
} finally { await database.end(); }
