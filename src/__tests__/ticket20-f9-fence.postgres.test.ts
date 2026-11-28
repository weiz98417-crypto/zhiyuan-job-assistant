import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";

let fixture: PostgresFixture;
let runtime: DurableAgentRunService;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  runtime = new DurableAgentRunService(new PostgresAgentRunStore());
}, 40_000);

afterAll(async () => { await fixture?.close(); });
afterEach(() => { vi.useRealTimers(); });

async function claimedRun() {
  const userId = "ticket20-" + randomUUID();
  await fixture.database.query(
    "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','TICKET20','active')",
    [userId],
  );
  await runtime.createRun({ userId }, {
    requestId: "req-" + randomUUID(),
    conversationId: null,
    taskType: "general_chat",
    agentId: "general",
    input: { content: "hi" },
  });
  const run = await runtime.claimNextRun({ workerId: "worker-1" });
  return { userId, run: run! };
}

const gateCommand = (run: { id: string; fencingToken: number }) => ({
  runId: run.id,
  workerId: "worker-1",
  fencingToken: run.fencingToken,
  toolName: "update_profile",
  risk: "high",
  scopeHash: "scope-f9",
  request: { toolName: "update_profile", args: {} },
});

describe("ticket 20 F9: last_worker_id fence on real PostgreSQL", () => {
  it("claims a newly created run when the process clock lags PostgreSQL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2020-01-01T00:00:00.000Z"));
    const { run } = await claimedRun();
    expect(run).toBeTruthy();
    expect(run.status).toBe("running");
  });

  it("records last_worker_id on waiting_user transition and binds finalization writes", async () => {
    const { userId, run } = await claimedRun();
    await runtime.transitionRun({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, nextStatus: "waiting_user" });
    const row = (await fixture.database.query("SELECT last_worker_id, owner_id FROM agent_runs WHERE id=$1", [run.id])).rows[0];
    expect(row).toMatchObject({ last_worker_id: "worker-1", owner_id: null });
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, type: "run.finalization", payload: {},
    })).resolves.toBeTruthy();
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken, type: "run.intruder", payload: {},
    })).rejects.toThrow("Stale");
    await expect(runtime.saveCheckpoint({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken,
      boundary: "after_model", context: {}, plan: {}, budgets: {}, factRefs: [],
    })).rejects.toThrow("Stale");
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken }))
      .resolves.toBeUndefined();
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken }))
      .rejects.toThrow("Stale");
    expect((await runtime.listEvents({ userId }, run.id, 0)).some((event) => event.type === "run.intruder")).toBe(false);
  });

  it("records last_worker_id on openGate and rejects non-opener writes during waiting_user", async () => {
    const { run } = await claimedRun();
    await runtime.openGate(gateCommand(run));
    const row = (await fixture.database.query("SELECT last_worker_id, owner_id, status FROM agent_runs WHERE id=$1", [run.id])).rows[0];
    expect(row).toMatchObject({ last_worker_id: "worker-1", owner_id: null, status: "waiting_user" });
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken,
      executionEpoch: run.executionEpoch, type: "run.gate_finalization", payload: {},
    })).resolves.toBeTruthy();
    await expect(runtime.saveCheckpoint({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, executionEpoch: run.executionEpoch,
      boundary: "model_interrupted", context: {}, plan: {}, budgets: {}, factRefs: [],
    })).resolves.toBeTruthy();
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken, type: "run.intruder", payload: {},
    })).rejects.toThrow("Stale");
    await expect(runtime.assertWriteFence({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, executionEpoch: run.executionEpoch,
    })).resolves.toBeUndefined();
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-2", fencingToken: run.fencingToken }))
      .rejects.toThrow("Stale");
  });

  it("invalidates the old gate opener after reclaim by another worker", async () => {
    const { userId, run } = await claimedRun();
    const gate = await runtime.openGate(gateCommand(run));
    await runtime.respondGate({ userId }, gate.id, "gate-response-f9", "approved");
    const reclaimed = await runtime.claimNextRun({ workerId: "worker-2" });
    expect(reclaimed?.id).toBe(run.id);
    expect(reclaimed!.fencingToken).toBeGreaterThan(run.fencingToken);
    await expect(runtime.recordEvent({
      runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken, type: "run.old_opener", payload: {},
    })).rejects.toThrow("Stale");
    await expect(runtime.assertWriteFence({ runId: run.id, workerId: "worker-1", fencingToken: run.fencingToken }))
      .rejects.toThrow("Stale");
  });

  it("assertWriteFence enforces owner, token and epoch on the running branch", async () => {
    const { run } = await claimedRun();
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
});