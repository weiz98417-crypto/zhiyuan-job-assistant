import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDurableAgentRunClient,
  DurableRunOwnershipUnknownError,
  getDurableAgentRunClient,
  listActiveDurableAgentRunsClient,
  listRecentDurableAgentRunsClient,
  observeDurableAgentRun,
  pollDurableAgentRunEventsClient,
  requestDurableAgentRunCancelClient,
  submitDurableAgentRunInputClient,
} from "@/lib/agent/runtime/durable-run-client";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Durable Agent Run browser adapter", () => {
  it("submits an idempotent create request without client-owned routing or contracts", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      enabled: true,
      data: {
        run: { id: "run-1", status: "queued", eventCursor: 1 },
        replayed: false,
        assignment: { mode: "worker_all", owner: "worker", shadow: false, cohortBucket: 5 },
      },
    }), { status: 201, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createDurableAgentRunClient({
      requestId: "request-1",
      conversationId: 12,
      taskType: "resume_query",
      agentId: "resume",
      input: { content: "读取我的简历" },
      contract: { target: "skills" },
    });

    expect(result?.assignment.owner).toBe("worker");
    expect(result?.run?.id).toBe("run-1");
    expect(fetchMock).toHaveBeenCalledWith("/api/agent/runs", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        requestId: "request-1",
        conversationId: 12,
        input: { content: "读取我的简历" },
      }),
    }));
  });

  it("retries an unconfirmed create with the same request id", async () => {
    let createAttempts = 0;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.startsWith("/api/agent/runs?")) return Response.json({ success: true, data: [] });
      createAttempts += 1;
      if (createAttempts === 1) throw new TypeError("connection reset");
      return new Response(JSON.stringify({
        success: true,
        enabled: true,
        data: {
          run: { id: "run-1", status: "queued", eventCursor: 1 },
          replayed: true,
          assignment: { mode: "worker_all", owner: "worker", shadow: false, cohortBucket: 5 },
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await createDurableAgentRunClient({
      requestId: "request-stable",
      conversationId: 12,
      taskType: "resume_query",
      agentId: "resume",
      input: { content: "读取我的简历" },
    });

    expect(result?.run?.id).toBe("run-1");
    const createCalls = fetchMock.mock.calls.filter((call) => call[0] === "/api/agent/runs");
    expect(createCalls).toHaveLength(2);
    expect(createCalls.map((call) => call[1]?.body)).toEqual([
      expect.stringContaining('"requestId":"request-stable"'),
      expect.stringContaining('"requestId":"request-stable"'),
    ]);
  });

  it("recovers a completed continuation even when the Run has a different create request id", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/agent/runs?")) {
        return Response.json({
          success: true,
          data: [{ id: "run-original", requestId: "create-request", status: "succeeded", runtimeMode: "worker_all" }],
        });
      }
      throw new TypeError("connection reset");
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await createDurableAgentRunClient({
      requestId: "continuation-request",
      conversationId: 12,
      input: { content: "补充这份简历截图" },
    });

    expect(result).toMatchObject({ run: { id: "run-original", status: "succeeded" }, replayed: true });
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/agent/runs")).toHaveLength(1);
  });

  it("bounds a stalled create request before retrying the same command", async () => {
    vi.useFakeTimers();
    let createAttempts = 0;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/agent/runs?")) return Promise.resolve(Response.json({ success: true, data: [] }));
      createAttempts += 1;
      if (createAttempts > 1) {
        return Promise.resolve(Response.json({
          success: true,
          enabled: true,
          data: {
            run: { id: "run-timeout", status: "queued", eventCursor: 1 },
            replayed: true,
            assignment: { mode: "worker_all", owner: "worker", shadow: false, cohortBucket: 5 },
          },
        }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const resultPromise = createDurableAgentRunClient({
      requestId: "request-timeout",
      conversationId: 12,
      taskType: "resume_edit",
      agentId: "resume",
      input: { content: "优化我的简历" },
    });
    await vi.advanceTimersByTimeAsync(15_000);

    await expect(resultPromise).resolves.toMatchObject({ run: { id: "run-timeout" } });
    const createCalls = fetchMock.mock.calls.filter((call) => call[0] === "/api/agent/runs");
    expect(createCalls).toHaveLength(2);
    expect(createCalls.map((call) => call[1]?.body)).toEqual([
      expect.stringContaining('"requestId":"request-timeout"'),
      expect.stringContaining('"requestId":"request-timeout"'),
    ]);
  });

  it("never treats an unconfirmed owner as permission to run locally", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("connection reset")));

    await expect(createDurableAgentRunClient({
      requestId: "request-unknown",
      conversationId: 12,
      taskType: "resume_query",
      agentId: "resume",
      input: { content: "读取我的简历" },
    })).rejects.toBeInstanceOf(DurableRunOwnershipUnknownError);
  });

  it("keeps a retryable server failure in the unknown-ownership state", async () => {
    const fetchMock = vi.fn(async (url: string) => url.startsWith("/api/agent/runs?")
      ? Response.json({ success: true, data: [] })
      : Response.json({ success: false, error: "temporarily unavailable" }, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createDurableAgentRunClient({
      requestId: "request-server-error",
      conversationId: 12,
      input: { content: "评估这份简历" },
    })).rejects.toBeInstanceOf(DurableRunOwnershipUnknownError);
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/agent/runs")).toHaveLength(2);
  });

  it("queues follow-up input on the existing Run", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: { run: { id: "run-1", status: "queued" }, input: { id: 2 }, replayed: false },
    }), { status: 201, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await submitDurableAgentRunInputClient("run-1", {
      requestId: "input-1",
      input: { content: "补充岗位范围" },
    });

    expect(result?.run.status).toBe("queued");
    expect(fetchMock).toHaveBeenCalledWith("/api/agent/runs/run-1/inputs", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ requestId: "input-1", input: { content: "补充岗位范围" } }),
    }));
  });

  it("recovers a stalled follow-up by request id without posting it twice", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/agent/runs?")) {
        return Promise.resolve(Response.json({
          success: true,
          data: [{ id: "run-1", status: "succeeded", runtimeMode: "worker_all" }],
        }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const resultPromise = submitDurableAgentRunInputClient("run-1", {
      requestId: "input-stalled",
      input: { content: "继续评估这张图片", images: ["data:image/png;base64,c2FtcGxl"] },
    });
    await vi.advanceTimersByTimeAsync(15_000);

    await expect(resultPromise).resolves.toMatchObject({ run: { id: "run-1", status: "succeeded" }, replayed: true });
    const posts = fetchMock.mock.calls.filter(([url]) => url === "/api/agent/runs/run-1/inputs");
    expect(posts).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([url]) => url.includes("requestId=input-stalled"))).toBe(true);
  });

  it("retries an unconfirmed follow-up using its original request id", async () => {
    let submitAttempts = 0;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.startsWith("/api/agent/runs?")) return Response.json({ success: true, data: [] });
      submitAttempts += 1;
      if (submitAttempts === 1) throw new TypeError("connection reset");
      return Response.json({ success: true, data: { run: { id: "run-1", status: "queued" }, replayed: true } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await submitDurableAgentRunInputClient("run-1", {
      requestId: "input-retry",
      input: { content: "继续分析" },
    });

    expect(result).toMatchObject({ run: { id: "run-1" }, replayed: true });
    const posts = fetchMock.mock.calls.filter(([url]) => url === "/api/agent/runs/run-1/inputs");
    expect(posts).toHaveLength(2);
    expect(posts.map(([, init]) => JSON.parse(String(init?.body)).requestId)).toEqual(["input-retry", "input-retry"]);
  });

  it("requests cancellation as a durable command", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: { run: { id: "run-1", status: "cancel_requested" } },
    }), { status: 202, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const run = await requestDurableAgentRunCancelClient("run-1", "cancel-1");

    expect(run?.status).toBe("cancel_requested");
    expect(fetchMock).toHaveBeenCalledWith("/api/agent/runs/run-1/cancel", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ requestId: "cancel-1" }),
    }));
  });

  it("reads active snapshots and resumes event polling from a cursor", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/agent/runs?conversationId=12&activeOnly=true") {
        return Response.json({ success: true, enabled: true, data: [{ id: "run-1", status: "running" }] });
      }
      if (url === "/api/agent/runs/run-1") {
        return Response.json({ success: true, data: { run: { id: "run-1", status: "running", eventCursor: 4 } } });
      }
      if (url === "/api/agent/runs/run-1/events?after=3") {
        return Response.json({ success: true, data: { events: [{ sequence: 4 }], cursor: 4 } });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const runs = await listActiveDurableAgentRunsClient(12);
    const run = await getDurableAgentRunClient("run-1");
    const batch = await pollDurableAgentRunEventsClient("run-1", 3);

    expect(runs[0]?.id).toBe("run-1");
    expect(run?.eventCursor).toBe(4);
    expect(batch?.cursor).toBe(4);
  });

  it("reads terminal snapshots for a refreshed conversation", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      success: true,
      enabled: true,
      data: [{ id: "run-1", status: "failed", conversationId: 12 }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const runs = await listRecentDurableAgentRunsClient(12);

    expect(runs[0]?.status).toBe("failed");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/runs?conversationId=12&activeOnly=false",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("falls back from SSE to cursor polling without cancelling the Run", async () => {
    let source: FakeEventSource | null = null;
    class FakeEventSource {
      onerror: (() => void) | null = null;
      readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
      readonly close = vi.fn();

      constructor(readonly url: string) {
        source = this;
      }

      addEventListener(type: string, listener: (event: MessageEvent) => void) {
        const listeners = this.listeners.get(type) || [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
      }

      emit(type: string, event: Record<string, unknown>) {
        for (const listener of this.listeners.get(type) || []) {
          listener(new MessageEvent(type, { data: JSON.stringify(event) }));
        }
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({
      success: true,
      data: {
        events: [{ runId: "run-1", sequence: 5, type: "run.status_changed", payload: { status: "succeeded" } }],
        cursor: 5,
      },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const received: number[] = [];

    const stop = observeDurableAgentRun("run-1", {
      afterCursor: 3,
      pollIntervalMs: 5,
      onEvents: (events) => received.push(...events.map((event) => event.sequence)),
    });
    source!.emit("run.ui_event", {
      runId: "run-1",
      sequence: 4,
      type: "run.ui_event",
      payload: { event: { type: "text", content: "处理中" } },
    });
    source!.onerror?.();

    await vi.waitFor(() => expect(received).toEqual(expect.arrayContaining([4, 5])));
    stop();

    expect(fetchMock).toHaveBeenCalledWith("/api/agent/runs/run-1/events?after=4", expect.any(Object));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/cancel"))).toBe(false);
  });

  it("reports reconnecting while SSE is down and connected once cursor polling succeeds", async () => {
    let source: FakeEventSource | null = null;
    class FakeEventSource {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
      readonly close = vi.fn();
      constructor(readonly url: string) {
        source = this;
      }
      addEventListener(type: string, listener: (event: MessageEvent) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) || []), listener]);
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      success: true,
      data: { events: [], cursor: 5 },
    })));
    const states: string[] = [];
    const stop = observeDurableAgentRun("run-1", {
      afterCursor: 3,
      pollIntervalMs: 5,
      onEvents: () => undefined,
      onConnectionState: (state) => states.push(state),
    });
    source!.onopen?.();
    source!.onerror?.();
    await vi.waitFor(() => expect(states).toContain("connected"));
    stop();
    expect(states).toEqual(["reconnecting", "connected"]);
  });
});
