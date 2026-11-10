import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  parsed: { text: "", toolCalls: [] as Array<{ id: string; name: string; arguments: string }>, finishReason: "tool_calls" },
  execute: vi.fn(),
}));

vi.mock("@/lib/ai/model-gateway", () => ({
  streamChat: vi.fn(async () => ({ response: null, modelUsed: "test-model" })),
  parseToolCallStream: vi.fn(async () => state.parsed),
  getDefaultModelChain: () => [],
  ModelGatewayError: class extends Error {},
}));

vi.mock("@/lib/agent/tools", () => ({
  executeTool: (...args: unknown[]) => state.execute(...args),
  formatToolResult: (result: { llmSummary?: string; error?: string } | null) => result?.llmSummary || result?.error || "",
  getTool: (name: string) => name === "probe"
    ? { name: "probe", parameters: { query: { type: "string", description: "查询词" } }, outcome: undefined }
    : undefined,
  registry: { toOpenAITools: () => [] },
}));

vi.mock("@/lib/agent/loop/tool-policy", () => ({
  isToolAllowedInMode: () => true,
  enforceToolPolicy: () => null,
  inferCompanyFromMessages: () => undefined,
}));

vi.mock("@/lib/agent/tool-governance", () => ({ enforceToolGovernance: () => null }));

import { agentLoopServer } from "@/lib/agent/loop/server-runner";

const agent = { id: "probe-agent", name: "Probe", toolNames: ["probe"], buildSystemPrompt: async () => "" };
const tools = [{ type: "function", function: { name: "probe", description: "", parameters: { type: "object", properties: { query: { type: "string" } } } } }];

async function runLoop() {
  const events: Array<Record<string, unknown>> = [];
  for await (const event of agentLoopServer({
    agent: agent as never,
    tools: tools as never,
    systemPrompt: "probe",
    messages: [{ role: "user", content: "测试" }],
    config: { maxIterations: 6 },
  })) events.push(event as Record<string, unknown>);
  return events;
}

describe("ticket 14 Q1: malformed arguments are fed back, never silently dropped", () => {
  it("returns a validation error with the schema and ends safely after repeated bad calls", async () => {
    state.parsed = { text: "", toolCalls: [{ id: "1", name: "probe", arguments: "{not json" }], finishReason: "tool_calls" };
    state.execute.mockReset();
    const events = await runLoop();
    const toolErrors = events.filter((event) => event.type === "tool_error");
    expect(toolErrors.length).toBeGreaterThanOrEqual(1);
    expect(String(toolErrors[0].error)).toContain("不是合法 JSON");
    expect(state.execute).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error")).toBe(false);
    const text = events.find((event) => event.type === "text");
    expect(String(text?.content)).toContain("这次任务暂时没能完成");
    expect(events.at(-1)?.type).toBe("done");
  });
});

describe("ticket 14 Q2: policy denials cannot spin forever", () => {
  it("stops with an authorization request after the denial budget", async () => {
    state.parsed = { text: "", toolCalls: [{ id: "1", name: "probe", arguments: "{\"query\":\"x\"}" }], finishReason: "tool_calls" };
    state.execute.mockReset();
    state.execute.mockResolvedValue({ success: false, error: "不被允许", errorCategory: "policy_denied" });
    const events = await runLoop();
    expect(state.execute).toHaveBeenCalledTimes(3);
    expect(events.some((event) => event.type === "error")).toBe(false);
    const text = events.find((event) => event.type === "text");
    expect(String(text?.content)).toContain("超出了已授权的范围");
    expect(events.at(-1)?.type).toBe("done");
  });
});

describe("ticket 14 Q3: exhausted budgets end with a user-safe reply, not a whole-run error", () => {
  it("consecutive transient failures produce a safe terminal text", async () => {
    state.parsed = { text: "", toolCalls: [{ id: "1", name: "probe", arguments: "{\"query\":\"x\"}" }], finishReason: "tool_calls" };
    state.execute.mockReset();
    state.execute.mockResolvedValue({ success: false, error: "临时故障", errorCategory: "transient" });
    const events = await runLoop();
    expect(events.some((event) => event.type === "error")).toBe(false);
    const text = events.find((event) => event.type === "text");
    expect(String(text?.content)).toContain("这次任务暂时没能完成");
    expect(events.at(-1)?.type).toBe("done");
  });
});