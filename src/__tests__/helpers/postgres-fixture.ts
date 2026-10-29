import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool, types } from "pg";
import { vi } from "vitest";

export interface PostgresFixture {
  database: Pool;
  close(): Promise<void>;
}

export async function createPostgresFixture(): Promise<PostgresFixture> {
  const target = new URL(process.env.TEST_DATABASE_URL || "postgresql://fix01_fixture@127.0.0.1:45441/postgres");
  if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") {
    throw new Error("Tests require the dedicated local PostgreSQL fixture on 45441/postgres");
  }
  const admin = new Pool({ connectionString: target.toString(), max: 1 });
  const name = `pg_only_${randomUUID().replaceAll("-", "")}`;
  let database: Pool | undefined;
  let created = false;
  const previous = { driver: process.env.DB_DRIVER, url: process.env.DATABASE_URL };
  const dropDatabase = async () => {
    // pool.end() can resolve before PostgreSQL observes every socket closing.
    // Do not force-terminate a closing client: that can emit an uncaught 57P01.
    await vi.waitUntil(async () => Number((await admin.query("SELECT count(*) FROM pg_stat_activity WHERE datname=$1", [name])).rows[0].count) === 0,
      { timeout: 5_000, interval: 20 });
    await admin.query(`DROP DATABASE "${name}"`);
  };
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    target.pathname = `/${name}`;
    database = new Pool({ connectionString: target.toString(), max: 2, types: {
      getTypeParser(oid, format) {
        if (oid === 114 || oid === 3802) return (value: string) => value;
        if (oid === 20) return Number;
        return types.getTypeParser(oid, format);
      },
    } });
    await database.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
    process.env.DB_DRIVER = "postgres";
    process.env.DATABASE_URL = target.toString();
    const application = await import("@/lib/postgres");
    const capture = await import("@/lib/server/profile-capture-lifecycle");
    let closed = false;
    return {
      database,
      async close() {
        if (closed) return;
        closed = true;
        try {
          await capture.closeProfileCaptureScopePool();
          await application.closePostgresPool();
          await database!.end();
          await dropDatabase();
        } finally {
          await admin.end();
          if (previous.driver === undefined) delete process.env.DB_DRIVER;
          else process.env.DB_DRIVER = previous.driver;
          if (previous.url === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous.url;
        }
      },
    };
  } catch (error) {
    await database?.end();
    if (created) await dropDatabase();
    await admin.end();
    throw error;
  }
}
