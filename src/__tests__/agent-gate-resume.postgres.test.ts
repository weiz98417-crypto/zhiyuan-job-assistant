import { afterEach, describe, expect, it } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";
import { PostgresRunContextSource } from "@/lib/agent/runtime/postgres-run-context-source";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { unrestrictedContextReadScope } from "@/lib/agent/context-read-scope";

let fixture: PostgresFixture;

afterEach(async () => {
  await fixture?.close();
});

describe("PostgreSQL Gate resume with restricted context", () => {
  it("replays an approved Gate even when the current read scope omits an unrelated source", async () => {
    fixture = await createPostgresFixture();
    const userId = "gate-restricted-" + crypto.randomUUID();
    await fixture.database.query(
      "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','Gate Restricted','active')",
      [userId],
    );
    const principal = { userId };
    const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
    const scope = unrestrictedContextReadScope();
    scope.allowedSources = scope.allowedSources.filter((source) => source !== "jd_report");
    const contract = createAgentTaskContract({
      taskType: "general_chat",
      target: "执行需要批准的动作",
      routing: { contextReadScope: scope },
    });
    const created = await runtime.createRun(principal, {
      requestId: crypto.randomUUID(),
      conversationId: null,
      taskType: "general_chat",
      agentId: "general",
      input: { content: "执行需要批准的动作" },
      contract,
    });
    let gateId = "";
    let orchestrateCalls = 0;
    let resumedFrozenCall: { name: string; args: Record<string, unknown> } | undefined;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      contextSource: new PostgresRunContextSource(),
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* ({ runId, workerId, fencingToken, frozenToolCall }) {
        orchestrateCalls += 1;
        if (orchestrateCalls === 1) {
          const gate = await runtime.openGate({
            runId,
            workerId,
            fencingToken,
            toolName: "record_offer_decision",
            risk: "high",
            scopeHash: "restricted-gate-scope",
            request: { toolName: "record_offer_decision", args: { offerId: 2, confirmed: true } },
          });
          gateId = gate.id;
          yield { type: "run_directive", directive: "wait_user", reason: "等待批准" };
          yield {
            type: "tool_result",
            name: "record_offer_decision",
            success: false,
            result: "等待批准",
            data: { gateId: gate.id },
            uiPayload: { type: "run_gate", gateId: gate.id, status: "pending", request: gate.request },
          };
          yield { type: "done" };
          return;
        }
        resumedFrozenCall = frozenToolCall;
        yield { type: "text", content: "批准后已自动恢复并完成。" };
        yield { type: "done" };
      },
    });
    const worker = new AgentWorker({ workerId: "restricted-gate-worker", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    await runtime.respondGate(principal, gateId, crypto.randomUUID(), "approved");
    const resumed = await worker.runOnce();

    expect(resumed?.status, JSON.stringify(await runtime.listEvents(principal, created.run.id, 0))).toBe("succeeded");
    expect(orchestrateCalls).toBe(2);
    expect(resumedFrozenCall).toEqual({ name: "record_offer_decision", args: { offerId: 2, confirmed: true } });
  });
});
