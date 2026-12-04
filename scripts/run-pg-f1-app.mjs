import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = path.join(root, ".private", "qa-pm-lifecycle-20261127", "pg-f1-fixture.json");
const runtimePath = path.join(root, ".private", "qa-pm-lifecycle-20261127", "runtime.env.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const database = new URL(fixture.connectionString);
if (database.hostname !== "127.0.0.1" || database.port !== "45441" || !database.pathname.startsWith("/qa_pg_f1_")) {
  throw new Error("Refusing to launch outside the dedicated PG-F1 fixture database.");
}
if (fixture.appOrigin !== "http://127.0.0.1:38086") throw new Error("PG-F1 origin mismatch.");

const target = process.argv[2];
let executable = process.execPath;
let args;
if (target === "web") {
  args = [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "--hostname", "127.0.0.1", "--port", "38086"];
} else if (target === "worker") {
  args = [path.join(root, "build", "agent-worker.mjs")];
} else {
  throw new Error("Usage: node scripts/run-pg-f1-app.mjs web|worker");
}

const env = {
  ...process.env,
  ...runtime,
  DATABASE_URL: fixture.connectionString,
  APP_ORIGIN: fixture.appOrigin,
  AGENT_ARTIFACT_DIR: path.join(root, ".private", "qa-pm-lifecycle-20261127", "pg-f1-artifacts"),
  AGENT_WORKER_ID: `pg-f1-${fixture.batch}`,
  NEXT_TELEMETRY_DISABLED: "1",
};
const child = spawn(executable, args, { cwd: root, env, windowsHide: true, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill("SIGTERM"));
child.on("error", () => { console.error("PG-F1 fixture process launch failed."); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code || 0; });
