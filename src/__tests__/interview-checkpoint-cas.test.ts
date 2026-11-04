import { afterEach, describe, expect, it } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture | undefined;
afterEach(async () => { await fixture?.close(); fixture = undefined; });

describe("interview checkpoint compare and swap on PostgreSQL", () => {
  it("atomically rejects stale and foreign writers while retaining the winning question", async () => {
    fixture = await createPostgresFixture();
    const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    await repositories.users.create({ id: "owner-1", username: "owner-1", passwordHash: "synthetic", displayName: "Owner", email: "", role: "member", status: "active" });
    const id = await repositories.sessions.create({ title: "Checkpoint", messages: [] }, "owner-1");
    await repositories.sessions.update(id, "owner-1", { interviewState: { checkpointVersion: 1, currentQuestion: { id: "q1" } }, expectedInterviewCheckpointVersion: 0 });
    expect(await repositories.sessions.update(id, "owner-1", { interviewState: { checkpointVersion: 2, currentQuestion: { id: "q2" } }, expectedInterviewCheckpointVersion: 1 })).toBe(true);
    expect(await repositories.sessions.update(id, "owner-1", { interviewState: { checkpointVersion: 2, currentQuestion: { id: "stale" } }, expectedInterviewCheckpointVersion: 1 })).toBe(false);
    expect(await repositories.sessions.update(id, "other-owner", { interviewState: { checkpointVersion: 3, currentQuestion: { id: "foreign" } }, expectedInterviewCheckpointVersion: 2 })).toBe(false);
    expect(await repositories.sessions.update(id, "owner-1", { interviewState: { planSnapshot: {}, questionGraph: [{ id: "late" }] } })).toBe(false);
    expect(await repositories.sessions.update(id, "owner-1", { agentState: { checkpointStateHash: "late" } })).toBe(false);
    const saved = await repositories.sessions.get(id, "owner-1");
    expect(JSON.parse(String(saved?.interview_state_json))).toEqual({ checkpointVersion: 2, currentQuestion: { id: "q2" } });
  });
});
