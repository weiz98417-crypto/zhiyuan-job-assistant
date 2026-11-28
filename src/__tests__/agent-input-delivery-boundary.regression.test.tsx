// @vitest-environment jsdom
import { useEffect } from "react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import Dexie from "dexie";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, ChatSession } from "@/types";
import type { AgentRunSnapshot } from "@/lib/agent/runtime/durable-agent-run";
import { setBrowserOwner } from "@/lib/browser-owner";

const mocks = vi.hoisted(() => ({ listSessions: vi.fn(), getSession: vi.fn(), listActive: vi.fn(), updateSession: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("sessionId=703") }));
vi.mock("@/lib/agent/migrate", () => ({ migrateExploreToAgent: vi.fn(async () => false) }));
vi.mock("@/lib/agent/sessions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/agent/sessions")>(),
  listSessions: mocks.listSessions, getSession: mocks.getSession, updateSession: mocks.updateSession,
}));
vi.mock("@/lib/agent/runtime/durable-run-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/agent/runtime/durable-run-client")>(),
  listActiveDurableAgentRunsClient: mocks.listActive,
  listRecentDurableAgentRunsClient: vi.fn(async () => []),
  observeDurableAgentRun: vi.fn(() => () => undefined),
}));

import AgentChat from "@/components/agent/AgentChat";
import { useAgentConversation } from "@/components/agent/use-agent-conversation";

const at = "2026-11-04T10:00:00.000Z";
const content = "补充本轮材料，仅用于当前会话，不要保存画像或记忆。";
const conversation: { current: ReturnType<typeof useAgentConversation> } = { current: null as unknown as ReturnType<typeof useAgentConversation> };
let mode: "conflict" | "conflict-safe" | "timeout" | "accepted";
let serverMessages: AgentMessage[];
let run: AgentRunSnapshot;
let posts: Array<{ requestId: string; input: { content: string; images: string[] } }>;
let pauses: string[];
let creates: Array<{ requestId: string; input: { content: string } }>;
let accepted: Set<string>;

function BoundaryChat() {
  const value = useAgentConversation();
  useEffect(() => { conversation.current = value; }, [value]);
  return <AgentChat currentSessionId={value.currentSessionId} conversationReady={value.conversationReady}
    messages={value.messages} streaming={value.streaming} phase={value.phase}
    runStatus={value.activeRunNotice?.status} runSwitchConfirmation={value.pendingRunSwitch}
    onConfirmRunSwitch={value.confirmPendingRunSwitch} onCancelRunSwitch={value.cancelPendingRunSwitch}
    onSend={value.sendMessage} emptyState={null} />;
}
function session(): ChatSession {
  return { id: 703, title: "Input boundary", pinned: false, createdAt: at, updatedAt: at, messages: serverMessages };
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  Dexie.dependencies.indexedDB = indexedDB;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  setBrowserOwner(`input-boundary-${crypto.randomUUID()}`);
  window.history.replaceState(null, "", "/agent?sessionId=703");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollTo = () => undefined;
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  mode = "conflict";
  posts = [];
  pauses = [];
  creates = [];
  accepted = new Set();
  serverMessages = [{ role: "user", itemId: "initial-user", content: "开始定位", timestamp: at },
    { role: "assistant", itemId: "initial-question", content: "你负责哪些工作？", timestamp: at }];
  run = { id: "input-boundary-run", conversationId: 703, taskType: "career_positioning_guidance", agentId: "profile",
    status: "waiting_user", createdAt: at, updatedAt: at, eventCursor: 1, contract: {} } as AgentRunSnapshot;
  mocks.listSessions.mockImplementation(async () => [session()]);
  mocks.getSession.mockImplementation(async () => session());
  mocks.listActive.mockImplementation(async () => [run]);
  mocks.updateSession.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === `/api/agent/runs/${run.id}/inputs`) {
      const command = JSON.parse(String(init?.body));
      posts.push(command);
      if (mode === "conflict") return Response.json({ success: false, error: "Run not accepting continuation input in current state" }, { status: 409 });
      if (mode === "conflict-safe") return Response.json({
        success: false,
        error: "当前「自我定位」尚未结束。请先完成、取消或在安全切换点暂停当前任务，再开始「JD 评估」。",
        data: { admission: { kind: "defer_switch", safeMessage: "当前「自我定位」尚未结束。请先完成、取消或在安全切换点暂停当前任务，再开始「JD 评估」。" } },
      }, { status: 409 });
      if (mode === "timeout") throw new DOMException("Aborted", "AbortError");
      const replayed = accepted.has(command.requestId);
      if (!replayed) {
        accepted.add(command.requestId);
        serverMessages = [...serverMessages, { role: "user", itemId: `accepted:${command.requestId}`,
          content: command.input.content, images: command.input.images, timestamp: new Date().toISOString() }];
      }
      run = { ...run, status: "queued" };
      return Response.json({ success: true, data: { run, replayed } }, { status: replayed ? 200 : 201 });
    }
    if (url === `/api/agent/runs/${run.id}/pause`) {
      pauses.push(run.id);
      run = { ...run, status: "paused" };
      return Response.json({ success: true, data: { run } });
    }
    if (url === "/api/agent/runs" && init?.method === "POST") {
      const command = JSON.parse(String(init.body));
      creates.push(command);
      run = { ...run, id: "switched-run", status: "queued" };
      return Response.json({ success: true, data: { run, replayed: false, assignment: { owner: "worker" } } }, { status: 201 });
    }
    if (url.startsWith("/api/agent/runs?")) return Response.json({ success: true, data: [] });
    return Response.json({ success: true, data: [] });
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function ready() {
  await waitFor(() => expect(conversation.current.activeRunNotice?.id).toBe(run.id));
  await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
}
async function writeWithAttachment() {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: content } });
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(["synthetic-attachment-bytes"], "experience.png", { type: "image/png" })] },
  });
  await waitFor(() => expect(screen.getByText("共 1 个文件")).toBeTruthy());
}
async function assertNotDelivered() {
  await waitFor(() => expect(screen.getByText("消息发送失败，内容已保留，请重试。")).toBeTruthy());
  expect(conversation.current.messages.filter((message) => message.role === "user" && message.content === content)).toEqual([]);
  expect(conversation.current.messages.some((message) => message.content.includes("未确认送达"))).toBe(false);
  expect(conversation.current.streaming).toBe(false);
  expect(accepted.size).toBe(0);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(content);
  expect(screen.getByText("共 1 个文件")).toBeTruthy();
  expect(atob(posts[0].input.images[0].split(",")[1])).toBe("synthetic-attachment-bytes");
}

