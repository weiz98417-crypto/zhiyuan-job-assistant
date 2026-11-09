import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  events: [] as Array<{ runId: string; userId: string; sequence: number; type: string; schemaVersion: number; payload: Record<string, unknown>; createdAt: string }>,
  runStatus: "running" as string | null,
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ userId: "user-1" }) }));
vi.mock("@/lib/agent/runtime/runtime-factory", () => ({
  isDurableAgentRuntimeAvailable: () => true,
  getDurableAgentRuntime: () => ({
    listEvents: async (_principal: unknown, _runId: string, after: number) =>
      mocks.events.filter((event) => event.sequence > after),
    getRun: async () => mocks.runStatus === null ? null : { id: "run-1", userId: "user-1", status: mocks.runStatus },
  }),
}));

import { GET } from "@/app/api/agent/runs/[id]/events/route";

afterEach(() => {
  vi.useRealTimers();
  mocks.events = [];
  mocks.runStatus = "running";
});

function event(sequence: number, type: string, payload: Record<string, unknown> = {}) {
  return { runId: "run-1", userId: "user-1", sequence, type, schemaVersion: 1, payload, createdAt: "2026-11-09T00:00:00.000Z" };
}

function sseRequest(options: { after?: number; lastEventId?: string; signal?: AbortSignal } = {}) {
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (options.lastEventId) headers["Last-Event-ID"] = options.lastEventId;
  return new Request(`http://localhost/api/agent/runs/run-1/events?after=${options.after ?? 0}`, {
    headers, signal: options.signal,
  });
}

const params = Promise.resolve({ id: "run-1" });

async function drain(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  return text;
}

describe("ticket 10: SSE stream lifecycle", () => {
  it("replays events and closes the stream after a terminal status", async () => {
    mocks.events = [event(1, "run.created", { status: "queued" }), event(2, "run.status_changed", { status: "succeeded" })];
    mocks.runStatus = "succeeded";
    const text = await drain(await GET(sseRequest(), { params }));
    expect(text).toContain("event: run.status_changed");
    expect(text).toContain('"status":"succeeded"');
  });

  it("closes the stream when the run enters waiting_user", async () => {
    mocks.events = [event(1, "run.status_changed", { status: "waiting_user" })];
    mocks.runStatus = "waiting_user";
    const text = await drain(await GET(sseRequest(), { params }));
    expect(text).toContain("waiting_user");
  });

  it("closes a reconnect whose cursor is already past the terminal event", async () => {
    mocks.events = [event(1, "run.status_changed", { status: "failed" })];
    mocks.runStatus = "failed";
    const text = await drain(await GET(sseRequest({ after: 1 }), { params }));
    expect(text).toBe("");
  });

  it("keeps an active run open until the client disconnects", async () => {
    mocks.events = [event(1, "run.created", { status: "queued" })];
    const controller = new AbortController();
    const response = await GET(sseRequest({ signal: controller.signal }), { params });
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("event: run.created");
    controller.abort();
    const tail = await reader.read();
    expect(tail.done).toBe(true);
  });

  it("honors Last-Event-ID over a stale query cursor", async () => {
    mocks.events = [
      event(1, "run.ui_event", { event: { type: "phase", phase: "understanding" } }),
      event(2, "run.status_changed", { status: "succeeded" }),
    ];
    mocks.runStatus = "succeeded";
    const text = await drain(await GET(sseRequest({ after: 0, lastEventId: "1" }), { params }));
    expect(text).not.toContain("id: 1\n");
    expect(text).toContain("id: 2\n");
  });

  it("emits named ping frames on idle streams", async () => {
    vi.useFakeTimers();
    mocks.events = [event(1, "run.created", { status: "queued" })];
    const controller = new AbortController();
    const response = await GET(sseRequest({ signal: controller.signal }), { params });
    const reader = response.body!.getReader();
    await reader.read();
    await vi.advanceTimersByTimeAsync(16_000);
    const ping = await reader.read();
    expect(new TextDecoder().decode(ping.value)).toContain("event: ping");
    controller.abort();
    await reader.read();
  });
});