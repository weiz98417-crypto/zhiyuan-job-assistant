import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const batch = process.argv.find((arg) => arg.startsWith("--batch="))?.slice("--batch=".length);
const target = process.argv[2];
if (!batch || !/^[a-z0-9_]+$/.test(batch)) throw new Error("Usage: node scripts/run-empty-auth-app.mjs web --batch=<batch>");
if (target !== "web") throw new Error("Empty-auth runner starts the Web only; no worker is needed for authentication.");
const fixturePath = path.join(root, ".private", "qa-pm-lifecycle-20261127", `empty-auth-${batch}.json`);
const runtimePath = path.join(root, ".private", "qa-pm-lifecycle-20261127", "runtime.env.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const database = new URL(fixture.connectionString);
if (database.hostname !== "127.0.0.1" || database.port !== "45441" || database.pathname !== `/${fixture.databaseName}` || !fixture.databaseName.startsWith("qa_pg_empty_auth_")) {
  throw new Error("Refusing to launch outside the dedicated empty-auth database on port 45441.");
}
const origin = new URL(fixture.appOrigin);
if (origin.hostname !== "127.0.0.1" || !["38087", "38088"].includes(origin.port)) throw new Error("Empty-auth origin mismatch.");

const env = {
  ...process.env,
  ...runtime,
  DATABASE_URL: fixture.connectionString,
  APP_ORIGIN: fixture.appOrigin,
  AGENT_WORKER_ID: `empty-auth-${batch}`,
  NEXT_TELEMETRY_DISABLED: "1",
};
const child = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "--hostname", "127.0.0.1", "--port", origin.port], {
  cwd: root,
  env,
  windowsHide: true,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill("SIGTERM"));
child.on("error", () => { console.error("Empty-auth Web launch failed."); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
