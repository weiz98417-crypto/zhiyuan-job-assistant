import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const USER_ID = "positioning-scene-user";
let directory: string | undefined;
let database: PostgresFixture | undefined;

async function harness() {
  vi.resetModules();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "positioning-scene-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("DB_DRIVER", "postgres");
  database = await createPostgresFixture();
  (await database.database.query(
    "INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1,$2,$3,$4,'member','active')",
    [USER_ID, USER_ID, "fixture-hash", "Positioning Scene User"],
  ));
  const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
  const { runProfileSop } = await import("@/lib/server/profile-sop-service");
  return { repositories, runProfileSop };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await database?.close();
  database = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

describe("career positioning scene lifecycle", () => {
  it("persists a reset boundary and starts a fresh scene", async () => {
    const { repositories, runProfileSop } = await harness();
    const conversationId = Number(await repositories.sessions.create({
      title: "定位",
      messages: [
        { role: "user", itemId: "first", content: "帮我做自我定位", timestamp: new Date().toISOString() },
        { role: "assistant", content: "我们从第一阶段开始。", timestamp: new Date().toISOString() },
        { role: "user", itemId: "reset", content: "重新开始定位", timestamp: new Date().toISOString() },
      ],
    } as never, USER_ID));
    const result = await runProfileSop({ userId: USER_ID }, { action: "reset", conversationId });
    expect(result).toMatchObject({ reset: true, stage: 0, readBackVerified: true });
    const session = await repositories.sessions.get(conversationId, USER_ID);
    const agentState = JSON.parse(String(session!.agent_state_json || "{}"));
    expect(agentState.careerPositioningScene.startAfterTurnId).toBe("reset");
    expect(await repositories.profiles.get(USER_ID)).toBeUndefined();
  });

  it("rejects a reset that the user did not ask for", async () => {
    const { repositories, runProfileSop } = await harness();
    const conversationId = Number(await repositories.sessions.create({
      title: "定位",
      messages: [{ role: "user", itemId: "first", content: "帮我做自我定位", timestamp: new Date().toISOString() }],
    } as never, USER_ID));
    await expect(runProfileSop({ userId: USER_ID }, { action: "reset", conversationId }))
      .rejects.toThrow(/明确提出重置/);
  });

  it("keeps guide start read-only and refuses the retired stage-answer path", async () => {
    const { repositories, runProfileSop } = await harness();
    const conversationId = Number(await repositories.sessions.create({
      title: "定位",
      messages: [{ role: "user", itemId: "first", content: "帮我做自我定位", timestamp: new Date().toISOString() }],
    } as never, USER_ID));
    const started = await runProfileSop({ userId: USER_ID }, { action: "start", conversationId });
    expect(String(started.prompt)).toContain("这次自我定位结束时");
    await expect(runProfileSop({ userId: USER_ID }, { action: "answer", answer: "我想做分析", conversationId }))
      .rejects.toThrow(/save_profile_facts/);
    expect(await repositories.profiles.get(USER_ID)).toBeUndefined();
  });
});
