import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentBackgroundJobWorker } from "@/lib/agent/runtime/agent-background-job-worker";
import { AgentBackgroundJobService, InMemoryAgentBackgroundJobStore } from "@/lib/agent/runtime/agent-background-job";
import { RuntimeResourceScheduler } from "@/lib/agent/runtime/runtime-resource-scheduler";
import { applyOptionalLlmJudge, reviewAgentRun } from "@/lib/agent/run-review";
import type { AgentRunRecord } from "@/lib/agent/run-ledger";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ticket 09 Q1: worker loops survive a single failed attempt", () => {
  it("AgentWorker.runForever backs off after a claim rejection and keeps polling", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const controller = new AbortController();
    const claim = vi.spyOn(runtime, "claimNextRun")
      .mockRejectedValueOnce(new Error("synthetic db hiccup"))
      .mockImplementation(async () => { controller.abort(); return null; });
    const worker = new AgentWorker({
      workerId: "ticket09-liveness", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime }),
    });
    await expect(worker.runForever({ concurrency: 1, pollIntervalMs: 1, signal: controller.signal }))
      .resolves.toBeUndefined();
    expect(claim).toHaveBeenCalledTimes(2);
  }, 10_000);

  it("background runForever backs off after a claim rejection and keeps polling", async () => {
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    const controller = new AbortController();
    const claim = vi.spyOn(jobs, "claimNextJob")
      .mockRejectedValueOnce(new Error("synthetic db hiccup"))
      .mockImplementation(async () => { controller.abort(); return null; });
    const worker = new AgentBackgroundJobWorker({ workerId: "ticket09-bg", jobs, handlers: {} });
    await expect(worker.runForever({ concurrency: 1, pollIntervalMs: 1, signal: controller.signal }))
      .resolves.toBeUndefined();
    expect(claim).toHaveBeenCalledTimes(2);
  }, 10_000);
});

describe("ticket 09 Q3: per-user fairness on write/ocr slots", () => {
  it("queues a second write from the same user while another user proceeds", async () => {
    const scheduler = new RuntimeResourceScheduler({ write: 2 });
    const gates = new Map<string, () => void>();
    const started: string[] = [];
    const operation = (label: string, userId: string) => scheduler.run("write", async () => {
      started.push(label);
      await new Promise<void>((resolve) => gates.set(label, resolve));
    }, undefined, userId);

    const a1 = operation("a1", "user-a");
    const a2 = operation("a2", "user-a");
    const b1 = operation("b1", "user-b");
    await vi.waitFor(() => expect(started).toEqual(["a1", "b1"]));
    gates.get("a1")!();
    await vi.waitFor(() => expect(started).toEqual(["a1", "b1", "a2"]));
    gates.get("a2")!();
    gates.get("b1")!();
    await Promise.all([a1, a2, b1]);
  });

  it("keeps browser globally serial across users", async () => {
    const scheduler = new RuntimeResourceScheduler();
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const operation = (userId: string) => scheduler.run("browser", async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
    }, undefined, userId);
    const first = operation("user-a");
    const second = operation("user-b");
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()!();
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()!();
    await Promise.all([first, second]);
    expect(maxActive).toBe(1);
  });
});

describe("ticket 09 Q4: retry budget uses real attempts, not fencing tokens", () => {
  it("stops after maxAttempts failed dispatches and exposes the attempt count", async () => {
    const jobs = new AgentBackgroundJobService(new InMemoryAgentBackgroundJobStore());
    await jobs.createJob({ userId: "user-1" }, { id: "job-retry", runId: "run-1", jobType: "probe" });
    let dispatches = 0;
    const worker = new AgentBackgroundJobWorker({
      workerId: "worker-1", jobs, maxAttempts: 3, retryDelayMs: 1,
      handlers: { probe: async () => { dispatches += 1; throw new Error("synthetic failure"); } },
    });
    let last = await worker.runOnce();
    while (last?.status === "waiting") {
      await new Promise((resolve) => setTimeout(resolve, 5));
      last = await worker.runOnce();
    }
    expect(dispatches).toBe(3);
    expect(last).toMatchObject({ status: "failed", attempts: 3 });
    expect(await worker.runOnce()).toBeNull();
  });

  it("does not consume retry budget on lease takeover", async () => {
    const store = new InMemoryAgentBackgroundJobStore();
    const jobs = new AgentBackgroundJobService(store);
    await jobs.createJob({ userId: "user-1" }, { id: "job-takeover", runId: "run-1", jobType: "probe" });
    const first = await jobs.claimNextJob({ workerId: "worker-a" });
    const takeover = await jobs.claimNextJob({
      workerId: "worker-b", now: new Date(Date.now() + 60_000),
    });
    expect(takeover).toMatchObject({ fencingToken: 2, attempts: 0 });
    const failed = await jobs.failJob({
      jobId: "job-takeover", workerId: "worker-b", fencingToken: takeover!.fencingToken,
      error: { message: "synthetic failure" }, retryAt: new Date(Date.now() + 1),
    });
    expect(failed).toMatchObject({ status: "waiting", attempts: 1, fencingToken: 2 });
    expect(first).toMatchObject({ fencingToken: 1 });
  });
});

describe("ticket 09 Q2: review judge never consumes the main provider quota", () => {
  it("skips the LLM judge when only the main DEEPSEEK key is configured", async () => {
    vi.stubEnv("AGENT_RUN_REVIEW_LLM_JUDGE", "1");
    vi.stubEnv("AGENT_RUN_REVIEW_LLM_API_KEY", "");
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-main-key");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const run: AgentRunRecord = {
      id: "run-1", user_id: "user-1", session_id: 1, task_type: "general_chat", agent_id: "general",
      status: "succeeded", contract_json: {}, result_json: {}, error_json: {},
      created_at: "2026-11-09T00:00:00.000Z", updated_at: "2026-11-09T00:01:00.000Z",
    };
    const deterministic = reviewAgentRun(run, []);
    const judged = await applyOptionalLlmJudge(run, [], deterministic);
    expect(judged).toEqual(deterministic);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});