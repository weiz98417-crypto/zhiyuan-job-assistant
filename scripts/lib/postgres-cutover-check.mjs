import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

export function scanRuntimeSqliteImports(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const scanRoots = options.scanRoots || ["src/app", "src/lib", "lib", "scripts"].map((directory) => path.join(rootDir, directory));
  const hits = [];
  function visit(directory) {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!["node_modules", "__tests__"].includes(entry.name)) visit(file);
        continue;
      }
      if (!/\.(?:ts|tsx|mjs|js)$/.test(entry.name)) continue;
      const content = fs.readFileSync(file, "utf8");
      const runtime = content.replace(/^import\s+type\s+[^;]+;/gm, "");
      const reasons = [];
      if (/(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)["'](?:better-sqlite3|sqlite3|node:sqlite|@libsql\/client(?:\/[^"']*)?|[^"']*server-db)["']/.test(runtime)) reasons.push("legacy-storage-import");
      if (/\bgetDb\s*\(/.test(runtime)) reasons.push("legacy-storage-call");
      if (reasons.length) hits.push({ file: path.relative(rootDir, file).replaceAll("\\", "/"), hits: reasons, allowed: false, reason: "Removed storage driver is reachable from runtime code" });
    }
  }
  for (const root of scanRoots) visit(root);
  return hits.sort((left, right) => left.file.localeCompare(right.file));
}

export async function runPostgresCutoverCheck(options = {}) {
  const driver = (options.driver || process.env.DB_DRIVER || "postgres").trim().toLowerCase();
  const databaseUrl = options.databaseUrl || process.env.DATABASE_URL;
  const sqliteImports = scanRuntimeSqliteImports(options);
  const gates = [
    { name: "postgres_driver", ok: driver === "postgres", message: "PostgreSQL is the only supported driver" },
    { name: "runtime_storage_imports", ok: sqliteImports.length === 0, message: `${sqliteImports.length} removed storage path(s)` },
    { name: "postgres_configuration", ok: Boolean(databaseUrl?.trim()), message: "DATABASE_URL is required" },
  ];
  if (databaseUrl?.trim() && driver === "postgres") {
    const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 10_000 });
    try {
      await pool.query("SELECT 1");
      const result = await pool.query("SELECT extname FROM pg_extension WHERE extname='vector'");
      gates.push({ name: "postgres_health", ok: true, message: "PostgreSQL connection ready" });
      gates.push({ name: "pgvector", ok: result.rowCount === 1, message: "pgvector must be installed" });
    } catch {
      gates.push({ name: "postgres_health", ok: false, message: "PostgreSQL connection check failed" });
    } finally {
      await pool.end();
    }
  }
  return { ok: gates.every((gate) => gate.ok), driver, gates, sqliteImports };
}

export function formatCutoverReport(report) {
  return ["PostgreSQL runtime verification", ...report.gates.map((gate) => `${gate.ok ? "PASS" : "FAIL"} ${gate.name}: ${gate.message}`), ...report.sqliteImports.map((hit) => `FAIL ${hit.file}: ${hit.reason}`)].join("\n");
}
