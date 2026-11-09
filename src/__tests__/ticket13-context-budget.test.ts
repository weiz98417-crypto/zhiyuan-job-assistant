import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IMAGE_TOKEN_RESERVATION,
  clampCalibration,
  compactConversation,
  contextInputBudgetTokens,
  estimateConversationTokens,
  estimateTextTokens,
} from "@/lib/agent/runtime/context-budget";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";

afterEach(() => {
  vi.unstubAllEnvs();
});

function message(role: string, content: string, extra: Record<string, unknown> = {}) {
  return { role, content, timestamp: "2026-11-09T00:00:00.000Z", ...extra };
}

describe("ticket 13 Q1/Q2: estimator and budget", () => {
  it("estimates CJK, ASCII and images with the shared coefficients", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("你好世界")).toBe(7);
    expect(estimateTextTokens("hello")).toBe(2);
    const withImage = estimateConversationTokens([{ role: "user", content: "看图", images: ["data:image/png;base64,AAAA"] }]);
    expect(withImage).toBeGreaterThanOrEqual(estimateTextTokens("看图") + IMAGE_TOKEN_RESERVATION);
    expect(clampCalibration(0.1)).toBe(0.5);
    expect(clampCalibration(9)).toBe(3);
    expect(clampCalibration(Number.NaN)).toBe(1);
    expect(estimateConversationTokens([{ role: "user", content: "hello" }], 3)).toBe(6);
  });

  it("derives one budget from the configured window with env overrides", () => {
    expect(contextInputBudgetTokens()).toBe(200_000);
    vi.stubEnv("AGENT_CONTEXT_WINDOW_TOKENS", "131072");
    vi.stubEnv("AGENT_MODEL_MAX_TOKENS", "16384");
    vi.stubEnv("AGENT_CONTEXT_SAFETY_TOKENS", "8000");
    expect(contextInputBudgetTokens()).toBe(106_688);
    vi.stubEnv("AGENT_CONTEXT_MAX_TOKENS", "64000");
    expect(contextInputBudgetTokens()).toBe(64_000);
  });
});

describe("ticket 13 Q3: pin-aware whole-turn compaction", () => {
  it("keeps the contract and system prompts while dropping whole oldest turns", () => {
    const contract = message("system", "Durable Run Contract:\n{\"taskType\":\"general_chat\"}");
    const oldTurn = [
      message("user", "第一轮问题：" + "旧".repeat(2000)),
      message("assistant", "第一轮回答：" + "答".repeat(2000)),
    ];
    const newTurn = [
      message("user", "最新问题：" + "新".repeat(2000)),
      message("assistant", "最新回答：" + "复".repeat(2000)),
    ];
    const result = compactConversation([contract, ...oldTurn, ...newTurn], { budgetTokens: 2_000 });
    expect(result.compacted).toBe(true);
    const contents = result.messages.map((entry) => entry.content);
    expect(contents[0]).toContain("CONTEXT_COMPACTION");
    expect(contents.some((content) => content.startsWith("Durable Run Contract:"))).toBe(true);
    expect(contents).toContain(newTurn[0].content);
    expect(contents).toContain(newTurn[1].content);
    // Whole-turn drop: the old assistant answer never survives without its user turn.
    const hasOldUser = contents.includes(oldTurn[0].content);
    expect(contents.includes(oldTurn[1].content)).toBe(hasOldUser);
  });

  it("keeps the latest user message and tool pair under a tiny budget", () => {
    const messages = [
      message("system", "Durable Run Contract:\n{}"),
      message("user", "旧问题 " + "旧".repeat(500)),
      message("assistant", "旧回答 " + "答".repeat(500)),
      message("user", "最新问题"),
      message("assistant", "", { toolName: "read_file" }),
      message("user", "[VERIFIED_TOOL_FACT tool=read_file] 已读取简历", { toolName: "read_file" }),
    ];
    const result = compactConversation(messages, { budgetTokens: 800 });
    const contents = result.messages.map((entry) => entry.content);
    expect(contents).toContain("最新问题");
    expect(contents.some((content) => content.startsWith("[VERIFIED_TOOL_FACT tool=read_file]"))).toBe(true);
    expect(contents.some((content) => content === "")).toBe(true);
  });

  it("keeps the previous digest as an anchor instead of re-summarizing it", () => {
    const anchor = message("system", "[CONTEXT_COMPACTION omitted=4]\n[user] 第一轮摘要内容");
    const filler = Array.from({ length: 4 }, (_, index) => message(index % 2 === 0 ? "user" : "assistant", `${index}:` + "填".repeat(800)));
    const result = compactConversation([anchor, ...filler], { budgetTokens: 1_200 });
    expect(result.compacted).toBe(true);
    expect(result.messages[0].content).toContain("第一轮摘要内容");
    expect(result.messages[0].content.match(/\[CONTEXT_COMPACTION/g)).toHaveLength(1);
  });

  it("does not compact conversations inside the budget", () => {
    const messages = [message("user", "短问题"), message("assistant", "短回答")];
    const result = compactConversation(messages, { budgetTokens: 10_000 });
    expect(result.compacted).toBe(false);
    expect(result.messages).toEqual(messages);
  });
});

describe("ticket 13 Q5: usage feeds back into the checkpoint", () => {
  it("records the calibrated estimator ratio after a model call", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "ticket13-usage" };
    const { run } = await runtime.createRun(principal, {
      requestId: "ticket13-req", conversationId: 13, taskType: "general_chat", agentId: "general",
      input: { content: "你好" },
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [{ role: "user", content: "你好", timestamp: "2026-11-09T00:00:00.000Z" }],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        input.onModelUsage?.({ promptTokens: 3_000, completionTokens: 40, reasoningTokens: 12 });
        yield { type: "text", content: "你好，有什么可以帮你？" };
      },
    });
    const claimed = (await runtime.claimNextRun({ workerId: "ticket13-worker" }))!;
    const result = await engine.execute({ run: claimed, checkpoint: null, signal: new AbortController().signal });
    expect(result.outcome).toBe("succeeded");
    const checkpoint = await runtime.getLatestCheckpoint(principal, run.id);
    const calibration = checkpoint?.context.contextCalibration as Record<string, unknown>;
    expect(calibration).toMatchObject({ promptTokens: 3_000, completionTokens: 40, reasoningTokens: 12 });
    expect(Number(calibration.factor)).toBeGreaterThanOrEqual(0.5);
    expect(Number(calibration.factor)).toBeLessThanOrEqual(3);
    expect(Number(calibration.estimatedTokens)).toBeGreaterThan(0);
  });
});