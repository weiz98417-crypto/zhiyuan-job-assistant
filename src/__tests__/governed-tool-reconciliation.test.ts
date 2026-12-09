import { describe, expect, it, vi } from "vitest";
import { GovernedToolAttemptExecutor, type ToolAttemptRecord } from "@/lib/agent/runtime/governed-tool-attempt";
import { hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";

function attempt(overrides: Partial<ToolAttemptRecord> = {}): ToolAttemptRecord {
  const args = overrides.args || { text: "hello" };
  return {
    id: "attempt-1",
    runId: "run-1",
    userId: "user-1",
    sequence: 1,
    toolName: "create_resume_draft",
    args,
    argsHash: hashToolInput(args),
    idempotencyKey: "idem-1",
    capability: null,
    status: "reconciling",
    effectState: "unknown",
    result: null,
    observation: null,
    workerId: "worker-1",
    fencingToken: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Governed tool reconciliation", () => {
  it("turns a not_dispatched attempt into failed instead of blocking", async () => {
    const finishAttempt = vi.fn(async (id: string, patch: Record<string, unknown>) => attempt({
      id, status: patch.status as ToolAttemptRecord["status"], effectState: patch.effectState as ToolAttemptRecord["effectState"],
    }));
    const store = {
      listUncertainAttempts: async () => [attempt({ effectState: "not_dispatched" })],
      finishAttempt,
    };
    const executor = new GovernedToolAttemptExecutor({} as never, store as never);

    const result = await executor.reconcileOutstanding({
      principal: { userId: "user-1" }, runId: "run-1", workerId: "worker-1", fencingToken: 1,
    });

    expect(result).toEqual({ resolved: 1, unresolved: 0, unresolvedAttempts: [] });
    expect(finishAttempt).toHaveBeenCalledWith("attempt-1", expect.objectContaining({ status: "failed", effectState: "not_dispatched" }));
  });

  it("reports unknown effects as unresolved instead of pretending they are waiting for the user", async () => {
    const store = {
      listUncertainAttempts: async () => [attempt()],
      finishAttempt: vi.fn(async (id: string, patch: Record<string, unknown>) => attempt({
        id, status: patch.status as ToolAttemptRecord["status"], effectState: patch.effectState as ToolAttemptRecord["effectState"],
      })),
    };
    const registry = {
      reconcile: async () => ({ state: "unknown" as const, summary: "无法确认" }),
    };
    const executor = new GovernedToolAttemptExecutor(registry as never, store as never);

    const result = await executor.reconcileOutstanding({
      principal: { userId: "user-1" }, runId: "run-1", workerId: "worker-1", fencingToken: 1,
    });

    expect(result.unresolved).toBe(1);
    expect(result.unresolvedAttempts).toEqual([{ id: "attempt-1", toolName: "create_resume_draft", effectState: "unknown" }]);
  });

  it("abandons unknown effects only when the user explicitly chose abandon_and_continue", async () => {
    const finishAttempt = vi.fn(async (id: string, patch: Record<string, unknown>) => attempt({
      id, status: patch.status as ToolAttemptRecord["status"], effectState: patch.effectState as ToolAttemptRecord["effectState"],
    }));
    const store = {
      listUncertainAttempts: async () => [attempt()],
      finishAttempt,
    };
    const registry = { reconcile: async () => ({ state: "unknown" as const, summary: "无法确认" }) };
    const executor = new GovernedToolAttemptExecutor(registry as never, store as never);

    const result = await executor.reconcileOutstanding({
      principal: { userId: "user-1" }, runId: "run-1", workerId: "worker-1", fencingToken: 1, abandonUnknown: true,
    });

    expect(result).toEqual({ resolved: 1, unresolved: 0, unresolvedAttempts: [] });
    expect(finishAttempt).toHaveBeenCalledWith("attempt-1", expect.objectContaining({ status: "failed", effectState: "unknown" }));
  });
});
