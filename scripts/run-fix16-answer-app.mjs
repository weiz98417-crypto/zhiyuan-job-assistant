import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

const port = Number(process.argv[2]);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("A valid local port is required");
const fixture = JSON.parse(fs.readFileSync(".private/fix16/fixture.json", "utf8"));
const target = new URL(fixture.connectionString);
if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/" + fixture.databaseName || !/^fix16_answer_\d+_[a-f0-9]{8}$/.test(fixture.databaseName)) throw new Error("Refusing to start outside the FIX-16 fixture");
const preload = pathToFileURL(path.resolve("scripts/fixtures/fix16-model-provider.mjs")).href;
const environment = { ...process.env, DB_DRIVER: "postgres", DATABASE_URL: fixture.connectionString, JWT_SECRET: fixture.jwtSecret,
  DATA_DIR: path.join(fixture.directory, "data"), AGENT_RUNTIME_MODE: "worker_all", NEXT_TELEMETRY_DISABLED: "1",
  DEEPSEEK_API_KEY: "synthetic-fix16-provider", ZHIPU_API_KEY: "", MEMORY_SESSION_PROVIDER: "postgres",
  NODE_OPTIONS: "--import=" + preload, AGENT_WORKER_ID: "fix16-answer-worker", AGENT_WORKER_CONCURRENCY: "1", AGENT_WORKER_POLL_MS: "100" };
const children = [
  spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: fixture.appDirectory, env: environment, stdio: "inherit", windowsHide: true }),
  spawn(process.execPath, [path.join(fixture.directory, "worker.mjs")], { cwd: fixture.appDirectory, env: environment, stdio: "inherit", windowsHide: true }),
];
let stopping = false;
function stop() { if (stopping) return; stopping = true; for (const child of children) child.kill("SIGTERM"); }
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, stop);
for (const child of children) {
  child.on("error", (error) => { console.error(error.message); process.exitCode = 1; stop(); });
  child.on("exit", (code) => { if (!stopping) { process.exitCode = code || 1; stop(); } });
}
