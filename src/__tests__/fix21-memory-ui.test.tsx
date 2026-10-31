// @vitest-environment jsdom
import React, { act } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MemoryPage from "@/app/memory/page";

const candidates = [1, 2].map(id => ({ id, canonicalText: `待确认事实${id}`, sensitivity: "none", sourceType: "conversation_message", sourceId: `candidate-${id}`, expiresAt: "2026-11-14T00:00:00Z" }));
const facts = Array.from({ length: 7 }, (_, index) => ({ id: index + 10, canonicalText: `已确认事实${index}`, subject: "job_search", predicate: "profile_preference", partition: "private", sourceType: "user_explicit_memory", sourceId: `fact-${index}`, validAt: "2026-10-14T00:00:00Z" }));
const discovery = { enabled: true, noticeAcknowledged: true };
function json(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status }); }

describe("FIX21 memory interaction receipts", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("does not restore stale discovery settings when an older read finishes after retry", async () => {
    let release: (response: Response) => void = () => undefined;
    const stale = new Promise<Response>(resolve => { release = resolve; });
    let retried = false;
    vi.stubGlobal("fetch", vi.fn(async (resource: string) => {
      const section = new URL(resource, "http://localhost").searchParams.get("section");
      if (!retried && section === "discovery") return stale;
      if (!retried && section === "facts") return json({ success: false }, 503);
      return json({ success: true, data: { candidates, facts, discovery: { enabled: false, noticeAcknowledged: true } } });
    }));
    render(<MemoryPage />);
    await screen.findByRole("alert");
    retried = true;
    fireEvent.click(screen.getByRole("button", { name: "重试读取记忆" }));
    await screen.findByRole("button", { name: "开启自动发现" });
    await act(async () => { release(json({ success: true, data: { discovery } })); });
    expect(screen.getByRole("button", { name: "开启自动发现" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "关闭自动发现" })).toBeNull();
  });

  it.each(["facts", "candidates"])("keeps %s unavailable without hiding the other collection and retries the actual data", async failedSection => {
    let recovered = false;
    const writes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (resource: string, options?: RequestInit) => {
      if (options?.method) { writes.push(resource); throw new Error("No mutation expected"); }
      const section = new URL(resource, "http://localhost").searchParams.get("section");
      if (!recovered && (!section || section === failedSection)) return json({ success: false, error: "Memory read unavailable" }, 503);
      return json({ success: true, data: { facts, candidates, discovery } });
    }));
    render(<MemoryPage />);
    await screen.findByText(failedSection === "facts" ? "已生效事实（不可用）" : "待确认候选（不可用）");
    await screen.findByText(failedSection === "facts" ? "待确认候选（2）" : "已生效事实（7）");
    expect(screen.queryByText(failedSection === "facts" ? "暂无可显示的私人事实。" : "暂无待确认候选。")).toBeNull();
    expect(screen.queryByRole("button", { name: failedSection === "facts" ? "清除记忆" : "确认记住" })).toBeNull();
    if (failedSection === "facts") expect((screen.getAllByRole("button", { name: "确认记住" })[0] as HTMLButtonElement).disabled).toBe(true);
    recovered = true;
    fireEvent.click(screen.getByRole("button", { name: "重试读取记忆" }));
    await screen.findByText("待确认候选（2）");
    await screen.findByText("已生效事实（7）");
    expect(screen.getByText("已确认事实6")).toBeTruthy();
    expect(screen.getByText("分区：private · 来源：user_explicit_memory / fact-6")).toBeTruthy();
    expect(screen.getByText("来源：conversation_message / candidate-2 · 到期：2026/11/14")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it.each([false, true])("requires exact purpose consent after the server reclassifies a legacy salary candidate: %s", async consent => {
    const writes: Array<Record<string, unknown>> = [];
    let activated = false;
    vi.stubGlobal("fetch", vi.fn(async (_resource: string, options?: RequestInit) => {
      if (options?.method === "PATCH") {
        const body = JSON.parse(String(options.body));
        writes.push(body);
        if (!body.confirmedJobUse) return json({ success: false, code: "sensitive_job_use_confirmation_required" }, 422);
        activated = true;
        return json({ success: true, data: { candidate: { id: 1, status: "confirmed", factId: 101 } } });
      }
      return json({ success: true, data: { candidates: activated ? [] : [{ ...candidates[0], canonicalText: "我期望30K" }], facts: activated ? [{ ...facts[0], id: 101, canonicalText: "我期望30K" }] : [], discovery } });
    }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(consent);
    render(<MemoryPage />);
    fireEvent.click(await screen.findByRole("button", { name: "确认记住" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toContain("我期望30K");
    await waitFor(() => expect(writes).toHaveLength(consent ? 2 : 1));
    expect(writes[0]).toEqual({ id: 1, action: "confirm", confirmedJobUse: false });
    if (consent) {
      expect(writes[1]).toEqual({ ...writes[0], confirmedJobUse: true });
      await screen.findByText("已确认记忆");
      await screen.findByText("已生效事实（1）");
    } else {
      expect(screen.queryByText("已确认记忆")).toBeNull();
      expect(activated).toBe(false);
    }
  });

  it("never calls an already rejected candidate confirmed after a stale action", async () => {
    let resolved = false;
    vi.stubGlobal("fetch", vi.fn(async (_resource: string, options?: RequestInit) => {
      if (options?.method === "PATCH") { resolved = true; return json({ success: true, data: { candidate: { id: 1, status: "rejected" } } }); }
      return json({ success: true, data: { candidates: resolved ? [] : [candidates[0]], facts: [], discovery } });
    }));
    render(<MemoryPage />);
    fireEvent.click(await screen.findByRole("button", { name: "确认记住" }));
    await screen.findByText(/候选已被拒绝，未确认生效/);
    expect(screen.queryByText("已确认记忆")).toBeNull();
    await screen.findByText("待确认候选（0）");
  });

  it.each(["unavailable", "unchanged"])("does not claim success when mutation read-back is %s", async result => {
    let mutated = false;
    vi.stubGlobal("fetch", vi.fn(async (_resource: string, options?: RequestInit) => {
      if (options?.method === "PATCH") { mutated = true; return json({ success: true, data: { candidate: { id: 1, status: "confirmed", factId: 101 } } }); }
      if (mutated && result === "unavailable") return json({ success: false }, 503);
      return json({ success: true, data: { candidates: [candidates[0]], facts: [], discovery } });
    }));
    render(<MemoryPage />);
    fireEvent.click(await screen.findByRole("button", { name: "确认记住" }));
    await screen.findByText(result === "unavailable" ? "操作已提交，但记忆读回暂不可用，请重试核对结果。" : "操作回执与记忆读回不一致，请重试核对结果。");
    expect(screen.queryByText("已确认记忆")).toBeNull();
  });

  it.each([false, true])("only acknowledges an erasure cancellation after a valid server receipt: %s", async cancelled => {
    const actions: string[] = [];
    vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn(async (_resource: string, options?: RequestInit) => {
      if (options?.method === "POST") return json({ success: true, data: { canonicalText: facts[0].canonicalText, request: { id: 51, targetType: "fact", targetId: facts[0].id, status: "pending_confirmation" } } });
      if (options?.method === "PATCH") {
        actions.push(JSON.parse(String(options.body)).action);
        return json({ success: cancelled, data: { requestId: 51, status: cancelled ? "cancelled" : "unchanged" } }, cancelled ? 200 : 503);
      }
      return json({ success: true, data: { candidates: [], facts: [facts[0]], discovery } });
    }));
    render(<MemoryPage />);
    fireEvent.click(await screen.findByRole("button", { name: "清除记忆" }));
    await screen.findByText(cancelled ? "已取消清除，记忆保留。" : "取消清除未确认，请重试核对清除请求状态。");
    expect(actions).toEqual(["cancel"]);
    expect(screen.getByText(facts[0].canonicalText)).toBeTruthy();
    expect(screen.queryByText("清除请求已完成并读回确认")).toBeNull();
  });

  it.each(["erase", "correct", "discovery"])("validates %s receipt against the recovered collection", async operation => {
    let mutated = false;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(window, "prompt").mockReturnValueOnce("只考虑杭州岗位").mockReturnValueOnce("这是我当前的求职目标");
    vi.stubGlobal("fetch", vi.fn(async (_resource: string, options?: RequestInit) => {
      if (options?.method === "POST" && operation === "erase") return json({ success: true, data: { canonicalText: facts[0].canonicalText, request: { id: 51, targetType: "fact", targetId: facts[0].id, status: "pending_confirmation" } } });
      if (options?.method) {
        mutated = true;
        return json({ success: true, data: operation === "correct" ? { recorded: [{ factId: 101, decision: "UPDATE" }] } : operation === "erase" ? { id: 51, status: "completed" } : { enabled: false, noticeAcknowledged: true } });
      }
      return json({ success: true, data: { candidates: [], facts: mutated && operation === "erase" ? [] : mutated && operation === "correct" ? [{ ...facts[0], id: 101, canonicalText: "只考虑杭州岗位" }] : [facts[0]], discovery: mutated && operation === "discovery" ? { enabled: false, noticeAcknowledged: true } : discovery } });
    }));
    render(<MemoryPage />);
    fireEvent.click(await screen.findByRole("button", { name: operation === "erase" ? "清除记忆" : operation === "correct" ? "纠正" : "关闭自动发现" }));
    await screen.findByText(operation === "erase" ? "清除请求已完成并读回确认" : operation === "correct" ? "已写入纠正后的事实，旧事实已失效" : "已关闭自动发现，未确认闲聊候选已清除");
    if (operation === "erase") expect(screen.queryByText(facts[0].canonicalText)).toBeNull();
    if (operation === "correct") {
      expect(screen.queryByText(facts[0].canonicalText)).toBeNull();
      expect(screen.getByText("只考虑杭州岗位")).toBeTruthy();
    }
    if (operation === "discovery") expect(screen.getByRole("button", { name: "开启自动发现" })).toBeTruthy();
  });

  it.each(["erase", "correct", "discovery"].flatMap(operation => ["unavailable", "unchanged"].map(result => ({ operation, result }))))("does not claim $operation success with $result read-back", async ({ operation, result }) => {
    let mutated = false;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(window, "prompt").mockReturnValueOnce("只考虑杭州岗位").mockReturnValueOnce("这是我当前的求职目标");
    vi.stubGlobal("fetch", vi.fn(async (_resource: string, options?: RequestInit) => {
      if (options?.method === "POST" && operation === "erase") return json({ success: true, data: { canonicalText: facts[0].canonicalText, request: { id: 51, targetType: "fact", targetId: facts[0].id, status: "pending_confirmation" } } });
      if (options?.method) {
        mutated = true;
        return json({ success: true, data: operation === "correct" ? { recorded: [{ factId: 101, decision: "UPDATE" }] } : operation === "erase" ? { id: 51, status: "completed" } : { enabled: false, noticeAcknowledged: true } });
      }
      if (mutated && result === "unavailable") return json({ success: false }, 503);
      return json({ success: true, data: { candidates: [], facts: [facts[0]], discovery } });
    }));
    render(<MemoryPage />);
    fireEvent.click(await screen.findByRole("button", { name: operation === "erase" ? "清除记忆" : operation === "correct" ? "纠正" : "关闭自动发现" }));
    await screen.findByText(result === "unavailable" ? "操作已提交，但记忆读回暂不可用，请重试核对结果。" : "操作回执与记忆读回不一致，请重试核对结果。");
    expect(screen.queryByText(operation === "erase" ? "清除请求已完成并读回确认" : operation === "correct" ? "已写入纠正后的事实，旧事实已失效" : "已关闭自动发现，未确认闲聊候选已清除")).toBeNull();
  });
});
