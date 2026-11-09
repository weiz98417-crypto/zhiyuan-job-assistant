import fs from "fs";
import path from "path";
import { Pool, types, type PoolClient, type PoolConfig } from "pg";

const DEFAULT_SCHEMA_PATH = path.join(process.cwd(), "src", "lib", "postgres-schema.sql");
const DEFAULT_MAX_CONNECTIONS = 5;

let pool: Pool | null = null;

export type DatabaseDriver = "postgres";

export function getDatabaseDriver(): DatabaseDriver {
  const driver = (process.env.DB_DRIVER || "postgres").trim().toLowerCase();
  if (driver !== "postgres") throw new Error("Only PostgreSQL is supported. Set DB_DRIVER=postgres and DATABASE_URL.");
  return "postgres";
}

export function isPostgresConfigured(): boolean {
  return Boolean((process.env.DATABASE_URL || "").trim());
}

function getPoolConfig(): PoolConfig {
  const connectionString = (process.env.DATABASE_URL || "").trim();
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }

  return {
    connectionString,
    max: Number(process.env.POSTGRES_MAX_CONNECTIONS || DEFAULT_MAX_CONNECTIONS),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Server-side hard cap so a slow query cannot pin a pool slot forever
    // (ticket 12 Q2); query_timeout is the client-side backstop.
    options: `-c statement_timeout=${positivePostgresInteger(process.env.POSTGRES_STATEMENT_TIMEOUT_MS, 15_000)}`,
    query_timeout: positivePostgresInteger(process.env.POSTGRES_QUERY_TIMEOUT_MS, 20_000),
    types: {
      getTypeParser(oid, format) {
        if (oid === 20) return (value: string) => {
          const parsed = Number(value);
          if (!Number.isSafeInteger(parsed)) throw new Error("PostgreSQL integer exceeds the supported numeric range");
          return parsed;
        };
        return types.getTypeParser(oid, format);
      },
    },
  };
}

export function getPostgresPool(): Pool {
  getDatabaseDriver();
  if (!pool) {
    pool = new Pool(getPoolConfig());
  }
  return pool;
}

export function createPostgresPool(overrides: Partial<PoolConfig> = {}): Pool {
  getDatabaseDriver();
  return new Pool({ ...getPoolConfig(), ...overrides });
}

export async function withPoolClient<T>(owner: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const client = await owner.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
    reportSlowPostgresOperation("withPoolClient", startedAt);
  }
}

export async function getPostgresClient(): Promise<PoolClient> {
  return getPostgresPool().connect();
}

export async function closePostgresPool(): Promise<void> {
  const current = pool;
  pool = null;
  await current?.end();
}

export function getPostgresSchemaPath(): string {
  return process.env.POSTGRES_SCHEMA_PATH?.trim() || DEFAULT_SCHEMA_PATH;
}

export function loadPostgresSchema(schemaPath = getPostgresSchemaPath()): string {
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`PostgreSQL schema file not found: ${schemaPath}`);
  }
  return fs.readFileSync(schemaPath, "utf-8");
}

export async function checkPostgresHealth() {
  if (!isPostgresConfigured()) {
    return {
      ok: false,
      skipped: true,
      message: "DATABASE_URL is not configured",
    };
  }

  const client = await getPostgresClient();
  try {
    await client.query("SELECT 1 AS ok");
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    const vectorResult = await client.query("SELECT extname FROM pg_extension WHERE extname = 'vector'");
    return {
      ok: true,
      skipped: false,
      pgvector: Boolean(vectorResult.rowCount && vectorResult.rowCount > 0),
      schemaPath: getPostgresSchemaPath(),
    };
  } finally {
    client.release();
  }
}

export async function bootstrapPostgresSchema(schemaPath = getPostgresSchemaPath()) {
  const schema = loadPostgresSchema(schemaPath);
  const client = await getPostgresClient();
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    await client.query(schema);
  } finally {
    client.release();
  }
}

export async function withPostgresClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const client = await getPostgresClient();
  try {
    return await fn(client);
  } finally {
    client.release();
    reportSlowPostgresOperation("withPostgresClient", startedAt);
  }
}

function positivePostgresInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function reportSlowPostgresOperation(label: string, startedAt: number): void {
  const threshold = positivePostgresInteger(process.env.POSTGRES_SLOW_QUERY_MS, 2_000);
  const elapsedMs = Date.now() - startedAt;
  if (elapsedMs >= threshold) console.warn(`[postgres] slow operation ${label}: ${elapsedMs}ms`);
}
