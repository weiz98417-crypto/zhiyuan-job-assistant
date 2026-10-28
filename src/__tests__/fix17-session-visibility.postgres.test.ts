import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const authentication = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: authentication.getCurrentUser }));

let fixture: PostgresFixture;
const ownerId = "fix17-" + randomUUID();
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-17','active')", [ownerId]);
}, 40_000);
afterAll(async () => { await fixture?.close(); });

describe("FIX-17 session visibility through the PostgreSQL HTTP boundary", () => {
  it("returns 404 for a hidden conversation before attempting durable memory access", async () => {
    authentication.getCurrentUser.mockResolvedValue({ userId: ownerId });
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const id = await repositories.sessions.create({ title: "hidden conversation" }, ownerId);
    await repositories.sessions.update(id, ownerId, { deleted: true });
    const { GET } = await import("@/app/api/sessions/[id]/route");
    const response = await GET(new Request("http://localhost/api/sessions/" + id), { params: Promise.resolve({ id: String(id) }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ success: false, error: "Session not found" });
    const { readSessionRowsWithDurableMessages } = await import("@/lib/agent/runtime/session-api-readback");
    const hidden = await repositories.sessions.get(id, ownerId);
    expect(await readSessionRowsWithDurableMessages([hidden!], ownerId)).toEqual([]);
  });

  it.each(["NaN", "0", "-1", "1.2", "1e2", "9007199254740992"])("rejects malformed id %s at both detail boundaries", async (id) => {
    authentication.getCurrentUser.mockResolvedValue({ userId: ownerId });
    const route = await import("@/app/api/sessions/[id]/route");
    const params = { params: Promise.resolve({ id }) };
    const read = await route.GET(new Request("http://localhost/api/sessions/" + id), params);
    const patch = await route.PATCH(new Request("http://localhost/api/sessions/" + id, { method: "PATCH", body: JSON.stringify({ pinned: true }) }), params);
    expect(read.status).toBe(400);
    expect(patch.status).toBe(400);
  });

  it.each(["hidden", "missing", "foreign"])("refuses metadata writes to a %s conversation with 404", async (scenario) => {
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const id = await repositories.sessions.create({ title: "unchanged" }, ownerId);
    if (scenario === "hidden") await repositories.sessions.update(id, ownerId, { deleted: true });
    authentication.getCurrentUser.mockResolvedValue({ userId: scenario === "foreign" ? "foreign-owner" : ownerId });
    const targetId = scenario === "missing" ? 9_000_000 : id;
    const { PATCH } = await import("@/app/api/sessions/[id]/route");
    const response = await PATCH(new Request("http://localhost/api/sessions/" + targetId, {
      method: "PATCH", body: JSON.stringify({ title: "forbidden", pinned: true }),
    }), { params: Promise.resolve({ id: String(targetId) }) });
    expect(response.status).toBe(404);
    const retained = await repositories.sessions.get(id, ownerId);
    expect(retained?.title).toBe("unchanged");
    expect(Boolean(retained?.pinned)).toBe(false);
  });

  it("preserves a visible conversation's transcript and rejects unauthenticated requests", async () => {
    authentication.getCurrentUser.mockResolvedValue({ userId: ownerId });
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const messages = [{ role: "user", content: "FIX17_ORIGINAL_BODY", timestamp: "2026-10-28T00:00:00Z" }];
    const id = await getDataRepositories().sessions.create({ title: "visible", messages }, ownerId);
    const route = await import("@/app/api/sessions/[id]/route");
    const params = { params: Promise.resolve({ id: String(id) }) };
    const request = () => new Request("http://localhost/api/sessions/" + id);
    const response = await route.GET(request(), params);
    expect(response.status).toBe(200);
    const transcript = JSON.parse((await response.json()).data.messages_json);
    expect(transcript).toHaveLength(1);
    expect(transcript).toMatchObject(messages);
    authentication.getCurrentUser.mockRejectedValue(new Error("Not authenticated"));
    expect((await route.GET(request(), params)).status).toBe(401);
    expect((await route.PATCH(new Request(request(), { method: "PATCH", body: "{}" }), params)).status).toBe(401);
  });

  it("does not expose another owner's conversation and maps an actual storage error to a safe 500", async () => {
    authentication.getCurrentUser.mockResolvedValue({ userId: ownerId });
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const id = await getDataRepositories().sessions.create({ title: "private" }, ownerId);
    const { GET } = await import("@/app/api/sessions/[id]/route");
    const request = () => GET(new Request("http://localhost/api/sessions/" + id), { params: Promise.resolve({ id: String(id) }) });
    authentication.getCurrentUser.mockResolvedValue({ userId: "foreign-owner" });
    expect((await request()).status).toBe(404);
    authentication.getCurrentUser.mockResolvedValue({ userId: ownerId });
    await fixture.database.query("ALTER TABLE sessions RENAME TO fix17_unavailable_sessions");
    try {
      const response = await request();
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ success: false, error: "无法读取对话，请稍后重试。" });
      expect(JSON.stringify(body)).not.toMatch(/relation|postgres|SELECT|sessions/);
    } finally {
      await fixture.database.query("ALTER TABLE fix17_unavailable_sessions RENAME TO sessions");
    }
  });
});
