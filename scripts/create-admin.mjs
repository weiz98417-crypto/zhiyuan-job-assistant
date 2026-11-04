import "dotenv/config";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Pool } from "pg";

const [username, password, displayName] = process.argv.slice(2);
if (!username || !password || !displayName) throw new Error("Usage: node scripts/create-admin.mjs <username> <password> <displayName>");
if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required");
if (process.env.DB_DRIVER && process.env.DB_DRIVER.trim().toLowerCase() !== "postgres") throw new Error("Only PostgreSQL is supported");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000 });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("LOCK TABLE users IN EXCLUSIVE MODE");
  if ((await client.query("SELECT 1 FROM users WHERE role IN ('admin','superadmin')")).rowCount) throw new Error("A privileged account already exists; use the authenticated administration flow");
  const id = randomUUID();
  const passwordHash = await bcrypt.hash(password, 12);
  await client.query("INSERT INTO users(id, username, password_hash, display_name, role, status) VALUES($1,$2,$3,$4,'superadmin','active')", [id, username, passwordHash, displayName]);
  await client.query("COMMIT");
  console.log(`Superadmin created: ${username} (${id})`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
