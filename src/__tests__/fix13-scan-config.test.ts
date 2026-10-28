import { afterEach, describe, expect, it, vi } from "vitest";
import { createScanStore } from "../../scripts/scan-worker.mjs";

afterEach(() => vi.unstubAllEnvs());

describe("FIX-13 PostgreSQL-only scanning", () => {
  it.each(["", "sqlite", "unknown"])("refuses driver %j instead of opening a local fallback database", (driver) => {
    expect(() => createScanStore({ driver, connectionString: "postgresql://fixture@127.0.0.1:1/unused" })).toThrow("DB_DRIVER=postgres");
  });

  it("requires an explicit PostgreSQL connection", () => {
    expect(() => createScanStore({ driver: "postgres", connectionString: "" })).toThrow("DATABASE_URL");
  });
});
