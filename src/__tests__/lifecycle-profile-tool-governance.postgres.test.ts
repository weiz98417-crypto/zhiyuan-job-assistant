import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import type { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { stableContentHash } from "@/lib/agent/verified-action";

const harness = vi.hoisted(() => ({ runtime: null as DurableAgentRunService | null }));
vi.mock("@/lib/agent/runtime/runtime-factory", () => ({
  getDurableAgentRuntime: () => harness.runtime,
  isDurableAgentRuntimeAvailable: () => true,
}));

let database: PostgresFixture | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await database?.close();
  database = undefined;
  harness.runtime = null;
  vi.unstubAllEnvs();
  vi.resetModules();
});

const opening = "我想开始找工作，但现在很迷茫，不知道自己适合什么方向。我还没有简历，也没有选好的岗位。希望你从自我定位开始一步步带我走完整个求职过程，先别替我定岗位。现在先聊，未经我明确确认，不要把这些信息保存到长期画像或记忆里。你先问我一个最需要了解的问题吧。";
const answer = "我做了四年运营支持，不想固定996和外包派遣。我喜欢梳理周报口径，方向还没有选好，只在这个会话里讨论，不要保存画像或记忆。";

describe("LF001 production mine_profile handler with PostgreSQL and deferred or forbidden writes", () => {
  it.each(["start", "answer"] as const)("delivers %s guidance through the real registry without a false write receipt", async (action) => {
    vi.resetModules();
    database = await createPostgresFixture();
    const userId = `lf001-real-handler-${action}`;
    const principal = { userId };
    await database.database.query("INSERT INTO users (id,username,password_hash,display_name,role,status) VALUES ($1,$1,'fixture','定位测试','member','active')", [userId]);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const messages = [{ role: "user", itemId: "lf001-original-opening", content: opening }, ...(action === "answer" ? [
      { role: "assistant", itemId: "lf001-context-question", content: "你最不想做什么类型的工作？为什么？" },
      { role: "user", itemId: "lf001-original-answer", content: answer },
    ] : [])];
    const conversationId = await repositories.sessions.create({ title: "LF001真实工具禁写回归", messages }, userId);
    if (action === "answer") {
      // answer always follows a prior start in real flow; pre-establish the guidance scene
      // (session guidance state) so the answer action itself stays read-only under forbidden writes.
      const { saveCareerPositioningScene } = await import("@/lib/server/career-positioning-service");
      await saveCareerPositioningScene(principal, conversationId, {
        kind: "career_positioning_scene", version: 1,
        startAfterTurnId: "lf001-original-opening", startAfterContent: opening,
        startAfterContentHash: stableContentHash(opening),
      });
    }
    const { DurableAgentRunService } = await import("@/lib/agent/runtime/durable-agent-run");
    const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
    const { PostgresToolAttemptStore } = await import("@/lib/agent/runtime/postgres-tool-attempt-store");
    const { GovernedToolAttemptExecutor } = await import("@/lib/agent/runtime/governed-tool-attempt");
    const { buildContractForTask } = await import("@/lib/agent/run-admission");
    const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
    harness.runtime = runtime;
    const content = action === "start" ? opening : answer;
    const contract = buildContractForTask("career_positioning_guidance", content);
    expect(contract.routing?.intentConstraints).toMatchObject({
      writePolicy: action === "start" ? "proposal_only" : "forbidden",
      noProfileWrite: true,
    });
    const { run } = await runtime.createRun(principal, { requestId: `lf001-${action}`, conversationId,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content }, contract });
    const claimed = await runtime.claimNextRun({ workerId: "lf001-real-handler-worker" });
    expect(claimed?.id).toBe(run.id);
    const service = await import("@/lib/server/profile-sop-service");
    const realSop = vi.spyOn(service, "runProfileSop");
    const registry = (await import("@/lib/agent/tools")).default;
    const { mineProfile } = await import("@/lib/agent/tools/action/mine-profile");
    expect(registry.get("mine_profile")?.handler).toBe(mineProfile.handler);
    const executor = new GovernedToolAttemptExecutor(registry, new PostgresToolAttemptStore(), undefined, runtime);

    // These are independent SQL reads of the isolated database, not tool receipts.
    const personalAndBusinessTables = ["profiles", "profile_signals", "profile_blocks", "session_memory",
      "memory_items", "memory_evidence", "memory_status_transitions", "memory_chunks", "memory_episodes", "memory_facts",
      "memory_fact_decisions", "memory_entities", "memory_entity_facts", "memory_profile_block_facts", "memory_fact_chunks",
      "memory_admission_candidates", "mastra_threads", "mastra_messages", "mastra_resources", "mastra_observational_memory",
      "applications", "application_events", "reports", "jds", "cv_data", "resume_documents", "resume_source_artifacts",
      "resume_chunks", "resume_drafts", "resume_edit_proposals", "reference_resumes", "reference_resume_chunks",
      "offers", "offer_reports", "stories", "application_interviews", "application_reminders", "offer_comparison_members"];
    const readCounts = async () => (await database!.database.query(personalAndBusinessTables
      .map((table) => `SELECT '${table}' AS entity, count(*)::int AS rows FROM ${table}`).join(" UNION ALL "))).rows;
    const before = await readCounts();
    expect(before.every((row) => row.rows === 0)).toBe(true);
    const sessionBefore = await repositories.sessions.get(conversationId, userId);
    const args = action === "answer" ? { action, answer } : { action };
    const outcome = await executor.execute({ principal, runId: run.id, conversationId,
      workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, captureRequestId: `lf001-${action}`,
      toolName: "mine_profile", args, allowlist: ["mine_profile"], taskContract: contract });

    expect(realSop).toHaveBeenCalledExactlyOnceWith(principal, { action, answer: action === "answer" ? answer : undefined, conversationId });
    expect(outcome.attempt.status).toBe("succeeded");
    expect(outcome.attempt.result).toMatchObject({ success: true, errorCategory: "ok", data: {
      done: false, sourceAuthority: "persistent_conversation", stage: action === "start" ? 0 : 1,
    } });
    const result = outcome.attempt.result!;
    const data = result.data as { prompt: string; collected: Record<string, string> };
    expect(data.prompt.length).toBeGreaterThan(15);
    expect(data.prompt).toMatch(/[？?]/);
    expect(data.prompt).not.toMatch(/操作完成|没有完成|暂不可用|继续回答刚才/);
    if (action === "answer") expect(data.collected.stage_0).toBe(answer);
    expect(data).not.toHaveProperty("readBackVerified");
    expect(result).not.toHaveProperty("verifiedAction");
    expect(result.uiPayload?.gatedByReadBack).not.toBe(true);
    expect(outcome.attempt.capability).toMatchObject({ risk: "low", verification: "none", reconciliation: "none" });
    expect(outcome.attempt.effectState).toBe("applied");
    expect(outcome.runDirective).toBe("continue");
    expect(await readCounts()).toEqual(before);
    const sessionAfter = await repositories.sessions.get(conversationId, userId);
    if (action === "start") {
      // start establishes the guidance scene (session guidance state) even under forbidden writes;
      // every other session field and all user-data tables stay untouched.
      const beforeState = JSON.parse((sessionBefore!.agent_state_json as string) || "{}");
      const afterState = JSON.parse((sessionAfter!.agent_state_json as string) || "{}");
      const { careerPositioningScene: sceneAfter, ...afterRest } = afterState;
      expect(afterRest).toEqual(beforeState);
      expect(sceneAfter).toMatchObject({ startAfterTurnId: "lf001-original-opening" });
      expect(sessionAfter!.messages_json).toEqual(sessionBefore!.messages_json);
    } else {
      expect(sessionAfter).toEqual(sessionBefore);
    }
    const storedAttempt = (await database.database.query("SELECT status,effect_state,result_json FROM agent_tool_attempts WHERE id=$1", [outcome.attempt.id])).rows[0];
    expect(storedAttempt).toMatchObject({ status: "succeeded", effect_state: "applied" });
    expect(JSON.parse(storedAttempt.result_json)).toMatchObject({ success: true, data: { prompt: data.prompt } });
  }, 30_000);
});
