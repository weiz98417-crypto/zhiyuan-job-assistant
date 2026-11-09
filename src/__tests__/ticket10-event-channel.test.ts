import { EventEmitter } from "node:events";
import type { PoolClient } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeDurableAgentRun, type DurableRunChannelHealth } from "@/lib/agent/runtime/durable-run-client";
import { RunEventBroadcast } from "@/lib/agent/runtime/run-event-broadcast";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  readonly close = vi.fn();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type: string, payload: Record<string, unknown>) {
    for (const listener of this.listeners.get(type) || []) {
      listener(new MessageEvent(type, { data: JSON.stringify(payload) }));
    }
  }
}

function statusEvent(sequence: number, status: string) {
  return { runId: "run-1", userId: "user-1", sequence, type: "run.status_changed", schemaVersion: 1, payload: { status }, createdAt: "2026-11-09T00:00:00.000Z" };
}

describe("ticket 10 Q2/Q3: observer channel state machine", () => {
  it("stays idle without connections for waiting_user and paused runs", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    FakeEventSource.instances = [];
    for (const status of ["waiting_user", "paused"]) {
      const stop = observeDurableAgentRun("run-1", { initialStatus: status, onEvents: () => {} });
      stop();
    }
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops reconnecting once a terminal status is delivered", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    FakeEventSource.instances = [];
    const stop = observeDurableAgentRun("run-1", { onEvents: () => {} });
    FakeEventSource.instances[0].emit("run.status_changed", statusEvent(1, "succeeded"));
    FakeEventSource.instances[0].onerror?.();
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    stop();
  });

  it("does not reconnect when the server closes an idle-waiting stream", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    FakeEventSource.instances = [];
    const stop = observeDurableAgentRun("run-1", { onEvents: () => {} });
    FakeEventSource.instances[0].emit("run.status_changed", statusEvent(1, "waiting_user"));
    FakeEventSource.instances[0].onerror?.();
    vi.advanceTimersByTime(30_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    stop();
  });

  it("watchdog reports reconnecting after 45s silence, stalled after 90s, ok on ping", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn());
    FakeEventSource.instances = [];
    const health: DurableRunChannelHealth[] = [];
    const stop = observeDurableAgentRun("run-1", { onEvents: () => {}, onHealth: (value) => health.push(value) });
    vi.advanceTimersByTime(50_000);
    expect(health).toContain("reconnecting");
    expect(FakeEventSource.instances.length).toBeGreaterThanOrEqual(2);
    vi.advanceTimersByTime(50_000);
    expect(health).toContain("stalled");
    FakeEventSource.instances.at(-1)!.emit("ping", {});
    vi.advanceTimersByTime(6_000);
    expect(health.at(-1)).toBe("ok");
    stop();
  });
});

describe("ticket 10 Q1: process-level LISTEN/NOTIFY fanout", () => {
  function fakeClient() {
    const emitter = new EventEmitter();
    const client = Object.assign(emitter, {
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    });
    return client as unknown as PoolClient & { query: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> } & EventEmitter;
  }

  it("shares one LISTEN client and fans notifications to subscribers", async () => {
    const client = fakeClient();
    const connect = vi.fn(async () => client);
    const broadcast = new RunEventBroadcast({ connect });
    const first: string[] = [];
    const second: string[] = [];
    const unsubscribeFirst = broadcast.subscribe((runId) => first.push(runId));
    broadcast.subscribe((runId) => second.push(runId));
    await vi.waitFor(() => expect(client.query).toHaveBeenCalledWith("LISTEN agent_run_event"));
    expect(connect).toHaveBeenCalledTimes(1);

    client.emit("notification", { channel: "agent_run_event", payload: "run-9" });
    client.emit("notification", { channel: "agent_run_available", payload: "run-9" });
    expect(first).toEqual(["run-9"]);
    expect(second).toEqual(["run-9"]);

    unsubscribeFirst();
    client.emit("notification", { channel: "agent_run_event", payload: "run-10" });
    expect(first).toEqual(["run-9"]);
    expect(second).toEqual(["run-9", "run-10"]);
  });

  it("releases a broken client and re-listens on the next subscribe", async () => {
    const broken = fakeClient();
    const healthy = fakeClient();
    const connect = vi.fn(async () => broken).mockImplementationOnce(async () => broken)
      .mockImplementation(async () => healthy);
    const broadcast = new RunEventBroadcast({ connect });
    broadcast.subscribe(() => {});
    await vi.waitFor(() => expect(broken.query).toHaveBeenCalled());
    broken.emit("error", new Error("connection lost"));
    expect(broken.release).toHaveBeenCalled();
    broadcast.subscribe(() => {});
    await vi.waitFor(() => expect(healthy.query).toHaveBeenCalledWith("LISTEN agent_run_event"));
  });
});