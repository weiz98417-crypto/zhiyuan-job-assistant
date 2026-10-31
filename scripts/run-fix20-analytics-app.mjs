import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
const port = Number(process.argv[2]);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("A valid local port is required");
const fixture = JSON.parse(fs.readFileSync(".private/fix20/browser-fixture.json", "utf8"));
const target = new URL(fixture.connectionString);
if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/" + fixture.databaseName || !/^fix20_analytics_\d+_[a-f0-9]{8}$/.test(fixture.databaseName)) throw new Error("Refusing to run outside the FIX20 fixture");
const child = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: fixture.appDirectory, windowsHide: true, stdio: "inherit", env: { ...process.env, NODE_OPTIONS: "", DB_DRIVER: "postgres", DATABASE_URL: fixture.connectionString, JWT_SECRET: fixture.jwtSecret, DATA_DIR: path.join(fixture.directory, "data"), AGENT_RUNTIME_MODE: "worker_all", NEXT_TELEMETRY_DISABLED: "1", DEEPSEEK_API_KEY: "", ZHIPU_API_KEY: "" },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill("SIGTERM"));
child.on("exit", (code) => { process.exitCode = code || 0; });
