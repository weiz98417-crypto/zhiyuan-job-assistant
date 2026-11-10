import { describe, expect, it, vi } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";

async function claimedRun(userId: string) {
  const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
  await runtime.createRun({ userId }, {
    requestId: "req-f9-bypass",
    conversationId: 7,
    taskType: "general_chat",
    agentId: "general",
    input: { content: "你好" },
  });
  const run = await runtime.claimNextRun({ workerId: "worker-1" });
  return { runtime, run: run! };
}

const emptyContextSource = {
  load: async () => ({ completedToolFacts: [], recoveryObservations: [], evidence: [], factRefs: [], gates: [] }),
};

describe("ticket 20 F9: bypass writes pass the run fence", () => {
  it("blocks the conversation save when the write fence is stale", async () => {
    const { runtime, run } = await claimedRun("user-f9-stale");
    const saveConversation = vi.fn(async () => undefined);
    vi.spyOn(runtime, "assertWriteFence").mockRejectedValue(new Error("Stale Agent Run owner"));
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation,
      contextSource: emptyContextSource,
      orchestrate: async function* () {
        yield { type: "text", content: "你好，有什么可以帮你？" };
      },
    });
    await expect(engine.execute({ run, checkpoint: null, signal: new AbortController().signal }))
      .rejects.toThrow("Stale");
    expect(saveConversation).not.toHaveBeenCalled();
  });

  it("saves the conversation when the fence holds", async () => {
    const { runtime, run } = await claimedRun("user-f9-healthy");
    const saveConversation = vi.fn(async () => undefined);
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation,
      contextSource: emptyContextSource,
      orchestrate: async function* () {
        yield { type: "text", content: "你好，有什么可以帮你？" };
      },
    });
    const result = await engine.execute({ run, checkpoint: null, signal: new AbortController().signal });
    expect(result.outcome).toBe("succeeded");
    expect(saveConversation).toHaveBeenCalled();
  });

  it("allows the gate opener's conversation finalization during waiting_user", async () => {
    const { runtime, run } = await claimedRun("user-f9-gate");
    const saveConversation = vi.fn(async () => undefined);
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation,
      contextSource: emptyContextSource,
      orchestrate: async function* ({ runId, workerId, fencingToken }) {
        const gate = await runtime.openGate({
          runId, workerId, fencingToken,
          toolName: "update_profile", risk: "high", scopeHash: "scope-f9",
          request: { toolName: "update_profile", args: {} },
        });
        yield { type: "text", content: "请确认是否执行这次修改。" };
        yield {
          type: "tool_result",
          name: "update_profile",
          success: false,
          result: "等待确认",
          uiPayload: { type: "run_gate", gateId: gate.id, status: "pending" },
        };
        yield { type: "run_directive", directive: "wait_user" };
      },
    });
    const result = await engine.execute({ run, checkpoint: null, signal: new AbortController().signal });
    expect(result.outcome).toBe("waiting_user");
    expect(saveConversation).toHaveBeenCalled();
    expect((await runtime.getRun({ userId: "user-f9-gate" }, run.id))?.status).toBe("waiting_user");
  });
});