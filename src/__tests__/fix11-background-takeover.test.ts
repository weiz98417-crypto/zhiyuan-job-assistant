import { describe, expect, it } from "vitest";
import { createBackgroundToolHandlers } from "@/lib/agent/runtime/background-tool-handlers";
import { AgentBackgroundJobService, InMemoryAgentBackgroundJobStore } from "@/lib/agent/runtime/agent-background-job";
import { AgentBackgroundJobWorker } from "@/lib/agent/runtime/agent-background-job-worker";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { ToolRegistry } from "@/lib/agent/tools/registry";

describe("FIX-11 background takeover fencing", () => {
  it("refreshes background context after Run takeover and rejects the stale Attempt", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix11-takeover-user" };
    const { run: created } = await runtime.createRun(principal, {
      requestId: "fix11-takeover-request",
      conversationId: null,
      taskType: "general_chat",
      agentId: "general",
      input: { content: "后台执行" },
    });
    const first = await runtime.claimNextRun({
      workerId: "run-worker-a",
      now: new Date("2026-10-27T10:00:00.000Z"),
      leaseMs: 30_000,
    });
    const attempts = new InMemoryToolAttemptStore((runId, userId) => runtime.getRun({ userId }, runId));
    const begun = await attempts.beginAttempt({
      principal,
      runId: created.id,
      workerId: first!.ownerId!,
      fencingToken: first!.fencingToken,
      toolName: "background_probe",
      args: { probe: true },
      argsHash: "probe-hash",
      idempotencyKey: "probe-idempotency",
      capability: null,
    });
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    await jobs.createJob(principal, {
      id: "fix11-takeover-job",
      runId: created.id,
      toolAttemptId: begun.attempt.id,
      jobType: "background_probe",
      handle: { args: { probe: true }, allowlist: ["background_probe"] },
    });

    const takeover = await runtime.claimNextRun({
      workerId: "run-worker-b",
      now: new Date("2026-10-27T10:00:31.000Z"),
      leaseMs: 30_000,
    });
    expect(takeover).toMatchObject({ ownerId: "run-worker-b", fencingToken: 2 });

    let handlerWorkerId: string | undefined;
    const registry = new ToolRegistry();
    registry.register({
      name: "background_probe",
      description: "Probe background fencing",
      category: "query",
      parameters: {},
      capability: {
        risk: "low",
        deadlineClass: "background",
        deadlineMs: 2_000,
        cancellation: "cooperative",
        idempotency: "request_key",
        reconciliation: "none",
        verification: "none",
        backgroundCapable: true,
        workerExecution: "background",
      },
      handler: async (_args, context) => {
        handlerWorkerId = context?.workerId;
        return { success: true, data: { owner: context?.workerId } };
      },
      formatResult: (result) => JSON.stringify(result.data),
    });
    registry.seal();

    const worker = new AgentBackgroundJobWorker({
      workerId: "background-worker",
      jobs,
      handlers: createBackgroundToolHandlers(registry, runtime, attempts),
    });
    const result = await worker.runOnce();
    expect(result?.status).toBe("succeeded");
    expect(handlerWorkerId).toBe("run-worker-b");

    await expect(attempts.finishAttempt(begun.attempt.id, {
      workerId: "run-worker-a",
      fencingToken: first!.fencingToken,
      status: "succeeded",
      effectState: "verified",
      result: { success: true, data: { stale: true } },
      observation: null,
    })).rejects.toThrow("Stale Tool Attempt owner");

    const rebound = await attempts.markAttemptRunning(begun.attempt.id, {
      workerId: takeover!.ownerId!,
      fencingToken: takeover!.fencingToken,
      effectState: "not_dispatched",
    });
    expect(rebound).toMatchObject({ workerId: "run-worker-b", fencingToken: 2, status: "running" });
  });
});
