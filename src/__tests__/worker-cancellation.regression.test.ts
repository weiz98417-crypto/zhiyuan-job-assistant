import { describe, expect, it, vi } from "vitest";
import { AgentWorker, type AgentRunExecutionEngine } from "@/lib/agent/runtime/agent-worker";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

async function setup(engine: AgentRunExecutionEngine, attemptDeadlineMs = 60_000) {
  const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
  await runtime.createRun({ userId: "user-1" }, {
    requestId: "req-1", conversationId: 1, taskType: "general_chat", agentId: "general",
    input: { content: "hi" },
  });
  const worker = new AgentWorker({ workerId: "worker-1", runtime, engine, attemptDeadlineMs });
  return { runtime, worker };
}

describe("ticket 07 B: worker cancellation contract", () => {
  it("does not crash runOnce when recovery writes hit a stale owner (run reclaimed)", async () => {
    const engine: AgentRunExecutionEngine = { execute: async () => { throw new Error("provider 503 unavailable"); } };
    const { runtime, worker } = await setup(engine);
    const original = runtime.recordEvent.bind(runtime);
    vi.spyOn(runtime, "recordEvent").mockImplementation(async (command) => {
      if (command.type === "run.recovery_decided") throw new Error("Stale Agent Run owner");
      return original(command);
    });
    await expect(worker.runOnce()).resolves.toBeDefined();
  });

  it("classifies a deadline abort as recoverable (queued), not cancelled", async () => {
    const engine: AgentRunExecutionEngine = {
      execute: ({ signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    };
    const { worker } = await setup(engine, 30);
    const result = await worker.runOnce();
    expect(result?.status).toBe("queued");
  });
});