import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('positioning-w4','positioning-w4','fixture','W4','active')");
});
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });

describe("positioning scene backstop", () => {
  it("establishes the scene when the model calls stage_prompt instead of start", async () => {
    const session = (await fixture.database.query(
      "INSERT INTO sessions (user_id, title, messages_json) VALUES ('positioning-w4', 'W4', $1::jsonb) RETURNING id",
      [JSON.stringify([{ id: "turn-1", role: "user", content: "帮我做自我定位，先了解我的经历和方向，不要直接保存。" }])],
    )).rows[0];

    const { runProfileSop } = await import("@/lib/server/profile-sop-service");
    const first = await runProfileSop({ userId: "positioning-w4" }, { action: "stage_prompt", conversationId: session.id });
    expect(first).toMatchObject({ done: false, stage: 0 });
    expect(String(first.prompt || "")).not.toHaveLength(0);

    const scene = JSON.parse(String((await fixture.database.query(
      "SELECT agent_state_json -> 'careerPositioningScene' AS scene FROM sessions WHERE id = $1",
      [session.id],
    )).rows[0].scene));
    expect(scene).toMatchObject({
      kind: "career_positioning_scene",
      startAfterTurnId: "turn-1",
      startAfterContent: "帮我做自我定位，先了解我的经历和方向，不要直接保存。",
    });

    const second = await runProfileSop({ userId: "positioning-w4" }, { action: "stage_prompt", conversationId: session.id });
    expect(second).toMatchObject({ done: false, stage: 0 });
    const sceneAfter = JSON.parse(String((await fixture.database.query(
      "SELECT agent_state_json -> 'careerPositioningScene' AS scene FROM sessions WHERE id = $1",
      [session.id],
    )).rows[0].scene));
    expect(sceneAfter).toEqual(scene);
  });
});
