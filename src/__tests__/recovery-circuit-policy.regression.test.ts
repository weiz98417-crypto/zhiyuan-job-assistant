import { describe, expect, it } from "vitest";
import {
  RuntimeCircuitBreaker, CircuitOpenError, isProviderFailure,
} from "@/lib/agent/runtime/runtime-circuit-breaker";
import { RecoverySupervisor, DEFAULT_RECOVERY_LIMITS, type RecoveryBudgetState } from "@/lib/agent/runtime/recovery-supervisor";
import type { AgentRuntimeObservation } from "@/lib/agent/runtime/observation";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

const observation = (category: AgentRuntimeObservation["category"]): AgentRuntimeObservation => ({
  category, stage: "model_attempt", retryability: "replan", effectState: "not_dispatched",
  fingerprint: `${category}:test`, userSafeSummary: "测试", diagnosticRef: "test",
  recoveryCapabilities: ["safe_tool_replan", "retry"],
});

describe("ticket 08: circuit breaker scope", () => {
  it("isolates circuits per user key", async () => {
    const breaker = new RuntimeCircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
    for (let i = 0; i < 2; i += 1) {
      await expect(breaker.execute("provider:userA", async () => { throw new Error("provider timeout"); }, isProviderFailure)).rejects.toThrow();
    }
    await expect(breaker.execute("provider:userA", async () => "ok", isProviderFailure)).rejects.toBeInstanceOf(CircuitOpenError);
    await expect(breaker.execute("provider:userB", async () => "ok", isProviderFailure)).resolves.toBe("ok");
  });

  it("does not count application/contract errors toward the circuit", async () => {
    const breaker = new RuntimeCircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
    for (let i = 0; i < 3; i += 1) {
      await expect(breaker.execute("provider:userA", async () => { throw new Error("contract unmet: criteria"); }, isProviderFailure)).rejects.toThrow();
    }
    await expect(breaker.execute("provider:userA", async () => "ok", isProviderFailure)).resolves.toBe("ok");
  });

  it("isProviderFailure counts provider/transport but not context overflow or contract errors", () => {
    expect(isProviderFailure(new Error("provider timeout"))).toBe(true);
    expect(isProviderFailure(new Error("429 rate limit"))).toBe(true);
    expect(isProviderFailure(new Error("503 overloaded"))).toBe(true);
    expect(isProviderFailure(new Error("context length exceeded"))).toBe(false);
    expect(isProviderFailure(new Error("contract unmet"))).toBe(false);
    expect(isProviderFailure(new Error("policy denied"))).toBe(false);
  });
});

describe("ticket 08: recovery budget", () => {
  it("fails unknown errors immediately instead of speculative replan", () => {
    const decision = new RecoverySupervisor().decide(observation("unknown"));
    expect(decision.action).toBe("fail");
    expect(decision.terminal).toBe(true);
  });

  it("terminates when the active wall budget is exhausted", () => {
    const budgets = { activeWallMs: DEFAULT_RECOVERY_LIMITS.activeWallMs } as RecoveryBudgetState;
    const decision = new RecoverySupervisor().decide(observation("provider"), budgets);
    expect(decision.terminal).toBe(true);
  });

  it("bounds active wall time to 10 minutes and model cycles to 12", () => {
    expect(DEFAULT_RECOVERY_LIMITS.activeWallMs).toBe(600_000);
    expect(DEFAULT_RECOVERY_LIMITS.modelCycles).toBe(12);
  });

  it("requeues recovery with a future wake_at backoff", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "user-1" }, {
      requestId: "req-1", conversationId: 1, taskType: "general_chat", agentId: "general", input: { content: "hi" },
    });
    const engine = { execute: async () => { throw new Error("provider timeout"); } };
    await new AgentWorker({ workerId: "worker-1", runtime, engine }).runOnce();
    const requeued = await runtime.getRun({ userId: "user-1" }, run.id);
    expect(requeued?.status).toBe("queued");
    expect(new Date(requeued!.wakeAt).getTime()).toBeGreaterThan(Date.now());
  });
});