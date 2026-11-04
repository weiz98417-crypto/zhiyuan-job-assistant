import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import dotenv from "dotenv";

const port = Number(process.argv[2]);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("A valid local port is required");
const fixture = JSON.parse(fs.readFileSync(".private/fix14/fixture.json", "utf8"));
const target = new URL(fixture.connectionString);
if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/" + fixture.databaseName || !/^fix14_voice_\d+_[a-f0-9]{8}$/.test(fixture.databaseName)) {
  throw new Error("Refusing to start FIX-14 against another database");
}
const modelPath = path.resolve(process.env.FIX14_MODEL_ENV || ".private/spec40/server-model.env");
const saved = dotenv.parse(fs.readFileSync(modelPath));
const model = Object.fromEntries(Object.entries(saved).filter(([name]) => /^(?:MIMO_|DEEPSEEK_)/.test(name)));
if (!model.MIMO_API_KEY?.trim() || !model.DEEPSEEK_API_KEY?.trim()) throw new Error("Existing model configuration is required");
const environment = {
  ...process.env, ...model, DB_DRIVER: "postgres", DATABASE_URL: fixture.connectionString, JWT_SECRET: fixture.jwtSecret,
  DATA_DIR: path.join(fixture.directory, "data"), AGENT_RUNTIME_MODE: "worker_all", NEXT_TELEMETRY_DISABLED: "1",
  AGENT_WORKER_ID: "fix14-voice-worker", AGENT_WORKER_CONCURRENCY: "1", AGENT_WORKER_POLL_MS: "100",
  AGENT_WORKER_ATTEMPT_DEADLINE_MS: "240000",
};
fs.writeFileSync(path.join(fixture.directory, "runtime.json"), JSON.stringify({
  database: fixture.databaseName, sourceHashes: fixture.sourceHashes, workerHash: fixture.workerHash,
  realAsr: true, realAgentModel: true, modelConfiguration: "existing-server-configuration",
}, null, 2));
const children = [
  spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: fixture.appDirectory, env: environment, stdio: "inherit", windowsHide: true }),
  spawn(process.execPath, [path.join(fixture.directory, "worker.mjs")],
    { cwd: fixture.appDirectory, env: environment, stdio: "inherit", windowsHide: true }),
];
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
}
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, stop);
for (const child of children) {
  child.on("error", (error) => { console.error(error.message); process.exitCode = 1; stop(); });
  child.on("exit", (code) => { if (!stopping) { process.exitCode = code || 1; stop(); } });
}
