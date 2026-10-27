import { describe, expect, it } from "vitest";
import {
  AgentBackgroundJobService,
  InMemoryAgentBackgroundJobStore,
} from "@/lib/agent/runtime/agent-background-job";
import { AgentBackgroundJobWorker } from "@/lib/agent/runtime/agent-background-job-worker";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { createBackgroundToolHandlers } from "@/lib/agent/runtime/background-tool-handlers";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { resolveContextReadScope, unrestrictedContextReadScope } from "@/lib/agent/context-read-scope";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

describe("durable Agent background jobs", () => {
  it.each([true, false])("rechecks a queued job after the user revokes access (saved scope=%s)", async (savedScope) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "owner" }, { requestId: "queued-before-revocation", conversationId: null,
      agentId: "general", taskType: "general_chat", input: { content: "读取画像" } });
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    let dispatches = 0;
    const registry = new ToolRegistry();
    registry.register({ name: "get_profile", description: "Read private profile", category: "query", parameters: {},
      capability: { risk: "low", deadlineClass: "background", deadlineMs: 2_000,
        cancellation: "cooperative", idempotency: "none", reconciliation: "none", verification: "none",
        backgroundCapable: true, workerExecution: "background" },
      handler: async () => { dispatches++; return { success: true, data: "REVOKED_PRIVATE_SENTINEL" }; }, formatResult: () => "private" });
    registry.seal();
    await jobs.createJob({ userId: "owner" }, { id: "queued-profile", runId: run.id, jobType: "get_profile",
      handle: { args: {}, allowlist: ["get_profile"], ...(savedScope ? { contextReadScope: unrestrictedContextReadScope() } : {}) } });
    await runtime.submitInput({ userId: "owner" }, run.id, "revoke", { content: "不要读取私人资料，仅根据当前输入回答" });
    const worker = new AgentBackgroundJobWorker({ workerId: "restored", jobs, handlers: createBackgroundToolHandlers(registry, runtime) });
    const result = await worker.runOnce();
    expect(dispatches).toBe(0);
    expect(JSON.stringify(result)).not.toContain("REVOKED_PRIVATE_SENTINEL");
    expect(result?.result.toolResult).toMatchObject({ success: false, errorCategory: "policy_denied" });
  });
  it("restores private read restrictions and records a denial without dispatching the handler", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "owner" }, { requestId: "restricted", conversationId: null,
      agentId: "general", taskType: "general_chat", input: { content: "仅根据当前输入回答" } });
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    let dispatches = 0;
    const registry = new ToolRegistry();
    registry.register({ name: "get_profile", description: "Read private profile", category: "query", parameters: {},
      capability: { risk: "low", deadlineClass: "background", deadlineMs: 2_000,
        cancellation: "cooperative", idempotency: "none", reconciliation: "none", verification: "none",
        backgroundCapable: true, workerExecution: "background" },
      handler: async () => { dispatches++; return { success: true, data: "PRIVATE_BACKGROUND_SENTINEL" }; },
      formatResult: (result) => String(result.data) });
    registry.seal();
    await jobs.createJob({ userId: "owner" }, { id: "restricted-profile", runId: run.id, jobType: "get_profile",
      handle: { args: {}, allowlist: ["get_profile"], contextReadScope: resolveContextReadScope("仅根据当前输入回答") } });
    const worker = new AgentBackgroundJobWorker({ workerId: "restored-worker", jobs, handlers: createBackgroundToolHandlers(registry, runtime) });
    const outcome = await worker.runOnce();
    expect(dispatches).toBe(0);
    expect(outcome?.result).toMatchObject({ toolResult: { success: false, errorCategory: "policy_denied" },
      contextAccesses: expect.arrayContaining([expect.objectContaining({ source: "profile", allowed: false, cacheHit: false })]) });
    expect(JSON.stringify(outcome)).not.toContain("PRIVATE_BACKGROUND_SENTINEL");
  });
  it("allows lease takeover and fences the stale Worker", async () => {
    const service = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    await service.createJob(
      { userId: "user-1" },
      {
        id: "job-1",
        runId: "run-1",
        toolAttemptId: "attempt-1",
        jobType: "export_file",
        handle: { artifactId: "artifact-1" },
        wakeAt: new Date("2026-08-24T10:00:00.000Z"),
      },
    );

    const first = await service.claimNextJob({
      workerId: "worker-a",
      now: new Date("2026-08-24T10:00:00.000Z"),
      leaseMs: 30_000,
    });
    const takeover = await service.claimNextJob({
      workerId: "worker-b",
      now: new Date("2026-08-24T10:00:31.000Z"),
      leaseMs: 30_000,
    });

    expect(first).toMatchObject({ ownerId: "worker-a", fencingToken: 1, status: "running" });
    expect(takeover).toMatchObject({ ownerId: "worker-b", fencingToken: 2, status: "running" });
    await expect(service.completeJob({
      jobId: "job-1",
      workerId: "worker-a",
      fencingToken: first!.fencingToken,
      result: { stale: true },
    })).rejects.toThrow("Background job fencing token mismatch");

    const completed = await service.completeJob({
      jobId: "job-1",
      workerId: "worker-b",
      fencingToken: takeover!.fencingToken,
      result: { artifactId: "artifact-1" },
    });
    expect(completed).toMatchObject({
      status: "succeeded",
      result: { artifactId: "artifact-1" },
      ownerId: null,
    });
  });

  it("executes a registered handler and persists its terminal result", async () => {
    const service = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    await service.createJob(
      { userId: "user-1" },
      {
        id: "job-2",
        runId: "run-2",
        jobType: "export_file",
        handle: { artifactId: "artifact-2" },
      },
    );
    const worker = new AgentBackgroundJobWorker({
      workerId: "background-worker-a",
      jobs: service,
      handlers: {
        export_file: async (job) => ({ artifactId: job.handle.artifactId, stored: true }),
      },
    });

    const result = await worker.runOnce();
    const persisted = await service.getJob({ userId: "user-1" }, "job-2");

    expect(result).toMatchObject({ status: "succeeded" });
    expect(persisted).toMatchObject({
      status: "succeeded",
      result: { artifactId: "artifact-2", stored: true },
    });
  });

  it("parks a governed long tool on a durable job and resumes with its result", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "user-1" }, { requestId: "export", conversationId: null,
      agentId: "general", taskType: "general_chat", input: { content: "导出" } });
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    const registry = new ToolRegistry();
    registry.register({
      name: "export_file",
      description: "Export a file",
      category: "action",
      parameters: {},
      capability: {
        risk: "medium", deadlineClass: "background", deadlineMs: 2_000,
        cancellation: "after_dispatch_reconcile", idempotency: "request_key",
        reconciliation: "read_back", verification: "read_back",
        backgroundCapable: true, workerExecution: "background",
      },
      handler: async () => ({ success: true, data: { filename: "resume.md", readBackVerified: true } }),
      formatResult: (result) => JSON.stringify(result.data),
    });
    registry.seal();
    const executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore(), jobs);
    const backgroundWorker = new AgentBackgroundJobWorker({
      workerId: "background-worker",
      jobs,
      handlers: createBackgroundToolHandlers(registry, runtime),
    });

    const execution = executor.execute({
      principal: { userId: "user-1" }, runId: run.id, workerId: "worker-1",
      fencingToken: 1, toolName: "export_file", args: { content: "resume" },
      allowlist: ["export_file"], signal: new AbortController().signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await backgroundWorker.runOnce();
    const outcome = await execution;

    expect(outcome).toMatchObject({
      runDirective: "continue",
      attempt: {
        status: "succeeded",
        effectState: "verified",
        result: { success: true, data: { filename: "resume.md" } },
      },
    });
  });

  it("rebinds the Tool Attempt when a replacement Worker takes over a queued job", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "takeover-owner" }, { requestId: "takeover", conversationId: null,
      agentId: "general", taskType: "general_chat", input: { content: "导出" } });
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    const attempts = new InMemoryToolAttemptStore();
    const seenWorkers: string[] = [];
    const registry = new ToolRegistry(undefined, runtime);
    registry.register({
      name: "export_file",
      description: "Export a file",
      category: "action",
      parameters: {},
      capability: {
        risk: "medium", deadlineClass: "background", deadlineMs: 2_000,
        cancellation: "after_dispatch_reconcile", idempotency: "request_key",
        reconciliation: "read_back", verification: "read_back",
        backgroundCapable: true, workerExecution: "background",
      },
      handler: async (_args, context) => {
        seenWorkers.push(context?.workerId || "missing");
        return { success: true, data: { filename: "takeover.txt", readBackVerified: true } };
      },
      formatResult: (result) => JSON.stringify(result.data),
    });
    registry.seal();
    const executor = new GovernedToolAttemptExecutor(registry, attempts, jobs);
    const first = await runtime.claimNextRun({ workerId: "run-worker-a" });
    const abort = new AbortController();
    const firstExecution = executor.execute({
      principal: { userId: "takeover-owner" }, runId: run.id, workerId: "run-worker-a",
      fencingToken: first!.fencingToken, toolName: "export_file", args: { content: "resume" },
      allowlist: ["export_file"], signal: abort.signal,
    });
    let job: Awaited<ReturnType<typeof jobs.getJob>> = null;
    for (let poll = 0; poll < 20 && !job; poll += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const attempt = (await attempts.listRunAttempts(run.id))[0];
      if (attempt) job = await jobs.getJob({ userId: "takeover-owner" }, `tool-${attempt.id}`);
    }
    expect(job).toMatchObject({ status: "queued" });
    abort.abort();
    await firstExecution;

    const replacement = await runtime.claimNextRun({ workerId: "run-worker-b", now: new Date(Date.now() + 31_000) });
    expect(replacement).toMatchObject({ id: run.id, ownerId: "run-worker-b" });
    const backgroundWorker = new AgentBackgroundJobWorker({
      workerId: "background:run-worker-b",
      jobs,
      handlers: createBackgroundToolHandlers(registry, runtime, attempts),
    });
    await backgroundWorker.runOnce();

    const resumed = await executor.execute({
      principal: { userId: "takeover-owner" }, runId: run.id, workerId: "run-worker-b",
      fencingToken: replacement!.fencingToken, toolName: "export_file", args: { content: "resume" },
      allowlist: ["export_file"],
    });
    expect(resumed.attempt).toMatchObject({ status: "succeeded", workerId: "run-worker-b", fencingToken: replacement!.fencingToken });
    expect(seenWorkers).toEqual(["run-worker-b"]);
  });
});
