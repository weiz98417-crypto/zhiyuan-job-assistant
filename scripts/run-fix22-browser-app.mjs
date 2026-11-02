import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const port = Number(process.argv[2]);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Valid port required");
const fixture = JSON.parse(fs.readFileSync(path.resolve(".private/fix22/browser-fixture.json"), "utf8"));
const database = new URL(fixture.connectionString);
if (database.hostname !== "127.0.0.1" || database.port !== "45441" || database.pathname !== `/${fixture.databaseName}` || !/^fix22_browser_\d+_[a-f0-9]{8}$/.test(fixture.databaseName)) throw new Error("Refusing non-FIX22 browser fixture");
if (fixture.redisUrl !== "redis://127.0.0.1:56342/0") throw new Error("FIX22 requires the dedicated local security Redis");
const child = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: fixture.appDirectory, windowsHide: true, stdio: "inherit", env: { ...process.env, DB_DRIVER: "postgres", DATABASE_URL: fixture.connectionString, REDIS_URL: fixture.redisUrl, JWT_SECRET: fixture.jwtSecret, CSRF_SECRET: fixture.jwtSecret, AUTH_RATE_LIMIT_SECRET: fixture.jwtSecret, APP_ORIGIN: `http://127.0.0.1:${port}`, AUTH_COOKIE_SECURE: "false", DATA_DIR: path.join(fixture.directory, "data"), AGENT_RUNTIME_MODE: "worker_all", DEEPSEEK_API_KEY: "", MIMO_API_KEY: "", MEMORY_EMBEDDING_PROVIDER: "disabled", NEXT_TELEMETRY_DISABLED: "1" } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill("SIGTERM"));
child.on("error", error => { console.error(error.message); process.exitCode = 1; }); child.on("exit", code => { process.exitCode = code || 0; });
