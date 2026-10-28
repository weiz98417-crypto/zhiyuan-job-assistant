import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const browser = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => browser.token ? { value: browser.token } : undefined }) }));

let fixture: PostgresFixture;
beforeAll(async () => { fixture = await createPostgresFixture(); }, 40_000);
afterAll(async () => { vi.unstubAllEnvs(); await fixture?.close(); });

describe("FIX-17 real cookie authentication at the session HTTP boundary", () => {
  it("distinguishes invalid credentials from a database readiness failure after a valid JWT", async () => {
    vi.stubEnv("JWT_SECRET", "fix17-synthetic-signing-key-with-more-than-32-characters");
    const { signToken } = await import("@/lib/auth");
    const route = await import("@/app/api/sessions/[id]/route");
    const id = "700";
    const invoke = (method: "GET" | "PATCH") => route[method](new Request("http://localhost/api/sessions/" + id, {
      method, ...(method === "PATCH" ? { body: JSON.stringify({ pinned: true }) } : {}),
    }), { params: Promise.resolve({ id }) });
    for (const token of ["", "invalid-fix17-cookie"]) {
      browser.token = token;
      expect((await invoke("GET")).status).toBe(401);
      expect((await invoke("PATCH")).status).toBe(401);
    }
    browser.token = await signToken({ id: randomUUID(), username: "fixture", role: "member", tokenVersion: 0 });
    vi.stubEnv("POSTGRES_SCHEMA_PATH", ".private/fix17/missing-synthetic-schema.sql");
    for (const method of ["GET", "PATCH"] as const) {
      const response = await invoke(method);
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ success: false, error: method === "GET" ? "无法读取对话，请稍后重试。" : "无法更新对话，请稍后重试。" });
      expect(JSON.stringify(body)).not.toMatch(/schema|\.private|PostgreSQL|DATABASE_URL/);
    }
  });
});
