import { describe, expect, it } from "vitest";
import { ensureTerminalRunFeedback } from "@/lib/agent/run-recovery-message";
import { projectAgentMessages } from "@/lib/agent/surface-projection";
import { projectDurableUiEvent } from "@/lib/agent/runtime/run-event-projection";
import { runReceipt } from "@/lib/agent/runtime/run-receipt";
import type { AgentRunSnapshot } from "@/lib/agent/runtime/durable-agent-run";
import type { AgentMessage } from "@/types";

const originalMessage: AgentMessage = { role: "user", content: "继续自我定位", timestamp: "2026-11-06T08:00:01Z" };
const failedRun = { id: "failed-run", status: "failed", createdAt: "2026-11-06T08:00:00Z", updatedAt: "2026-11-06T08:00:05Z" };

describe("internal failure audience boundary", () => {
  it("does not inject a failure message into the user transcript", () => {
    const result = ensureTerminalRunFeedback([originalMessage], failedRun, failedRun.updatedAt);
    expect(result).toEqual([originalMessage]);
  });

  it("does not append a second failure bubble after a useful assistant reply", () => {
    const reply: AgentMessage = { role: "assistant", content: "你想先梳理哪段经历？", timestamp: "2026-11-06T08:00:04Z" };
    expect(ensureTerminalRunFeedback([originalMessage, reply], failedRun, failedRun.updatedAt)).toEqual([originalMessage, reply]);
  });

  it("retains a marker-backed terminal failure receipt and drops legacy terminal bubbles", () => {
    const receipt: AgentMessage = {
      role: "assistant",
      itemId: "run-terminal:run-1",
      content: "本轮未能完成，你的输入已保留。\n\n原始输入已保留，可直接重试。",
      timestamp: failedRun.updatedAt,
      toolResult: { type: "run_terminal_failure", runId: "run-1" },
    };
    const legacy: AgentMessage = {
      role: "assistant",
      itemId: "run-terminal:run-2",
      content: "旧运行失败提示",
      timestamp: failedRun.updatedAt,
    };
    const projected = projectAgentMessages([originalMessage, receipt, legacy]);
    expect(projected.some((message) => message.itemId === "run-terminal:run-1")).toBe(true);
    expect(projected.some((message) => message.itemId === "run-terminal:run-2")).toBe(false);
  });

  it("does not expose backend error or observation details in the user run receipt", () => {
    const diagnostics = { summary: "合成内部服务认证失败", diagnosticRef: "synthetic-provider", secret: "synthetic-private-diagnostic" };
    const run = { ...failedRun, contract: {}, error: diagnostics, lastObservation: diagnostics, budgets: {} } as unknown as AgentRunSnapshot;
    const receipt = runReceipt(run);
    expect(receipt.error).toEqual({});
    expect(receipt.lastObservation).toEqual({});
    expect(JSON.stringify(receipt)).not.toMatch(/合成内部服务认证失败|synthetic-private-diagnostic/);
    expect(run.error).toEqual(diagnostics);
  });

  it("keeps intent failure audits out of user events", () => {
    const event = { type: "intent", agentId: "profile", audit: "envelope.llm_unavailable:synthetic-provider-internal-error", clarify: false };
    expect(projectDurableUiEvent(event)).toEqual({ type: "intent", agentId: "profile", modelTier: "", clarify: false });
    expect(event.audit).toContain("synthetic-provider-internal-error");
  });

  it.each([
    "本次任务未成功完成。请检查已有结果后再重试；涉及保存或提交的操作，请先核对状态，避免重复执行。",
    "这次回复包含尚未得到你的陈述支持的判断，我没有展示它。请重试，我会保留已知事实和未知项。",
    "本轮未能生成有效且符合任务要求的回答，已停止自动恢复。原始输入仍保留，请重试本轮。",
    "这轮没有生成可展示的回复。你的原始消息已保留，可以直接重试。",
    "本轮未能生成有效的定位回答，已停止自动恢复。你的原始输入仍保留，请重试本轮。",
    "这次处理还没有完成。你可以继续补充信息或告诉我下一步要做什么，我会在这里接着处理。",
    "AI 请求失败: 合成提供方内部错误",
    "抱歉，操作未能完成。请换个方式提问或稍后重试。",
    "这次操作未能完成。",
  ])("keeps legacy diagnostics out of transcript and event replay: %s", (content) => {
    const diagnostic: AgentMessage = { role: "assistant", content, timestamp: "2026-11-06T08:00:04Z" };
    expect(projectAgentMessages([originalMessage, diagnostic])).toEqual([originalMessage]);
    expect(projectDurableUiEvent({ type: "text", content, textMode: "replace" })).toMatchObject({ content: "" });
  });
});
