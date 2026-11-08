import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import type { ToolDefinition } from "@/lib/agent/tools/types";

function browserTool(name: string, handler: ToolDefinition["handler"]): ToolDefinition {
  return {
    name,
    description: name,
    category: "action",
    parameters: {},
    capability: {
      risk: "high",
      deadlineClass: "verified_write",
      deadlineMs: 30_000,
      cancellation: "cooperative",
      idempotency: "none",
      reconciliation: "none",
      verification: "none",
      backgroundCapable: false,
      workerExecution: "server",
    },
    handler,
    formatResult: (result) => String(result.data),
  };
}

const ctx = (runId: string, allowlist: string[], signal?: AbortSignal) => ({
  principal: { userId: "user-1" }, runId, allowlist, signal,
});

describe("ticket 07 D: scheduler slot and dispatch state", () => {
  it("marks a never-dispatched (pre-aborted) tool as not_dispatched", async () => {
    const registry = new ToolRegistry();
    registry.register(browserTool("browser_probe", async () => ({ success: true, data: "ok" })));
    registry.seal();
    const controller = new AbortController();
    controller.abort();
    const result = await registry.execute("browser_probe", {}, ctx("run-1", ["browser_probe"], controller.signal));
    expect(result.success).toBe(false);
    expect((result.rawData as { dispatchState?: string })?.dispatchState).toBe("not_dispatched");
  });

  it("marks a dispatched-but-aborted tool as unknown", async () => {
    const registry = new ToolRegistry();
    let dispatched = false;
    registry.register(browserTool("browser_probe", (_params, context) => new Promise((_resolve, reject) => {
      dispatched = true;
      context?.signal?.addEventListener("abort", () => reject(new Error("tool aborted")), { once: true });
    })));
    registry.seal();
    const controller = new AbortController();
    const promise = registry.execute("browser_probe", {}, ctx("run-1", ["browser_probe"], controller.signal));
    await vi.waitFor(() => expect(dispatched).toBe(true));
    controller.abort();
    const result = await promise;
    expect(result.success).toBe(false);
    expect((result.rawData as { dispatchState?: string })?.dispatchState).toBe("unknown");
  });

  it("holds the browser slot until an aborted handler settles (limit-1 invariant)", async () => {
    const registry = new ToolRegistry();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const blocker = new Promise<void>((resolve) => { releaseFirst = resolve; });
    registry.register(browserTool("browser_first", async () => {
      order.push("first-start");
      await blocker;
      order.push("first-end");
      return { success: true, data: "ok" };
    }));
    registry.register(browserTool("browser_second", async () => {
      order.push("second-start");
      return { success: true, data: "ok" };
    }));
    registry.seal();

    const first = new AbortController();
    const p1 = registry.execute("browser_first", {}, ctx("run-1", ["browser_first", "browser_second"], first.signal));
    await vi.waitFor(() => expect(order).toContain("first-start"));
    first.abort();
    const p2 = registry.execute("browser_second", {}, ctx("run-2", ["browser_first", "browser_second"]));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(order).not.toContain("second-start");
    releaseFirst();
    await Promise.all([p1.catch(() => undefined), p2]);
    expect(order).toContain("second-start");
    expect(order.indexOf("first-end")).toBeLessThan(order.indexOf("second-start"));
  });
});