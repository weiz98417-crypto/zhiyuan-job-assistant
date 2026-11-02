import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;
beforeAll(async () => {
  fixture = await createPostgresFixture();
  vi.stubEnv("REDIS_URL", "redis://127.0.0.1:56343/0");
  vi.stubEnv("AUTH_RATE_LIMIT_SECRET", "fix22-unavailable-synthetic-secret-long-enough");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(async () => {
  await (await import("@/lib/security/redis-client")).closeSecurityRedisClient();
  await fixture?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("FIX22 authentication HTTP fails closed when the Redis fixture is unavailable", () => {
  it("returns a bounded unavailable receipt without mutating credentials or creating recovery requests", async () => {
    const { POST } = await import("@/app/api/auth/password/recovery-request/route");
    const before = (await fixture.database.query("SELECT id,password_hash,token_version,status FROM users ORDER BY id")).rows;
    const response = await Promise.race([
      POST(new NextRequest("http://localhost/api/auth/password/recovery-request", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ account: "synthetic-unavailable" }) })),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 3_000)),
    ]);
    expect(response).not.toBeNull();
    expect(response?.status).toBe(503);
    expect(await response?.json()).toMatchObject({ code: "AUTH_SECURITY_UNAVAILABLE" });
    expect((await fixture.database.query("SELECT id,password_hash,token_version,status FROM users ORDER BY id")).rows).toEqual(before);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM password_recovery_requests")).rows[0].count).toBe(0);
  });
});
