import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startOrContinueGuidedSession } from "@/lib/agent/guided-session-state";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;
const ownerId = "guided-owner-" + randomUUID();
const otherId = "guided-other-" + randomUUID();

beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query(
    "INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','owner','active'), ($2,$2,'synthetic','other','active')",
    [ownerId, otherId],
  );
}, 40_000);

afterAll(async () => { await fixture?.close(); });

async function newSession() {
  const result = await fixture.database.query(
    "INSERT INTO sessions (title,user_id,agent_state_json) VALUES ('guided',$1,$2::jsonb) RETURNING id",
    [ownerId, JSON.stringify({ preserved: { value: "unchanged" } })],
  );
  return Number(result.rows[0].id);
}

async function sessionState(id: number) {
  const result = await fixture.database.query("SELECT agent_state_json FROM sessions WHERE id=$1", [id]);
  return JSON.parse(result.rows[0].agent_state_json);
}

describe("server-owned positioning guided session", () => {
  it("preserves unrelated state, rejects stale runs and accepts idempotent recovery", async () => {
    const { savePositioningGuidedSession } = await import("@/lib/server/positioning-guided-session");
    const id = await newSession();
    const initial = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });
    const oldTime = "2026-11-05T06:00:00.000Z";
    const newTime = "2026-11-05T06:01:00.000Z";
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, initial, oldTime, "run-old")).toBe(true);
    const completed = { ...initial, status: "completed" as const };
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, completed, newTime, "run-new")).toBe(true);
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, initial, oldTime, "run-old")).toBe(false);
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, initial, newTime, "another-run")).toBe(false);
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, completed, newTime, "run-new")).toBe(true);
    const state = await sessionState(id);
    expect(state.preserved).toEqual({ value: "unchanged" });
    expect(state.serverGuidedSession).toMatchObject({
      taskId: initial.taskId,
      taskType: "career_positioning_guidance",
      status: "completed",
      lastRunStartedAt: newTime,
      lastRunId: "run-new",
      updatedAt: expect.any(String),
    });
  });

  it("serializes competing runs so the newer run wins", async () => {
    const { savePositioningGuidedSession } = await import("@/lib/server/positioning-guided-session");
    const id = await newSession();
    const session = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });
    await Promise.all([
      savePositioningGuidedSession({ userId: ownerId }, id, session, "2026-11-05T06:00:00Z", "run-old"),
      savePositioningGuidedSession({ userId: ownerId }, id, { ...session, status: "cancelled" }, "2026-11-05T06:01:00Z", "run-new"),
    ]);
    expect((await sessionState(id)).serverGuidedSession).toMatchObject({ status: "cancelled", lastRunId: "run-new" });
  });

  it("does not write another owner's or a deleted conversation", async () => {
    const { savePositioningGuidedSession } = await import("@/lib/server/positioning-guided-session");
    const id = await newSession();
    const session = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });
    expect(await savePositioningGuidedSession({ userId: otherId }, id, session, "2026-11-05T06:00:00Z", "run")).toBe(false);
    await fixture.database.query("UPDATE sessions SET deleted_at=now() WHERE id=$1", [id]);
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, session, "2026-11-05T06:00:00Z", "run")).toBe(false);
    expect(await sessionState(id)).toEqual({ preserved: { value: "unchanged" } });
  });

  it("keeps server state when browser metadata updates or attempts to replace it", async () => {
    const { savePositioningGuidedSession } = await import("@/lib/server/positioning-guided-session");
    const { mutateSessionMetadata } = await import("@/lib/server/session-metadata");
    const id = await newSession();
    const session = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });
    expect(await savePositioningGuidedSession({ userId: ownerId }, id, session, "2026-11-05T06:00:00Z", "run")).toBe(true);
    await mutateSessionMetadata(id, ownerId, { agentState: { clientField: true, serverGuidedSession: { status: "cancelled" } } });
    expect(await sessionState(id)).toMatchObject({ clientField: true, serverGuidedSession: { taskId: session.taskId, status: "waiting_user" } });
  });
});
