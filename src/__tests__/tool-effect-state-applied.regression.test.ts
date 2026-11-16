import { describe, expect, it } from "vitest";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { ToolRegistry } from "@/lib/agent/tools/registry";

describe("successful unverified writes", () => {
  it("records effectState applied instead of not_executed", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "remember_fact",
      description: "candidate write without read-back verification",
      category: "action",
      parameters: {},
      capability: {
        risk: "medium",
        deadlineClass: "verified_write",
        deadlineMs: 5_000,
        cancellation: "after_dispatch_reconcile",
        idempotency: "request_key",
        reconciliation: "manual",
        verification: "none",
        backgroundCapable: false,
        workerExecution: "server",
      },
      handler: async () => ({ success: true, data: { candidateId: 1 } }),
      formatResult: (result) => JSON.stringify(result.data),
    });
    registry.seal();

    const executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore());
    const outcome = await executor.execute({
      principal: { userId: "effect-owner" },
      runId: "effect-run",
      workerId: "effect-worker",
      fencingToken: 1,
      toolName: "remember_fact",
      args: {},
      allowlist: ["remember_fact"],
      signal: new AbortController().signal,
    });

    expect(outcome.attempt).toMatchObject({ status: "succeeded", effectState: "applied" });
  });
});
