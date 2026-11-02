import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { createClient } from "redis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

describe.skipIf(process.env.FIX22_REAL_TTL !== "1")("FIX22 real HTTP recovery expiry across a full Redis hour", () => {
  let fixture: PostgresFixture;
  let redis: ReturnType<typeof createClient>;
  let recovery: typeof import("@/app/api/auth/password/recovery-request/route").POST;
  let limiter: ReturnType<typeof import("@/lib/security/password-recovery-rate-limit").getPasswordRecoveryRateLimiter>;
  const id = "fix22-hour-" + randomUUID();
  const sourceIp = "192.0.2.224";
  const keys: string[] = [];
  const output = ".private/fix22/http-full-hour.json";
  const state: Record<string, unknown> = {};
  const save = () => writeFileSync(output, JSON.stringify(state, null, 2));

  beforeAll(async () => {
    const target = process.env.FIX22_REDIS_URL;
    if (target !== "redis://127.0.0.1:56342/0") throw new Error("Dedicated FIX22 Redis required");
    vi.stubEnv("REDIS_URL", target);
    vi.stubEnv("AUTH_RATE_LIMIT_SECRET", "synthetic-hour-secret-" + randomUUID());
    fixture = await createPostgresFixture();
    await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','Hour witness','active')", [id]);
    redis = createClient({ url: target, socket: { reconnectStrategy: false } });
    redis.on("error", () => undefined);
    await redis.connect();
    limiter = (await import("@/lib/security/password-recovery-rate-limit")).getPasswordRecoveryRateLimiter();
    keys.push(limiter.keyForTesting("account", id), limiter.keyForTesting("ip", sourceIp));
    recovery = (await import("@/app/api/auth/password/recovery-request/route")).POST;
  }, 40_000);

  afterAll(async () => {
    if (redis?.isOpen) {
      if (keys.length) await redis.del(keys);
      await redis.quit();
    }
    await (await import("@/lib/security/redis-client")).closeSecurityRedisClient();
    await fixture?.close();
    vi.unstubAllEnvs();
  });

  it("returns 429 until the real hour expires, then accepts a fresh request without changing credentials", async () => {
    state.status = "running";
    state.startedAt = new Date().toISOString();
    state.sourceHashes = Object.fromEntries(["src/app/api/auth/password/recovery-request/route.ts", "src/lib/security/password-recovery-rate-limit.ts", "src/lib/security/redis-client.ts"].map(file => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]));
    const credentials = async () => (await fixture.database.query("SELECT id,password_hash,token_version,status FROM users ORDER BY id")).rows;
    const before = await credentials();
    const snapshot = async () => ({ redisTime: await redis.sendCommand(["TIME"]), counters: await Promise.all(keys.map(async key => ({ count: await redis.get(key), pttl: await redis.pTTL(key) }))) });
    const invoke = async () => {
      const response = await recovery(new NextRequest("http://localhost/api/auth/password/recovery-request", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", "x-real-ip": sourceIp }, body: JSON.stringify({ account: id }) }));
      return { status: response.status, retryAfter: response.headers.get("retry-after"), body: await response.json() };
    };
    try {
      const initial = [];
      for (let index = 0; index < 4; index++) initial.push(await invoke());
      expect(initial.map(value => value.status)).toEqual([202, 202, 202, 429]);
      state.initial = initial;
      const first = await snapshot();
      state.initialStore = first;
      const remaining = Math.max(...first.counters.map(counter => counter.pttl));
      expect(remaining).toBeGreaterThan(3_590_000);
      const beforeAt = Date.now() + remaining - 2_000;
      const afterAt = Date.now() + remaining + 600;
      state.expectedAfter = new Date(afterAt).toISOString();
      save();
      while (Date.now() < beforeAt) {
        await new Promise(resolve => setTimeout(resolve, Math.min(30_000, Math.max(1, beforeAt - Date.now()))));
        state.lastObservedAt = new Date().toISOString();
        state.lastStore = await snapshot();
        save();
      }
      const limited = await invoke();
      expect(limited.status).toBe(429);
      expect(await credentials()).toEqual(before);
      state.beforeExpiry = { at: new Date().toISOString(), response: limited, store: await snapshot() };
      const pendingBefore = (await fixture.database.query("SELECT id,user_id,status FROM password_recovery_requests ORDER BY id")).rows;
      expect(pendingBefore).toHaveLength(1);
      save();
      await new Promise(resolve => setTimeout(resolve, Math.max(1, afterAt - Date.now())));
      const reopened = await invoke();
      expect(reopened.status).toBe(202);
      const fresh = await snapshot();
      expect(fresh.counters.every(counter => counter.count === "1" && counter.pttl > 3_590_000)).toBe(true);
      expect(await credentials()).toEqual(before);
      expect((await fixture.database.query("SELECT id,user_id,status FROM password_recovery_requests ORDER BY id")).rows).toEqual(pendingBefore);
      state.afterExpiry = { at: new Date().toISOString(), response: reopened, store: fresh };
      state.status = "passed";
      state.completedAt = new Date().toISOString();
      state.elapsedMs = Date.now() - new Date(String(state.startedAt)).getTime();
      save();
    } catch (error) {
      state.status = "failed";
      state.error = error instanceof Error ? error.message : "HTTP TTL witness failed";
      save();
      throw error;
    }
  }, 3_700_000);
});
