import { afterEach, describe, expect, it } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture | undefined;
afterEach(async () => { await fixture?.close(); fixture = undefined; });

describe("lifecycle write restrictions with independent PostgreSQL readback", () => {
  it("keeps completed-run restrictions and denies memory source access after a profile-only grant", async () => {
    fixture = await createPostgresFixture();
    const { DurableAgentRunService } = await import("@/lib/agent/runtime/durable-agent-run");
    const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const { loadConversationIntentConstraints } = await import("@/lib/agent/runtime/conversation-intent-constraints");
    const { loadAgentMemorySource } = await import("@/lib/server/agent-memory-source");
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const userId = "intent-persistence-owner";
    const principal = { userId };
    await fixture.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1,$1,'fixture','fixture','member','active')", [userId]);
    const conversationId = await getDataRepositories().sessions.create({ title: "NAT-05 synthetic regression" }, userId);
    const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
    const create = async (requestId: string, content: string) => {
      const inheritedIntentConstraints = await loadConversationIntentConstraints(runtime, principal, conversationId);
      const admission = admitAgentRun({ conversationId, input: { content }, inheritedIntentConstraints });
      return runtime.createRun(principal, { requestId, conversationId, input: { content },
        taskType: admission.taskType!, agentId: admission.agentId!, contract: admission.contract });
    };
    const first = await create("denial", "不要保存画像和长期记忆。");
    const claim = await runtime.claimNextRun({ workerId: "intent-persistence-worker" });
    await runtime.transitionRun({ runId: first.run.id, workerId: claim!.ownerId!, fencingToken: claim!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: first.run.id, workerId: claim!.ownerId!, fencingToken: claim!.fencingToken, nextStatus: "succeeded" });
    const second = await create("followup", "我整理过80条历史工单。");
    const secondRow = (await fixture.database.query("SELECT contract_json FROM agent_runs WHERE id=$1 AND user_id=$2", [second.run.id, userId])).rows[0];
    expect(JSON.parse(secondRow.contract_json).routing.intentConstraints).toMatchObject({ writePolicy: "forbidden", noProfileWrite: true });
    const secondClaim = await runtime.claimNextRun({ workerId: "intent-persistence-worker" });
    await runtime.transitionRun({ runId: second.run.id, workerId: secondClaim!.ownerId!, fencingToken: secondClaim!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: second.run.id, workerId: secondClaim!.ownerId!, fencingToken: secondClaim!.fencingToken, nextStatus: "succeeded" });
    const grant = await create("profile-grant", "现在允许保存画像，我精通 React。");
    const grantRow = (await fixture.database.query("SELECT contract_json FROM agent_runs WHERE id=$1 AND user_id=$2", [grant.run.id, userId])).rows[0];
    expect(JSON.parse(grantRow.contract_json).routing.intentConstraints).toMatchObject({ writePolicy: "allowed", noProfileWrite: false, forbiddenWriteDomains: ["memory_candidate"] });
    expect(await loadAgentMemorySource(userId, { sourceType: "session", sourceId: conversationId, runId: grant.run.id, requestId: "profile-grant" })).toBeNull();
    expect(await loadAgentMemorySource("different-owner", { sourceType: "session", sourceId: conversationId, runId: grant.run.id, requestId: "profile-grant" })).toBeNull();
    for (const table of ["profiles", "profile_signals", "memory_admission_candidates", "memory_facts", "memory_episodes", "memory_items", "memory_chunks", "memory_fact_chunks", "memory_evidence"]) {
      expect((await fixture.database.query(`SELECT count(*)::integer AS count FROM ${table} WHERE user_id=$1`, [userId])).rows[0].count).toBe(0);
    }
  });
});
