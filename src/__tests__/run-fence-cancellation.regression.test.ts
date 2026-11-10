import { describe, expect, it } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

async function claimedRun() {
  const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
  await runtime.createRun({ userId: "user-1" }, {
    requestId: "req-1",
    conversationId: 1,
    taskType: "general_chat",
    agentId: "general",
    input: { content: "hi" },
  });
  const run = await runtime.claimNextRun({ workerId: "worker-1" });
  return { runtime, run: run! };
}

describe("ticket 07 A: cancellation write fence", () => {
  it("allows writes during running with a matching epoch", async () => {
    const { runtime, run } = await claimedRun();
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken,
      executionEpoch: run.executionEpoch, type: "run.test", payload: {},
    })).resolves.toBeTruthy();
  });

  it("rejects old-epoch event writes after the worker bumps the epoch on cancel", async () => {
    const { runtime, run } = await claimedRun();
    await runtime.requestCancel({ userId: "user-1" }, run.id, "cancel-1");
    const oldEpoch = run.executionEpoch;
    const newEpoch = await runtime.bumpExecutionEpoch({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken });
    expect(newEpoch).toBe(oldEpoch + 1);
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken,
      executionEpoch: oldEpoch, type: "run.old", payload: {},
    })).rejects.toThrow("Stale");
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken,
      executionEpoch: newEpoch, type: "run.new", payload: {},
    })).resolves.toBeTruthy();
  });

  it("rejects old-epoch checkpoint writes after the epoch bump", async () => {
    const { runtime, run } = await claimedRun();
    await runtime.requestCancel({ userId: "user-1" }, run.id, "cancel-1");
    const oldEpoch = run.executionEpoch;
    await runtime.bumpExecutionEpoch({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken });
    await expect(runtime.saveCheckpoint({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken,
      executionEpoch: oldEpoch, boundary: "model_interrupted", context: {}, plan: {}, budgets: {}, factRefs: [],
    })).rejects.toThrow("Stale");
  });

  it("rejects event writes with a stale fencing token", async () => {
    const { runtime, run } = await claimedRun();
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken + 99, type: "run.stale", payload: {},
    })).rejects.toThrow("Stale");
  });

  it("still allows the gate-opener waiting_user finalization branch", async () => {
    const { runtime, run } = await claimedRun();
    await runtime.transitionRun({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, nextStatus: "waiting_user" });
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, type: "run.gate", payload: {},
    })).resolves.toBeTruthy();
  });

  it("rejects a bump from a stale owner/token", async () => {
    const { runtime, run } = await claimedRun();
    await expect(runtime.bumpExecutionEpoch({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken + 99 }))
      .rejects.toThrow("Stale");
  });
});

describe("ticket 20 F9: waiting_user workerId binding + assertWriteFence", () => {
  const gateCommand = (run: { id: string; fencingToken: number }) => ({
    runId: run.id,
    workerId: "worker-1",
    fencingToken: run.fencingToken,
    toolName: "update_profile",
    risk: "high",
    scopeHash: "scope-f9",
    request: { toolName: "update_profile", args: {} },
  });

  it("rejects a different worker's event/checkpoint writes during waiting_user", async () => {
    const { runtime, run } = await claimedRun();
    await runtime.transitionRun({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, nextStatus: "waiting_user" });
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken, type: "run.intruder", payload: {},
    })).rejects.toThrow("Stale");
    await expect(runtime.saveCheckpoint({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken,
      boundary: "after_model", context: {}, plan: {}, budgets: {}, factRefs: [],
    })).rejects.toThrow("Stale");
  });

  it("binds the gate-opener branch to the worker that opened the gate", async () => {
    const { runtime, run } = await claimedRun();
    await runtime.openGate(gateCommand(run));
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, type: "run.gate_finalization", payload: {},
    })).resolves.toBeTruthy();
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken, type: "run.intruder", payload: {},
    })).rejects.toThrow("Stale");
    await expect(runtime.saveCheckpoint({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken,
      boundary: "model_interrupted", context: {}, plan: {}, budgets: {}, factRefs: [],
    })).rejects.toThrow("Stale");
  });

  it("invalidates the old gate opener once another worker reclaims the run", async () => {
    const { runtime, run } = await claimedRun();
    const gate = await runtime.openGate(gateCommand(run));
    await runtime.respondGate({ userId: "user-1" }, gate.id, "gate-response-f9", "approved");
    const reclaimed = await runtime.claimNextRun({ workerId: "worker-2" });
    expect(reclaimed?.id).toBe(run.id);
    expect(reclaimed!.fencingToken).toBeGreaterThan(run.fencingToken);
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, type: "run.old_opener", payload: {},
    })).rejects.toThrow("Stale");
  });

  it("assertWriteFence mirrors the event fence for the owning worker", async () => {
    const { runtime, run } = await claimedRun();
    await expect(runtime.assertWriteFence({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, executionEpoch: run.executionEpoch,
    })).resolves.toBeUndefined();
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken }))
      .rejects.toThrow("Stale");
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken + 1 }))
      .rejects.toThrow("Stale");
    await expect(runtime.assertWriteFence({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, executionEpoch: run.executionEpoch + 1,
    })).rejects.toThrow("Stale");
  });

  it("assertWriteFence accepts the gate opener during waiting_user and rejects other workers", async () => {
    const { runtime, run } = await claimedRun();
    await runtime.openGate(gateCommand(run));
    await expect(runtime.assertWriteFence({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, executionEpoch: run.executionEpoch,
    })).resolves.toBeUndefined();
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken }))
      .rejects.toThrow("Stale");
  });
});