describe("LF-003 rejected input delivery boundary", () => {
  it("restores rejected text and attachment, survives refresh as an unsent draft, and retries the original receipt", async () => {
    const original = render(<BoundaryChat />);
    await ready();
    await writeWithAttachment();
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await assertNotDelivered();
    expect(posts).toHaveLength(2);
    const firstRequestId = posts[0].requestId;
    expect(posts[1].requestId).toBe(firstRequestId);
    original.unmount();

    render(<BoundaryChat />);
    await ready();
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(content));
    expect(screen.getByText("共 1 个文件")).toBeTruthy();
    expect(conversation.current.messages.filter((message) => message.role === "user" && message.content === content)).toEqual([]);
    expect(accepted.size).toBe(0);
    mode = "accepted";
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(accepted.size).toBe(1));
    expect(posts[2]).toEqual(posts[0]);
    expect(posts[2].requestId).toBe(firstRequestId);
    expect(conversation.current.messages.filter((message) => message.role === "user" && message.content === content)).toHaveLength(1);
    expect(mocks.updateSession.mock.calls.some(([, patch]) => patch?.messages)).toBe(false);
  });

  it("keeps a timed-out unconfirmed input unsent and reuses its receipt when the user retries", async () => {
    mode = "timeout";
    render(<BoundaryChat />);
    await ready();
    await writeWithAttachment();
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await assertNotDelivered();
    expect(posts).toHaveLength(2);
    const firstRequestId = posts[0].requestId;
    expect(posts[1].requestId).toBe(firstRequestId);
    mode = "accepted";
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(accepted.size).toBe(1));
    expect(posts[2]).toEqual(posts[0]);
    expect(conversation.current.messages.filter((message) => message.role === "user" && message.content === content)).toHaveLength(1);
  });

  it("offers an inline switch confirmation and pauses before creating the new Run", async () => {
    mode = "conflict-safe";
    render(<BoundaryChat />);
    await ready();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: content } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    const confirm = await screen.findByRole("button", { name: "暂停并切换" });
    expect(pauses).toHaveLength(0);
    expect(creates).toHaveLength(0);
    fireEvent.click(confirm);
    await waitFor(() => expect(pauses).toEqual(["input-boundary-run"]));
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0].input.content).toBe(content);
  });

  it("shows the admission safeMessage when a waiting run rejects the continuation", async () => {
    mode = "conflict-safe";
    render(<BoundaryChat />);
    await ready();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: content } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(screen.getAllByText(/当前「自我定位」尚未结束/).length).toBeGreaterThan(0));
    expect(screen.getByRole("button", { name: "暂停并切换" })).toBeTruthy();
    expect(screen.queryByText("消息发送失败，内容已保留，请重试。")).toBeNull();
    expect(screen.getByText(content, { exact: true })).toBeTruthy();
    expect(posts).toHaveLength(1);
  });
});
