import { afterEach, describe, expect, it, vi } from "vitest";
import { getDatabaseDriver, getPostgresPool } from "@/lib/postgres";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
  vi.unstubAllEnvs();
});

describe("PostgreSQL-only configuration", () => {
  it("selects PostgreSQL when the obsolete driver selector is omitted", () => {
    vi.stubEnv("DB_DRIVER", "");
    expect(getDatabaseDriver()).toBe("postgres");
  });

  it.each(["sqlite", "libsql", "turso", "postgre"])("rejects unsupported driver %s", (driver) => {
    vi.stubEnv("DB_DRIVER", driver);
    expect(() => getDatabaseDriver()).toThrow(/PostgreSQL/);
  });

  it("rejects missing PostgreSQL connection configuration", () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(() => getPostgresPool()).toThrow("DATABASE_URL");
  });

  it("reads safe bigint identifiers as numbers and refuses precision loss", async () => {
    fixture = await createPostgresFixture();
    const pool = getPostgresPool();
    expect((await pool.query("SELECT 42::bigint AS id, 9007199254740991::bigint AS largest")).rows[0]).toEqual({ id: 42, largest: Number.MAX_SAFE_INTEGER });
    await expect(pool.query("SELECT 9007199254740992::bigint AS id")).rejects.toThrow("supported numeric range");
    expect((await pool.query("SELECT 1::bigint AS id")).rows[0].id).toBe(1);
  });
});
