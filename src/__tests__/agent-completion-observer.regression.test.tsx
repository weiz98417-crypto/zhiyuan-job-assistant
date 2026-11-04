// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import type { AgentMessage, ChatSession } from "@/types";
import type { DurableRunObserverOptions } from "@/lib/agent/runtime/durable-run-client";
import { projectDurableUiEvent } from "@/lib/agent/runtime/run-event-projection";

const mocks = vi.hoisted(() => ({
  listSessions: vi.fn(), getSession: vi.fn(), updateSession: vi.fn(), observe: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("sessionId=78") }));
vi.mock("@/lib/agent/migrate", () => ({ migrateExploreToAgent: vi.fn(async () => false) }));
vi.mock("@/lib/agent/sessions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/agent/sessions")>(),
  listSessions: mocks.listSessions, getSession: mocks.getSession, updateSession: mocks.updateSession,
}));
vi.mock("@/lib/agent/runtime/durable-run-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/agent/runtime/durable-run-client")>(),
  listActiveDurableAgentRunsClient: vi.fn(async () => []),
  listRecentDurableAgentRunsClient: vi.fn(async () => []),
  observeDurableAgentRun: mocks.observe,
}));

import { useAgentConversation } from "@/components/agent/use-agent-conversation";

const runId = "same-run-observer";
const at = "2026-11-04T10:00:00.000Z";
const itemId = (id: string) => `run:${runId}:completion:${id}:assistant`;
let observer: DurableRunObserverOptions;
let persistedMessages: AgentMessage[];
const session = (): ChatSession => ({ id: 78, title: "Lifecycle", messages: persistedMessages, pinned: false, createdAt: at, updatedAt: at });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  setBrowserOwner("completion-observer-owner");
  window.history.replaceState(null, "", "/agent?sessionId=78");
  persistedMessages = [];
  mocks.listSessions.mockImplementation(async () => [session()]);
  mocks.getSession.mockImplementation(async () => session());
  mocks.updateSession.mockResolvedValue(undefined);
  mocks.observe.mockImplementation((_runId: string, options: DurableRunObserverOptions) => {
    observer = options;
    return () => undefined;
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })));
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function emitText(sequence: number, completionId: string, content: string) {
  await act(async () => {
    observer.onEvents([{ runId, userId: "completion-observer-owner", sequence, schemaVersion: 1,
      type: "run.ui_event", createdAt: at,
      payload: { event: projectDurableUiEvent({ type: "text", itemId: itemId(completionId), content, textMode: "replace" }) },
    }], sequence);
  });
}

describe("durable conversation observer completion reconciliation", () => {
  it("renders cumulative safe snapshots and the final completion as one changing bubble", async () => {
    const { result } = renderHook(() => useAgentConversation());
    await waitFor(() => expect(result.current.mounted).toBe(true));
    await act(async () => { result.current.setActiveRunNotice({ id: runId, conversationId: 78, taskType: "career_positioning", agentId: "profile", status: "running" }); });
    await waitFor(() => expect(mocks.observe).toHaveBeenCalled());
    const snapshots = ["你提到", "你提到做过运营支持。", "你提到做过运营支持。最有成就感的具体工作是什么？"];
    for (const [index, snapshot] of snapshots.entries()) {
      await emitText(index + 1, "streamed", snapshot);
      expect(result.current.messages).toEqual([expect.objectContaining({ itemId: itemId("streamed"), content: snapshot })]);
    }
    await act(async () => { observer.onEvents([{ runId, userId: "completion-observer-owner", sequence: 4, schemaVersion: 1,
      type: "run.model_output_complete", createdAt: at, payload: { completionId: "streamed" },
    }], 4); });
    await emitText(5, "streamed", snapshots[2]);
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].content).toBe(snapshots[2]);
  });

  it("updates by exact completion identity across interleaved messages and removes only that completion", async () => {
    const { result } = renderHook(() => useAgentConversation());
    await waitFor(() => expect(result.current.mounted).toBe(true));
    await act(async () => { result.current.setActiveRunNotice({ id: runId, conversationId: 78, taskType: "career_positioning", agentId: "profile", status: "running" }); });
    await waitFor(() => expect(mocks.observe).toHaveBeenCalled());
    await emitText(1, "first", "第一轮回答。");
    await emitText(2, "second", "第二轮回答。");
    expect(result.current.messages.map((message) => message.itemId)).toEqual([itemId("first"), itemId("second")]);

    await act(async () => { result.current.setMessages((messages) => [...messages,
      { role: "user", itemId: "user:next", content: "补充经历", timestamp: at },
      { role: "tool", itemId: "tool:profile", toolName: "read_profile", content: "档案已读取", timestamp: at },
    ]); });
    await emitText(3, "first", "第一轮完整回答。");
    expect(result.current.messages.map((message) => message.itemId)).toEqual([itemId("first"), itemId("second"), "user:next", "tool:profile"]);
    expect(result.current.messages[0].content).toBe("第一轮完整回答。");
    await emitText(3, "first", "重复事件不得覆盖。");
    expect(result.current.messages[0].content).toBe("第一轮完整回答。");
    await emitText(4, "second", "");
    expect(result.current.messages.map((message) => message.itemId)).toEqual([itemId("first"), "user:next", "tool:profile"]);
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it("keeps repeated replies distinct through persisted refresh, observer reconnect, and full remount", async () => {
    const original = renderHook(() => useAgentConversation());
    await waitFor(() => expect(original.result.current.mounted).toBe(true));
    await act(async () => { original.result.current.setActiveRunNotice({ id: runId, conversationId: 78, taskType: "career_positioning", agentId: "profile", status: "running" }); });
    await waitFor(() => expect(mocks.observe).toHaveBeenCalled());
    await emitText(1, "first", "收到，我们继续。");
    await emitText(2, "second", "收到，我们继续。");
    persistedMessages = ["first", "second"].map((id) => ({ role: "assistant", itemId: itemId(id), content: "收到，我们继续。", timestamp: at }));
    await act(async () => { observer.onEvents([{ runId, userId: "completion-observer-owner", sequence: 3, schemaVersion: 1,
      type: "run.status_changed", createdAt: at, payload: { status: "waiting_user" },
    }], 3); });
    await waitFor(() => expect(original.result.current.messages.map((message) => message.itemId)).toEqual([itemId("first"), itemId("second")]));
    await emitText(4, "second", "收到，我们继续。");
    expect(original.result.current.messages.map((message) => message.itemId)).toEqual([itemId("first"), itemId("second")]);
    original.unmount();
    const remounted = renderHook(() => useAgentConversation());
    await waitFor(() => expect(remounted.result.current.mounted).toBe(true));
    expect(remounted.result.current.messages).toEqual(persistedMessages);
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });
});
