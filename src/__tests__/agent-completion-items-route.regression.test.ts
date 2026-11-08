import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getRun: vi.fn(), listEvents: vi.fn(), getLatestCheckpoint: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn(async () => ({ userId: "items-owner" })) }));
vi.mock("@/lib/agent/runtime/runtime-factory", () => ({
  isDurableAgentRuntimeAvailable: () => true,
  getDurableAgentRuntime: () => mocks,
}));
import { GET } from "@/app/api/agent/runs/[id]/items/route";

const runId = "items-completions";
const at = "2026-11-04T10:00:00.000Z";
const itemId = (id: string) => `run:${runId}:completion:${id}:assistant`;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRun.mockResolvedValue({ id: runId, conversationId: 78 });
  mocks.listEvents.mockResolvedValue([]);
  mocks.getLatestCheckpoint.mockResolvedValue(null);
});
async function read(after = 0) {
  const response = await GET(new Request(`http://localhost/api/agent/runs/${runId}/items?after=${after}`), { params: Promise.resolve({ id: runId }) });
  expect(response.status).toBe(200);
  return response.json();
}

describe("completion-aware conversation items route", () => {
  it("retains checkpoint item identity instead of inventing a run-level assistant bubble", async () => {
    mocks.getLatestCheckpoint.mockResolvedValue({ context: { conversationMessages: [
      { role: "assistant", itemId: itemId("first"), content: "之前的回答。" },
      { role: "assistant", id: itemId("latest"), content: "最新回答。" },
    ] } });
    const result = await read();
    expect(result.data.items).toEqual([expect.objectContaining({ itemId: itemId("latest"), payload: { content: "最新回答。" } })]);
  });

  it("does not project a legacy terminal failure checkpoint as user assistant text", async () => {
    mocks.getLatestCheckpoint.mockResolvedValue({ context: { conversationMessages: [
      { role: "user", content: "继续核对" },
      { role: "assistant", itemId: itemId("failed"), content: "本次任务未成功完成。请检查已有结果后再重试；涉及保存或提交的操作，请先核对状态，避免重复执行。" },
    ] } });
    const result = await read();
    expect(result.data.items).toEqual([]);
  });

  it("falls back to the last successful checkpoint response when the current completion failed", async () => {
    mocks.getLatestCheckpoint.mockResolvedValue({ context: {
      modelCompletion: { id: "failed", outcome: "failed", failure: { toolName: "read_file", message: "private backend diagnostic", recoverable: false } },
      conversationMessages: [
        { role: "assistant", itemId: itemId("success"), content: "之前的成功回答。" },
        { role: "assistant", itemId: itemId("failed"), content: "private backend diagnostic" },
      ],
    } });
    const result = await read();
    expect(result.data.items).toEqual([expect.objectContaining({ itemId: itemId("success"), payload: { content: "之前的成功回答。" } })]);
    expect(JSON.stringify(result.data.items)).not.toContain("private backend diagnostic");
  });

  it("reads all event pages before projecting long multi-turn conversations and returning the cursor", async () => {
    const events = Array.from({ length: 502 }, (_, index) => {
      const sequence = index + 1;
      return { runId, userId: "items-owner", sequence, type: "run.ui_event", createdAt: at,
        payload: { completionId: `turn-${sequence}`, event: { type: "text", content: `回答 ${sequence}`, textMode: "replace" } },
      };
    });
    mocks.listEvents.mockImplementation(async (_principal: unknown, _id: string, after: number) => events.filter((event) => event.sequence > after).slice(0, 500));
    mocks.getLatestCheckpoint.mockResolvedValue({ context: { conversationMessages: [
      { role: "assistant", itemId: itemId("turn-502"), content: "回答 502" },
    ] } });
    const result = await read(500);
    expect(result.data.cursor).toBe(502);
    expect(result.data.items.map((item: { itemId: string }) => item.itemId)).toEqual([itemId("turn-501"), itemId("turn-502")]);
    expect(mocks.listEvents).toHaveBeenCalledWith({ userId: "items-owner" }, runId, 500);
  });
});
