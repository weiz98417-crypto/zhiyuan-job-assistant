import { describe, expect, it, vi } from "vitest";
import { AgentWorker, type AgentRunExecutionEngine } from "@/lib/agent/runtime/agent-worker";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

async function create(runtime: DurableAgentRunService, requestId = "req-1") {
  const { run } = await runtime.createRun({ userId: "user-1" }, {
    requestId, conversationId: 1, taskType: "general_chat", agentId: "general", input: { content: "hi" },
  });
  return run;
}

describe("ticket 07 E: reconciliation on failure/cancel", () => {
  it("classifies a tool reconciliation error as reconcile with unknown effectState", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const run = await create(runtime);
    const engine: AgentRunExecutionEngine = { execute: async () => { throw new Error("工具执行结果尚未确认，需要先对账"); } };
    const worker = new AgentWorker({ workerId: "worker-1", runtime, engine });
    await worker.runOnce();
    const events = await runtime.listEvents({ userId: "user-1" }, run.id, 0);
    const decided = events.find((event) => event.type === "run.recovery_decided");
    expect((decided?.payload.decision as { action?: string })?.action).toBe("reconcile");
    expect((decided?.payload.observation as { effectState?: string })?.effectState).toBe("unknown");
  });

  it("reconciles outstanding writes before terminal cancel", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const run = await create(runtime, "req-cancel");
    const reconcile = vi.fn(async () => ({ resolved: 1, unresolved: 0 }));
    const engine: AgentRunExecutionEngine = { execute: async () => {
      await runtime.requestCancel({ userId: "user-1" }, run.id, "cancel-1");
      throw new Error("provider 503 unavailable");
    } };
    const worker = new AgentWorker({ workerId: "worker-1", runtime, engine, reconcileOutstanding: reconcile });
    const result = await worker.runOnce();
    expect(result?.status).toBe("cancelled");
    expect(reconcile).toHaveBeenCalled();
  });
});