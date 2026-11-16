import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DurableRunOwnershipUnknownError,
  DurableRunRequestError,
  submitDurableAgentRunInputClient,
} from "@/lib/agent/runtime/durable-run-client";

afterEach(() => vi.unstubAllGlobals());

describe("durable run input 409 handling", () => {
  it("surfaces the admission safeMessage instead of a generic ownership error", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      success: false,
      error: "当前「模拟面试」尚未结束。请先完成、取消或在安全切换点暂停当前任务。",
      data: { admission: { kind: "defer_switch", safeMessage: "当前「模拟面试」尚未结束。请先完成、取消或在安全切换点暂停当前任务。" } },
    }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);

    const rejection = await submitDurableAgentRunInputClient("run-1", {
      requestId: "req-1",
      input: { content: "结束面试" },
    }).catch((error) => error);

    expect(rejection).toBeInstanceOf(DurableRunRequestError);
    expect(rejection).toMatchObject({
      status: 409,
      safeMessage: "当前「模拟面试」尚未结束。请先完成、取消或在安全切换点暂停当前任务。",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the delivery retry for a 409 without a safeMessage", async () => {
    const fetchMock = vi.fn(async (url: string) => (
      url.startsWith("/api/agent/runs?")
        ? Response.json({ success: true, data: [] })
        : Response.json({ success: false, error: "Run not accepting continuation input" }, { status: 409 })
    ));
    vi.stubGlobal("fetch", fetchMock);

    const rejection = await submitDurableAgentRunInputClient("run-2", {
      requestId: "req-2",
      input: { content: "补充材料" },
    }).catch((error) => error);

    expect(rejection).toBeInstanceOf(DurableRunOwnershipUnknownError);
    const posts = fetchMock.mock.calls.filter(([url]) => String(url).includes("/inputs"));
    expect(posts).toHaveLength(2);
  });
});
