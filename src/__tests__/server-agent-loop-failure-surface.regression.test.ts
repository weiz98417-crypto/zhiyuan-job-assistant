import { afterEach, describe, expect, it, vi } from "vitest";
import type { SSEEvent } from "@/lib/agent/loop/types";

const { executeGovernedRuntimeTool } = vi.hoisted(() => ({
  executeGovernedRuntimeTool: vi.fn(),
}));

vi.mock("@/lib/agent/runtime/governed-tool-runtime", () => ({ executeGovernedRuntimeTool }));
vi.mock("@/lib/agent/tools", () => ({
  executeTool: vi.fn(),
  formatToolResult: (result: { llmSummary?: string; error?: string }) => result.llmSummary || result.error || "",
  getTool: () => undefined,
}));

import { agentLoopServer } from "@/lib/agent/loop/server-runner";

const executionContext = {
  principal: { userId: "failure-surface-owner" },
  runId: "failure-surface-run",
  workerId: "failure-surface-worker",
  fencingToken: 1,
  allowlist: ["get_profile"],
};

afterEach(() => {
  executeGovernedRuntimeTool.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("server Agent Loop internal failure audience", () => {
  it("reports iteration exhaustion without turning tool diagnostics into assistant text", async () => {
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "continue",
      attempt: { result: { success: true, data: {}, llmSummary: "SYNTHETIC_TOOL_DETAIL", errorCategory: "ok" } },
    });
    const events: SSEEvent[] = [];
    for await (const event of agentLoopServer({
      systemPrompt: "Read the profile and then answer.",
      messages: [{ role: "user", content: "先读取画像再给建议" }],
      config: { maxIterations: 1 },
      frozenToolCall: { name: "get_profile", args: {} },
      executionContext,
    })) events.push(event);

    expect(executeGovernedRuntimeTool).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event.type === "text")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: "error", message: expect.stringContaining("SYNTHETIC_TOOL_DETAIL") }));
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("reports an empty iteration budget as an internal error", async () => {
    const events: SSEEvent[] = [];
    for await (const event of agentLoopServer({
      systemPrompt: "Answer the question.",
      messages: [{ role: "user", content: "继续分析" }],
      config: { maxIterations: 0 },
      executionContext,
    })) events.push(event);

    expect(executeGovernedRuntimeTool).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === "text")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: "error" }));
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("reports consecutive tool failures without adding a configuration warning to the conversation", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    const toolCalls = ["first-call", "second-call"].map((id, index) => ({
      index,
      id,
      function: { name: "get_profile", arguments: "{}" },
    }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: toolCalls } }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    )));
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "recover",
      attempt: { result: { success: false, data: null, error: "SYNTHETIC_TOOL_FAILURE", errorCategory: "transient", recoverable: true } },
    });
    const events: SSEEvent[] = [];
    for await (const event of agentLoopServer({
      systemPrompt: "Read the profile.",
      messages: [{ role: "user", content: "读取我的画像" }],
      tools: [{ type: "function", function: { name: "get_profile", parameters: { type: "object", properties: {} } } }],
      executionContext,
    })) events.push(event);

    expect(executeGovernedRuntimeTool).toHaveBeenCalledTimes(2);
    expect(events.filter((event) => event.type === "text")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: "error", message: expect.stringContaining("连续失败") }));
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("keeps a user input gate available without turning it into an internal error", async () => {
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "wait_user",
      attempt: { result: { success: false, data: null, error: "请选择材料来源", errorCategory: "need_user_input", recoverable: true,
        uiPayload: { type: "run_gate", prompt: "请选择材料来源" } } },
    });
    const events: SSEEvent[] = [];
    for await (const event of agentLoopServer({
      systemPrompt: "Ask for the missing source.",
      messages: [{ role: "user", content: "继续处理" }],
      frozenToolCall: { name: "get_profile", args: {} },
      executionContext,
    })) events.push(event);

    expect(events).toContainEqual(expect.objectContaining({ type: "run_directive", directive: "wait_user" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "tool_result", uiPayload: { type: "run_gate", prompt: "请选择材料来源" } }));
    expect(events.some((event) => event.type === "error")).toBe(false);
    expect(events.at(-1)).toEqual({ type: "done" });
  });
});
