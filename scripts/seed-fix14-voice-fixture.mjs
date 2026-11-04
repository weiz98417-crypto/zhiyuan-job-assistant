import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";
import { build } from "esbuild";

const target = new URL(process.env.FIX14_DATABASE_URL || "postgresql://fix01_fixture@127.0.0.1:45441/postgres");
if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") {
  throw new Error("FIX-14 requires the dedicated local PostgreSQL fixture on 45441/postgres");
}
const batch = new Date().toISOString().replace(/[^0-9]/g, "") + "_" + randomBytes(4).toString("hex");
const directory = path.resolve(".private/fix14", batch);
const appDirectory = path.join(directory, "app");
fs.mkdirSync(appDirectory, { recursive: true });
for (const name of ["src", "public", "lib", "modes", "skills"]) {
  fs.cpSync(path.resolve(name), path.join(appDirectory, name), {
    recursive: true, filter: (source) => !source.includes(path.sep + "__tests__"),
  });
}
for (const name of ["package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "AGENTS.md"]) {
  if (fs.existsSync(name)) fs.copyFileSync(name, path.join(appDirectory, name));
}
fs.symlinkSync(path.resolve("node_modules"), path.join(appDirectory, "node_modules"), "junction");
await build({
  entryPoints: ["src/worker/agent-worker.ts"], outfile: path.join(directory, "worker.mjs"),
  bundle: true, platform: "node", format: "esm", target: "node20", packages: "external",
  banner: { js: 'import { createRequire as fixtureCreateRequire } from "node:module"; const require = fixtureCreateRequire(import.meta.url);' },
  tsconfig: "tsconfig.json", logLevel: "silent",
});
const databaseName = "fix14_voice_" + batch;
const admin = new pg.Client({ connectionString: target.toString() });
await admin.connect();
try { await admin.query('CREATE DATABASE "' + databaseName + '"'); } finally { await admin.end(); }
target.pathname = "/" + databaseName;
const client = new pg.Client({ connectionString: target.toString() });
await client.connect();
try {
  await client.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  const user = { id: "fix14-" + batch, username: "fix14_" + batch, password: randomBytes(24).toString("base64url") };
  await client.query("INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1, $2, $3, $4, 'member', 'active')",
    [user.id, user.username, await bcrypt.hash(user.password, 10), "FIX-14 synthetic voice fixture"]);
  const sourceHashes = Object.fromEntries([
    "src/lib/voice/wav-encode.ts", "src/components/agent/assistant-ui/VoiceCoachBar.tsx",
  ].map((name) => [name, createHash("sha256").update(fs.readFileSync(name)).digest("hex")]));
  fs.writeFileSync(path.resolve(".private/fix14/fixture.json"), JSON.stringify({
    batch, directory, appDirectory, databaseName, connectionString: target.toString(), user, sourceHashes,
    jwtSecret: randomBytes(48).toString("base64url"),
    workerHash: createHash("sha256").update(fs.readFileSync(path.join(directory, "worker.mjs"))).digest("hex"),
  }, null, 2), { mode: 0o600 });
  console.log("FIX-14 isolated candidate prepared: " + batch);
} finally { await client.end(); }
