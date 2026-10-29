import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const authentication = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: authentication.getCurrentUser }));
let fixture: PostgresFixture;
const ownerId = "fix17-mutations-" + randomUUID();
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX17','active')", [ownerId]);
  authentication.getCurrentUser.mockResolvedValue({ userId: ownerId });
}, 40_000);
afterAll(async () => { await fixture?.close(); });

async function patch(id: number, body: Record<string, unknown>) {
  const { PATCH } = await import("@/app/api/sessions/[id]/route");
  return PATCH(new Request("http://localhost/api/sessions/" + id, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(id) }) });
}
async function read(id: number) {
  const { GET } = await import("@/app/api/sessions/[id]/route");
  return GET(new Request("http://localhost/api/sessions/" + id), { params: Promise.resolve({ id: String(id) }) });
}
async function create() {
  const { getDataRepositories } = await import("@/lib/data-repositories");
  return getDataRepositories().sessions.create({ title: "FIX17 retained", messages: [
    { role: "user", content: "FIX17 original body", timestamp: "2026-10-29T00:00:00Z" },
  ] }, ownerId);
}

describe("FIX-17 server-confirmed session metadata", () => {
  it("refuses browser state changes under the same lock as a durable interview checkpoint but permits title and pin", async () => {
    const id = await create();
    await fixture.database.query("UPDATE sessions SET interview_state_json=$2 WHERE id=$1", [id, JSON.stringify({ checkpointVersion: 2 })]);
    const state = { planSnapshot: { snapshotId: "prepared-1" }, status: "active", questionGraph: [], transcript: [], scoreArtifacts: [], rebindHistory: [] };
    for (const body of [{ interviewState: state }, { agentState: { guidedSession: { status: "completed" } } }]) {
      expect((await patch(id, body)).status).toBe(422);
    }
    expect((await patch(id, { title: "metadata only", pinned: true })).status).toBe(200);
    const row = (await fixture.database.query("SELECT title,pinned,interview_state_json FROM sessions WHERE id=$1", [id])).rows[0];
    expect(row.title).toBe("metadata only");
    expect(row.pinned).toBe(true);
    expect(JSON.parse(row.interview_state_json)).toEqual({ checkpointVersion: 2 });
  });
  it("persists pin and unpin then restores the identical id and body inside its deletion window", async () => {
    const id = await create();
    for (const pinned of [true, false]) {
      expect((await patch(id, { pinned })).status).toBe(200);
      expect(Boolean((await (await read(id)).json()).data.pinned)).toBe(pinned);
    }
    const hidden = await patch(id, { deleted: true });
    expect(hidden.status).toBe(200);
    const receipt = (await hidden.json()).data;
    expect(receipt).toMatchObject({ deletionToken: expect.any(String), undoUntil: expect.any(String) });
    expect((await read(id)).status).toBe(404);
    expect((await patch(id, { deleted: false, deletionToken: receipt.deletionToken })).status).toBe(200);
    const restored = await (await read(id)).json();
    expect(restored.data.id).toBe(id);
    expect(restored.data.title).toBe("FIX17 retained");
    expect(JSON.parse(restored.data.messages_json)[0].content).toBe("FIX17 original body");
  });

  it("does not extend the undo window on duplicate delete and rejects expired, missing and stale receipts", async () => {
    const id = await create();
    const first = (await (await patch(id, { deleted: true })).json()).data;
    expect((await (await patch(id, { deleted: true })).json()).data).toEqual(first);
    expect((await patch(id, { deleted: false })).status).toBe(400);
    expect((await patch(id, { deleted: false, deletionToken: "stale" })).status).toBe(409);
    await fixture.database.query("UPDATE sessions SET deleted_at=clock_timestamp()-interval '6 seconds' WHERE id=$1", [id]);
    const expired = (await (await patch(id, { deleted: true })).json()).data;
    expect((await patch(id, { deleted: false, deletionToken: expired.deletionToken })).status).toBe(409);
    expect((await read(id)).status).toBe(404);
    const freshId = await create();
    const receipt = (await (await patch(freshId, { deleted: true })).json()).data;
    expect((await patch(freshId, { deleted: false, deletionToken: receipt.deletionToken })).status).toBe(200);
    expect((await patch(freshId, { deleted: false, deletionToken: receipt.deletionToken })).status).toBe(409);
    await patch(freshId, { deleted: true });
    expect((await patch(freshId, { deleted: false, deletionToken: receipt.deletionToken })).status).toBe(409);
    expect((await read(freshId)).status).toBe(404);
  });

  it("serializes competing restores and rejects metadata queued behind a hide", async () => {
    const id = await create();
    const receipt = (await (await patch(id, { deleted: true })).json()).data;
    const restores = await Promise.all([patch(id, { deleted: false, deletionToken: receipt.deletionToken }), patch(id, { deleted: false, deletionToken: receipt.deletionToken })]);
    expect(restores.map((response) => response.status).sort()).toEqual([200, 409]);
    const { getPostgresClient } = await import("@/lib/postgres");
    const blocker = await getPostgresClient();
    try {
      await blocker.query("BEGIN");
      await blocker.query("UPDATE sessions SET deleted_at=clock_timestamp() WHERE id=$1", [id]);
      const pending = patch(id, { pinned: true });
      await blocker.query("COMMIT");
      expect((await pending).status).toBe(404);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    expect((await fixture.database.query("SELECT pinned FROM sessions WHERE id=$1", [id])).rows[0].pinned).toBe(false);
  });

  it.each([{ pinned: "false" }, { deleted: "false" }, { deleted: true, pinned: true }, { deleted: false, deletionToken: "stale", messages: [] }, { title: "" }, { extra: true }])("rejects invalid metadata without changing the conversation: %j", async (body) => {
    const id = await create();
    const response = await patch(id, body);
    expect([400, 422]).toContain(response.status);
    expect((await read(id)).status).toBe(200);
    expect((await fixture.database.query("SELECT title,pinned,deleted_at FROM sessions WHERE id=$1", [id])).rows[0]).toEqual({ title: "FIX17 retained", pinned: false, deleted_at: null });
  });
});
