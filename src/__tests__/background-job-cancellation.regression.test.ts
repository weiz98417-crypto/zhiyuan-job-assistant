import { describe, expect, it } from "vitest";
import { AgentBackgroundJobWorker } from "@/lib/agent/runtime/agent-background-job-worker";
import { AgentBackgroundJobService, InMemoryAgentBackgroundJobStore } from "@/lib/agent/runtime/agent-background-job";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

describe("ticket 07 F: background job cancellation", () => {
  it("cancels a queued job when the run cancels without dispatching the handler", async () => {
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    await jobs.createJob({ userId: "user-1" }, { id: "job-1", runId: "run-1", jobType: "probe" });
    let dispatched = 0;
    const worker = new AgentBackgroundJobWorker({
      workerId: "worker-1", jobs, handlers: { probe: async () => { dispatched += 1; return {}; } },
    });
    const count = await jobs.cancelJobsForRun({ userId: "user-1" }, "run-1");
    expect(count).toBe(1);
    const result = await worker.runOnce();
    expect(result?.status).toBe("cancelled");
    expect(dispatched).toBe(0);
  });

  it("propagates run cancel to background jobs via the runtime hook", async () => {
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore(), (principal, runId) => jobs.cancelJobsForRun(principal, runId));
    const { run } = await runtime.createRun({ userId: "user-1" }, {
      requestId: "req-1", conversationId: 1, taskType: "general_chat", agentId: "general", input: { content: "hi" },
    });
    await jobs.createJob({ userId: "user-1" }, { id: "job-1", runId: run.id, jobType: "probe" });
    await runtime.requestCancel({ userId: "user-1" }, run.id, "cancel-1");
    const job = await jobs.getJob({ userId: "user-1" }, "job-1");
    expect(job?.status).toBe("cancel_requested");
  });

  it("does not retry a running job once its run cancels it", async () => {
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    await jobs.createJob({ userId: "user-1" }, { id: "job-1", runId: "run-1", jobType: "probe" });
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => { release = resolve; });
    const worker = new AgentBackgroundJobWorker({
      workerId: "worker-1", jobs, maxAttempts: 3, retryDelayMs: 1,
      handlers: { probe: async (_job, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
          blocker.then(resolve);
        });
        throw new Error("aborted");
      } },
    });
    const pending = worker.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await jobs.cancelJobsForRun({ userId: "user-1" }, "run-1");
    release();
    const result = await pending;
    expect(result?.status).toBe("cancelled");
  });
});