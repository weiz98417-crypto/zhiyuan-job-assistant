import { describe, expect, it, vi } from "vitest";
import {
  DurableAgentRunService,
  InMemoryAgentRunStore,
} from "@/lib/agent/runtime/durable-agent-run";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";

describe("Agent Worker recovery", () => {
  it("requeues a transient provider failure and completes on the next safe attempt", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-1" },
      {
        requestId: "request-1",
        conversationId: 42,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
      },
    );
    let executions = 0;
    const engine = {
      execute: async () => {
        executions += 1;
        if (executions === 1) throw new Error("provider timeout");
        return { outcome: "succeeded" as const };
      },
    };

    await new AgentWorker({ workerId: "worker-a", runtime, engine }).runOnce();
    await new AgentWorker({ workerId: "worker-b", runtime, engine }).runOnce();
    const completed = await runtime.getRun({ userId: "user-1" }, created.run.id);

    expect({ executions, status: completed?.status }).toEqual({ executions: 2, status: "succeeded" });
  });

  it("resumes the original durable input after an orchestrator failure", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-resume-input" },
      {
        requestId: "request-resume-input",
        conversationId: 142,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的完整简历并总结优势" },
      },
    );
    const receivedInputs: string[] = [];
    const receivedContexts: string[][] = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: (input) => (async function* () {
        receivedInputs.push(input.content);
        receivedContexts.push(input.messages.map((message) => message.content));
        if (receivedInputs.length === 1) {
          yield { type: "error", message: "tool temporary issue" };
          return;
        }
        yield { type: "text", content: "已完成简历总结。" };
      })(),
    });

    await new AgentWorker({ workerId: "worker-input-a", runtime, engine }).runOnce();
    await new AgentWorker({ workerId: "worker-input-b", runtime, engine }).runOnce();
    const completed = await runtime.getRun({ userId: "user-resume-input" }, created.run.id);

    expect(receivedInputs).toEqual([
      "读取我的完整简历并总结优势",
      "读取我的完整简历并总结优势",
    ]);
    expect(receivedContexts[1]?.join("\n")).toContain("RECOVERY action=safe_tool_replan");
    expect(completed?.status).toBe("succeeded");
  });

  it("runs with bounded concurrency and drains without claiming more work", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    for (let index = 0; index < 3; index += 1) {
      await runtime.createRun(
        { userId: `user-${index}` },
        {
          requestId: `request-${index}`,
          conversationId: index + 1,
          taskType: "resume_query",
          agentId: "resume",
          input: { content: `读取简历 ${index}` },
        },
      );
    }
    const releases: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    let executions = 0;
    const engine = {
      execute: async () => {
        executions += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active -= 1;
        return { outcome: "succeeded" as const };
      },
    };
    const worker = new AgentWorker({ workerId: "worker-a", runtime, engine });
    const running = worker.runForever({ concurrency: 2, pollIntervalMs: 5 });

    await vi.waitFor(() => expect(executions).toBe(2));
    worker.drain();
    releases.splice(0).forEach((release) => release());
    await running;

    expect(maxActive).toBe(2);
    expect(executions).toBe(2);
  });

  it("aborts a stalled model attempt at its deadline and requeues recovery", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-deadline" },
      {
        requestId: "request-deadline",
        conversationId: 99,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
      },
    );
    const engine = {
      execute: async ({ signal }: { signal: AbortSignal }) => new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("provider timeout")), { once: true });
      }),
    };
    const worker = new AgentWorker({
      workerId: "worker-deadline",
      runtime,
      engine,
      attemptDeadlineMs: 10,
    });

    await worker.runOnce();
    const run = await runtime.getRun({ userId: "user-deadline" }, created.run.id);

    expect(run?.status).toBe("queued");
  });

  it("terminates after bounded provider recovery instead of requeueing forever", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-bounded" },
      {
        requestId: "request-bounded",
        conversationId: 100,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
      },
    );
    let executions = 0;
    const engine = {
      execute: async () => {
        executions += 1;
        throw new Error("provider timeout");
      },
    };

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await new AgentWorker({ workerId: `worker-${attempt}`, runtime, engine }).runOnce();
    }
    const run = await runtime.getRun({ userId: "user-bounded" }, created.run.id);

    expect({ executions, status: run?.status }).toEqual({ executions: 4, status: "failed" });
  });

  it("treats a Gate-committed Run as normal waiting instead of a stale-owner failure", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-gate-worker" },
      {
        requestId: "request-gate-worker",
        conversationId: 101,
        taskType: "resume_edit",
        agentId: "resume",
        input: { content: "应用简历修改" },
      },
    );
    const engine = {
      execute: async ({ run }: { run: { id: string; fencingToken: number } }) => {
        await runtime.openGate({
          runId: run.id,
          workerId: "worker-gate",
          fencingToken: run.fencingToken,
          toolName: "apply_resume_edit_proposal",
          risk: "high",
          scopeHash: "scope-1",
          request: { proposalId: "proposal-1" },
        });
        return { outcome: "waiting_user" as const };
      },
    };

    const result = await new AgentWorker({ workerId: "worker-gate", runtime, engine }).runOnce();
    const persisted = await runtime.getRun({ userId: "user-gate-worker" }, created.run.id);

    expect(result?.status).toBe("waiting_user");
    expect(persisted?.status).toBe("waiting_user");
  });

  it("finishes cancellation when the user cancels at the execution safe point", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-cancel-safe-point" },
      {
        requestId: "request-cancel-safe-point",
        conversationId: 102,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
      },
    );
    const engine = {
      execute: async ({ run }: { run: { id: string } }) => {
        await runtime.requestCancel(
          { userId: "user-cancel-safe-point" },
          run.id,
          "cancel-safe-point",
        );
        return { outcome: "succeeded" as const };
      },
    };

    const result = await new AgentWorker({ workerId: "worker-cancel-safe-point", runtime, engine }).runOnce();
    const persisted = await runtime.getRun({ userId: "user-cancel-safe-point" }, created.run.id);

    expect(result?.status).toBe("cancelled");
    expect(persisted?.status).toBe("cancelled");
  });

  it("aborts the in-flight attempt when its run is paused", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "user-pause-abort" };
    const created = await runtime.createRun(principal, {
      requestId: "request-pause-abort",
      conversationId: 104,
      taskType: "resume_query",
      agentId: "resume",
      input: { content: "读取我的简历" },
    });
    let started = false;
    let aborted = false;
    const engine = {
      execute: async ({ signal }: { signal: AbortSignal }) => new Promise<never>((_resolve, reject) => {
        started = true;
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("paused"));
        }, { once: true });
      }),
    };
    const worker = new AgentWorker({
      workerId: "worker-pause-abort",
      runtime,
      engine,
      runStatusPollMs: 5,
    });

    const running = worker.runOnce();
    await vi.waitFor(() => expect(started).toBe(true));
    await runtime.requestPause(principal, created.run.id, "pause-1");
    const result = await running;

    expect(aborted).toBe(true);
    expect(result?.status).toBe("paused");
    expect((await runtime.getRun(principal, created.run.id))?.status).toBe("paused");
  });

  it("does not reject when another attempt owns the run after pause and resume", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "user-stale-attempt" };
    const created = await runtime.createRun(principal, {
      requestId: "request-stale-attempt",
      conversationId: 105,
      taskType: "resume_query",
      agentId: "resume",
      input: { content: "读取我的简历" },
    });
    let reclaimedByOtherWorker = false;
    const engine = {
      execute: async ({ run }: { run: { id: string; fencingToken: number } }) => {
        await runtime.requestPause(principal, run.id, "pause-mid");
        await runtime.resumeRun(principal, run.id, "resume-mid");
        const reclaimed = await runtime.claimNextRun({ workerId: "worker-other" });
        reclaimedByOtherWorker = reclaimed?.id === run.id && reclaimed.fencingToken !== run.fencingToken;
        return { outcome: "succeeded" as const };
      },
    };
    const worker = new AgentWorker({
      workerId: "worker-stale-attempt",
      runtime,
      engine,
      runStatusPollMs: 60_000,
    });

    await expect(worker.runOnce()).resolves.toBeNull();

    expect(reclaimedByOtherWorker).toBe(true);
  });

  it("claims and completes the run again after a fast pause and resume", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "user-fast-resume" };
    const created = await runtime.createRun(principal, {
      requestId: "request-fast-resume",
      conversationId: 106,
      taskType: "resume_query",
      agentId: "resume",
      input: { content: "读取我的简历" },
    });
    let started = false;
    const pausingEngine = {
      execute: async ({ signal }: { signal: AbortSignal }) => new Promise<never>((_resolve, reject) => {
        started = true;
        signal.addEventListener("abort", () => reject(new Error("paused")), { once: true });
      }),
    };
    const firstWorker = new AgentWorker({
      workerId: "worker-fast-resume-a",
      runtime,
      engine: pausingEngine,
      runStatusPollMs: 5,
    });
    const firstAttempt = firstWorker.runOnce();
    await vi.waitFor(() => expect(started).toBe(true));
    await runtime.requestPause(principal, created.run.id, "pause-fast");
    expect((await firstAttempt)?.status).toBe("paused");

    await runtime.resumeRun(principal, created.run.id, "resume-fast");
    const secondResult = await new AgentWorker({
      workerId: "worker-fast-resume-b",
      runtime,
      engine: { execute: async () => ({ outcome: "succeeded" as const }) },
    }).runOnce();

    expect(secondResult?.status).toBe("succeeded");
    expect((await runtime.getRun(principal, created.run.id))?.status).toBe("succeeded");
  });

  it("keeps claiming after one task fails unexpectedly", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const createdIds: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const created = await runtime.createRun(
        { userId: `user-loop-${index}` },
        {
          requestId: `request-loop-${index}`,
          conversationId: 110 + index,
          taskType: "resume_query",
          agentId: "resume",
          input: { content: `读取简历 ${index}` },
        },
      );
      createdIds.push(created.run.id);
    }
    let claims = 0;
    const flakyRuntime = new Proxy(runtime, {
      get(target, property) {
        if (property === "claimNextRun") {
          return async (command: { workerId: string }) => {
            claims += 1;
            if (claims === 1) throw new Error("claim transport blip");
            return target.claimNextRun(command);
          };
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as DurableAgentRunService;
    const engine = { execute: async () => ({ outcome: "succeeded" as const }) };
    const errors: string[] = [];
    const worker = new AgentWorker({
      workerId: "worker-loop",
      runtime: flakyRuntime,
      engine,
      onTaskError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
    });
    const running = worker.runForever({ concurrency: 1, pollIntervalMs: 5 });

    await vi.waitFor(async () => {
      const statuses = await Promise.all(
        createdIds.map(async (runId, index) => (await runtime.getRun({ userId: `user-loop-${index}` }, runId))?.status),
      );
      expect(statuses).toEqual(["succeeded", "succeeded"]);
    });
    worker.drain();
    await running;

    expect(errors).toContain("claim transport blip");
  });

  it("automatically reconciles uncertain attempts before model execution", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-auto-reconcile" },
      {
        requestId: "request-auto-reconcile",
        conversationId: 103,
        taskType: "resume_edit",
        agentId: "resume",
        input: { content: "继续应用简历修改" },
      },
    );
    let executions = 0;
    const worker = new AgentWorker({
      workerId: "worker-auto-reconcile",
      runtime,
      engine: {
        execute: async () => {
          executions += 1;
          return { outcome: "succeeded" as const };
        },
      },
      reconcileOutstanding: async () => ({ resolved: 0, unresolved: 1 }),
    });

    const result = await worker.runOnce();
    const persisted = await runtime.getRun({ userId: "user-auto-reconcile" }, created.run.id);

    expect(executions).toBe(0);
    expect(result?.status).toBe("blocked");
    expect(persisted?.status).toBe("blocked");

    const events = await runtime.listEvents({ userId: "user-auto-reconcile" }, created.run.id, 0);
    expect(events.some((event) => event.type === "run.blocked")).toBe(true);
  });

  it("accepts a recovery retry only through an explicit recovery action", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-blocked-recovery" },
      {
        requestId: "request-blocked-recovery",
        conversationId: 104,
        taskType: "resume_edit",
        agentId: "resume",
        input: { content: "继续应用简历修改" },
      },
    );
    let unresolved = 1;
    const worker = new AgentWorker({
      workerId: "worker-blocked-recovery",
      runtime,
      engine: { execute: async () => ({ outcome: "succeeded" as const }) },
      reconcileOutstanding: async () => ({ resolved: 0, unresolved }),
    });

    await worker.runOnce();
    const blocked = await runtime.getRun({ userId: "user-blocked-recovery" }, created.run.id);
    expect(blocked?.status).toBe("blocked");

    unresolved = 0;
    await runtime.requestRecovery({ userId: "user-blocked-recovery" }, created.run.id, "retry_reconcile", "recovery-1");
    await new AgentWorker({ workerId: "worker-blocked-recovery-2", runtime, engine: { execute: async () => ({ outcome: "succeeded" as const }) }, reconcileOutstanding: async () => ({ resolved: 1, unresolved: 0 }) }).runOnce();
    const recovered = await runtime.getRun({ userId: "user-blocked-recovery" }, created.run.id);
    expect(recovered?.status).toBe("succeeded");
  });

});
