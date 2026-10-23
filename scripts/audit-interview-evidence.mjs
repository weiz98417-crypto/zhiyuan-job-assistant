import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Pool } from "pg";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(root, ".env.local") });
const args = process.argv.slice(2);
const ownerIndex = args.indexOf("--owner");
const outputIndex = args.indexOf("--output");
const ownerId = ownerIndex >= 0 ? args[ownerIndex + 1] : undefined;
const output = outputIndex >= 0 ? args[outputIndex + 1] : undefined;
let pool;
try {
  if (!ownerId || ownerId.startsWith("--") || !process.env.DATABASE_URL
    || outputIndex >= 0 && (!output || output.startsWith("--"))) {
    throw new Error("Usage: DATABASE_URL=<postgres> node scripts/audit-interview-evidence.mjs --owner <userId> [--output <new-file.json>]");
  }
  const bundled = await build({ absWorkingDir: root, entryPoints: ["src/lib/server/interview-evidence-audit.ts"],
    bundle: true, packages: "external", format: "cjs", platform: "node", write: false, logLevel: "silent" });
  const source = bundled.outputFiles[0].text;
  const filename = path.join(root, "scripts", ".interview-evidence-audit.cjs");
  const compiled = new Module(filename);
  compiled.filename = filename;
  compiled.require = createRequire(filename);
  compiled._compile(source, filename);
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000,
    options: "-c default_transaction_read_only=on -c statement_timeout=60000" });
  const report = { ...await compiled.exports.auditInterviewEvidence(pool, { userId: ownerId }),
    generatedAt: new Date().toISOString(), sourceSha256: createHash("sha256").update(source).digest("hex") };
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (output) {
    fs.writeFileSync(path.resolve(output), json, { encoding: "utf8", mode: 0o600, flag: "wx" });
    console.log(`Read-only audit saved: ${report.findings.length} findings`);
  } else process.stdout.write(json);
} catch (error) {
  console.error(error instanceof Error && error.message.startsWith("Usage:") ? error.message : "Interview audit failed; check owner, schema and read-only database access.");
  process.exitCode = 1;
} finally { await pool?.end(); }
