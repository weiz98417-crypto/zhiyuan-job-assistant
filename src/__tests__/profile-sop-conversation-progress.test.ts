import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture | undefined;
const userId = "sop-question-progress-user";

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture?.close();
  fixture = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** 票22 起：定位引导需要场次边界（scene），进度只统计边界之后的问答。 */
async function seedScene(conversationId: number, startContent: string) {
  const { loadExecutionConversation } = await import("@/lib/agent/runtime/execution-session-service");
  const { stableContentHash } = await import("@/lib/agent/verified-action");
  const { getDataRepositories } = await import("@/lib/data-repositories");
  const stored = await loadExecutionConversation({ userId }, conversationId);
  const turn = [...stored].reverse().find((message) => message.role === "user" && message.content === startContent);
  if (!turn?.id) throw new Error("scene start turn not found in fixture");
  const updated = await getDataRepositories().sessions.update(conversationId, userId, {
    agentState: {
      careerPositioningScene: {
        kind: "career_positioning_scene", version: 1,
        startAfterTurnId: turn.id, startAfterContent: startContent, startAfterContentHash: stableContentHash(startContent),
      },
    },
  });
  if (!updated) throw new Error("scene seed failed");
}

async function harness(messages: Array<{ role: "user" | "assistant"; content: string }>, sceneStartContent?: string) {
  vi.resetModules();
  vi.stubEnv("DB_DRIVER", "postgres");
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1, $1, 'fixture', 'SOP', 'member', 'active')", [userId]);
  const { getDataRepositories } = await import("@/lib/data-repositories");
  const repositories = getDataRepositories();
  const conversationId = await repositories.sessions.create({ title: "SOP progress", messages }, userId);
  if (sceneStartContent) await seedScene(conversationId, sceneStartContent);
  const { runProfileSop } = await import("@/lib/server/profile-sop-service");
  return { repositories, conversationId, runProfileSop };
}

describe("profile SOP conversation progress", () => {
  const START = "帮我做自我定位，先聊不要保存。";

  it("does not count failed assistant notices and recovery inputs as answered exploration questions", async () => {
    const { conversationId, runProfileSop, repositories } = await harness([
      { role: "user", content: START },
      { role: "assistant", content: "你现在更接近哪种情况？A. 已经在投简历找工作了 B. 还没开始找 C. 我是应届生 D. 有几个方向在纠结" },
      { role: "user", content: "我还没有开始找工作，也不知道适合什么方向，先聊不要保存。" },
      { role: "assistant", content: "这次自我定位引导没有完成。你可以继续回答刚才的问题。" },
      { role: "user", content: "我已经回答了，请继续。" },
      { role: "assistant", content: "这次自我定位引导没有完成。" },
      { role: "user", content: "请恢复，还是不要保存长期画像。" },
      { role: "user", content: "纠正一下，不是团队效率提高60%。" },
    ], START);
    const result = await runProfileSop({ userId }, { action: "stage_prompt", conversationId });
    expect(result).toMatchObject({ stage: 1, branch: "C", done: false });
    expect(String(result.prompt)).toContain("最不想做");
    expect(Object.values(result.collected as Record<string, string>)).not.toContain("请恢复，还是不要保存长期画像。");
    expect(await repositories.profiles.get(userId)).toBeUndefined();
    expect(await repositories.signals.query({}, userId)).toEqual([]);
  });

  it("advances on a real answered question and retains progress when that question is merely repeated", async () => {
    const opening = { role: "user" as const, content: "C，我还没有方向" };
    const question = { role: "assistant" as const, content: "你最不想做哪类工作？" };
    const answer = { role: "user" as const, content: "我不想做强销售KPI、机械录入和长期应酬。" };
    const { conversationId, runProfileSop } = await harness([
      { role: "user", content: START }, opening, question, answer,
    ], START);
    expect(await runProfileSop({ userId }, { action: "answer", conversationId, answer: answer.content }))
      .toMatchObject({ stage: 2, branch: "C", collected: { stage_0: opening.content, stage_1: answer.content } });
    // 同一问题重复 + 「我已经回答过」必须保持原进度（append 到 durable 会话，与生产单写者路径一致）。
    const { getSessionMemoryAdapter } = await import("@/lib/memory/postgres-memory");
    const { toSessionMemoryMessage } = await import("@/lib/memory/session-message-codec");
    const now = Date.now();
    await getSessionMemoryAdapter().append({ userId, conversationId }, [
      toSessionMemoryMessage({ role: "assistant", content: question.content, timestamp: new Date(now + 1000).toISOString() }, 0),
      toSessionMemoryMessage({ role: "user", content: "我已经回答过这个问题，请继续。", timestamp: new Date(now + 2000).toISOString() }, 1),
    ]);
    expect(await runProfileSop({ userId }, { action: "stage_prompt", conversationId })).toMatchObject({ stage: 2, branch: "C" });
  });
});
