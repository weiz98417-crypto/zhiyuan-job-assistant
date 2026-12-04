import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Each PG-AUTH-005 scenario gets a NEW empty database and a separately owned Web
// process. Existing databases are retained as evidence; no DROP/TRUNCATE occurs.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const privateDir = path.join(root, ".private", "qa-pm-lifecycle-20261127");
const qaCredentials = JSON.parse(fs.readFileSync(path.join(privateDir, "credentials.json"), "utf8"));
const forwarded = process.argv.slice(2);
const outputIndex = forwarded.indexOf("--output");
const output = path.resolve(root, outputIndex >= 0 ? forwarded[outputIndex + 1] : path.join(".private", "full-browser-20261130", `empty-auth-${Date.now()}`));
const modeArgument = forwarded.find((arg) => arg.startsWith("--mode="))?.slice("--mode=".length);
if (outputIndex >= 0 && !output) throw new Error("--output requires a directory.");
const extraArgs = forwarded.filter((_, index) => index !== outputIndex && index !== outputIndex + 1 && !forwarded[index].startsWith("--mode="));
const scenarios = modeArgument ? [modeArgument] : ["sequential", "concurrent"];
if (!scenarios.every((mode) => ["sequential", "concurrent"].includes(mode))) throw new Error("Usage: node scripts/run-empty-auth-browser.mjs [--mode=sequential|concurrent] [--output <new-dir>]");

async function waitForWeb(origin, child) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Empty-auth Web exited before becoming ready.");
    try {
      const response = await fetch(`${origin}/login`, { redirect: "manual", signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
    } catch {
      // Readiness polling only; no product state is changed.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Empty-auth Web readiness timed out.");
}

function stopOwnedProcess(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    // /T limits termination to this runner's process tree; no service name or
    // shared Chrome/PG/Redis process is targeted.
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    child.kill("SIGTERM");
  }
}

for (const [index, mode] of scenarios.entries()) {
  const batch = `browser_${new Date().toISOString().replace(/\D/g, "")}_${mode}_${index}`;
  const port = index === 0 ? "38087" : "38088";
  const seed = spawnSync(process.execPath, [path.join(root, "scripts", "seed-empty-auth-fixture.mjs"), `--batch=${batch}`, `--port=${port}`], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  if (seed.status !== 0) throw new Error(`Empty-auth seed failed for ${mode}; no browser tests ran.`);
  const manifestPath = path.join(privateDir, `empty-auth-${batch}.json`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const app = spawn(process.execPath, [path.join(root, "scripts", "run-empty-auth-app.mjs"), "web", `--batch=${batch}`], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  let status = 1;
  try {
    await waitForWeb(manifest.appOrigin, app);
    const env = {
      ...process.env,
      E2E_BASE_URL: manifest.appOrigin,
      E2E_CDP_ENDPOINT: process.env.E2E_EMPTY_AUTH_CDP_ENDPOINT ?? "http://127.0.0.1:39285",
      E2E_EMPTY_AUTH_MANIFEST: manifestPath,
      E2E_AUTH_EVIDENCE_DIR: path.join(output, mode, "evidence"),
      // e2e.browser.config.ts only enables its credential map when these two
      // aliases exist. PG-AUTH-005 itself uses generated disposable accounts.
      E2E_USER_ADMIN_USERNAME: qaCredentials.users.admin.username,
      E2E_USER_ADMIN_PASSWORD: qaCredentials.users.admin.password,
      E2E_USER_FRESH_USERNAME: qaCredentials.users.fresh.username,
      E2E_USER_FRESH_PASSWORD: qaCredentials.users.fresh.password,
    };
    const runDirectory = path.join(output, mode);
    fs.mkdirSync(runDirectory, { recursive: true });
    // e2e resolves projectRoot from the config directory. Keep this generated
    // config at the repository root so unrelated suites are not collected, then
    // delete only this owned file. It is runtime infrastructure, not a source edit.
    const configPath = path.join(root, `.auth-empty-${process.pid}-${mode}.config.ts`);
    fs.writeFileSync(configPath, `import base from './e2e.browser.config';\nexport default { ...base, tests: ["tests/browser/pages/auth-empty.e2e.ts"] };\n`, "utf8");
    let result;
    try {
      result = spawnSync("npm", [
        "exec", "--", "e2e", "run", "--config", configPath, "--grep", `PG-AUTH-005.*${mode}`,
        "--workers", "1", "--retries", "0", "--output", runDirectory, ...extraArgs,
      ], { cwd: root, env, stdio: "inherit", shell: true, windowsHide: true });
      status = result.status ?? 1;
    } finally {
      fs.rmSync(configPath, { force: true });
    }
  } finally {
    stopOwnedProcess(app);
  }
  if (status !== 0) process.exitCode = status;
}
if (!process.exitCode) console.log(JSON.stringify({ status: "passed", output, retainedDatabases: true }));
