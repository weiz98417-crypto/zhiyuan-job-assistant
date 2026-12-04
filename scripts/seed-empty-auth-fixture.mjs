import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

// Creates a NEW, empty database. It never drops, truncates, or reuses a database.
const root = path.resolve(import.meta.dirname, "..");
const privateDir = path.join(root, ".private", "qa-pm-lifecycle-20261127");
const runtimePath = path.join(privateDir, "runtime.env.json");
const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const source = new URL(runtime.DATABASE_URL);
if (source.hostname !== "127.0.0.1" || source.port !== "45441" || source.pathname !== "/qa_pm_lifecycle_20261127") {
  throw new Error("Refusing to seed outside the dedicated QA PostgreSQL instance.");
}

function argument(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
  return value || fallback;
}

const batch = argument("batch", new Date().toISOString().replace(/\D/g, "") + "_" + randomBytes(3).toString("hex"));
const port = argument("port", "38087");
if (!/^[a-z0-9_]+$/.test(batch)) throw new Error("Invalid empty-auth batch name.");
if (!/^3808[78]$/.test(port)) throw new Error("Empty-auth web port must be 38087 or 38088.");
const databaseName = `qa_pg_empty_auth_${batch}`;
if (databaseName.length > 63) throw new Error("Empty-auth database name is too long.");
const appOrigin = `http://127.0.0.1:${port}`;

const adminUrl = new URL(source.toString());
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  // CREATE DATABASE is intentionally not IF NOT EXISTS: an explicit rerun of the
  // same batch must fail rather than silently test a non-empty database.
  await admin.query(`CREATE DATABASE "${databaseName}"`);
} finally {
  await admin.end();
}

const target = new URL(source.toString());
target.pathname = `/${databaseName}`;
const db = new pg.Client({ connectionString: target.toString() });
await db.connect();
try {
  await db.query("BEGIN");
  await db.query(fs.readFileSync(path.join(root, "src", "lib", "postgres-schema.sql"), "utf8"));
  await db.query("COMMIT");
  const counts = await db.query("SELECT count(*)::int AS users FROM users");
  if (counts.rows[0].users !== 0) throw new Error("Empty-auth database is not empty.");
  const manifest = {
    manifestVersion: 1,
    batch,
    databaseName,
    connectionString: target.toString(),
    appOrigin,
    databasePort: 45441,
    counts: { users: 0 },
    sourceSchemaSha256: createHash("sha256")
      .update(fs.readFileSync(path.join(root, "src", "lib", "postgres-schema.sql"))).digest("hex"),
  };
  const privatePath = path.join(privateDir, `empty-auth-${batch}.json`);
  fs.writeFileSync(privatePath, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
  const publicPath = path.join(root, "docs", "testing", "full-browser", `empty-auth-${batch}.json`);
  const { connectionString: _privateConnectionString, ...publicManifest } = manifest;
  fs.writeFileSync(publicPath, JSON.stringify(publicManifest, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({ batch, databaseName, appOrigin, users: 0, privateManifest: privatePath, publicManifest: publicPath }, null, 2));
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await db.end();
}
