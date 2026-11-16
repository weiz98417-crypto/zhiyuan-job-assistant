import { describe, expect, it } from "vitest";
import { ensureTerminalRunFeedback, hasAssistantReplySinceLastUser } from "@/lib/agent/run-recovery-message";
import type { AgentMessage } from "@/types";

const userMessage: AgentMessage = { role: "user", content: "继续梳理经历", timestamp: "2026-11-06T08:00:01Z" };
const run = { id: "run-1", createdAt: "2026-11-06T08:00:00Z", updatedAt: "2026-11-06T08:00:05Z" };

describe("terminal Agent Run transcript", () => {
  it.each(["failed", "succeeded"])("keeps the original input without injecting a %s notice", (status) => {
    const messages = [userMessage];
    const first = ensureTerminalRunFeedback(messages, { ...run, status }, run.updatedAt);
    expect(first).toEqual(messages);
    expect(ensureTerminalRunFeedback(first, { ...run, status }, "2026-11-06T08:00:06Z")).toEqual(messages);
  });

  it("distinguishes a current-turn reply from historical assistant messages", () => {
    const history: AgentMessage[] = [userMessage,
      { role: "assistant", content: "历史轮回复", timestamp: "2026-11-06T08:00:02Z" },
      { role: "user", content: "当前轮问题", timestamp: "2026-11-06T08:00:03Z" },
    ];
    expect(hasAssistantReplySinceLastUser(history)).toBe(false);
    expect(hasAssistantReplySinceLastUser([...history,
      { role: "assistant", content: "当前轮回复", timestamp: "2026-11-06T08:00:04Z" },
    ])).toBe(true);
    expect(hasAssistantReplySinceLastUser([...history,
      { role: "assistant", itemId: "run-terminal:run-1", content: "本轮未能完成，你的输入已保留。", timestamp: "2026-11-06T08:00:04Z" },
    ])).toBe(false);
  });

  it("preserves useful replies and later turns when a run fails", () => {
    const messages: AgentMessage[] = [userMessage,
      { role: "assistant", content: "你想先梳理哪段经历？", timestamp: "2026-11-06T08:00:04Z" },
      { role: "user", content: "先聊流程改进", timestamp: "2026-11-06T08:01:00Z" },
    ];
    expect(ensureTerminalRunFeedback(messages, { ...run, status: "failed" }, run.updatedAt)).toEqual(messages);
  });

  it("removes a previously synthesized terminal bubble during read-back", () => {
    const messages: AgentMessage[] = [userMessage,
      { role: "assistant", itemId: "run-terminal:run-1", content: "旧运行失败提示", timestamp: run.updatedAt },
    ];
    expect(ensureTerminalRunFeedback(messages, { ...run, status: "failed" }, run.updatedAt)).toEqual([userMessage]);
  });

  it("removes legacy internal diagnostics while retaining user quotes", () => {
    const quotedMessage: AgentMessage = { ...userMessage, content: "操作未能完成：这是我看到的提示" };
    const messages: AgentMessage[] = [userMessage, quotedMessage,
      { role: "assistant", content: "操作未能完成：内部契约校验失败", timestamp: run.updatedAt },
    ];
    expect(ensureTerminalRunFeedback(messages, { ...run, status: "failed" }, run.updatedAt)).toEqual([userMessage, quotedMessage]);
  });

  it("does not change a run that is still executing", () => {
    expect(ensureTerminalRunFeedback([userMessage], { ...run, status: "running" }, run.updatedAt)).toEqual([userMessage]);
  });

  it("adds a readable terminal receipt when a failed run has no failure card", () => {
    const failure = { summary: "这次处理没有完成。你可以稍后重试；若反复失败，请反馈让我核查。", retryability: "retry" };
    const first = ensureTerminalRunFeedback([userMessage], { ...run, status: "failed" }, run.updatedAt, failure);
    expect(first).toHaveLength(2);
    expect(first[1]).toMatchObject({
      role: "assistant",
      itemId: "run-terminal:run-1",
      toolResult: { type: "run_terminal_failure", runId: "run-1" },
    });
    expect(first[1].content).toContain(failure.summary);
    expect(first[1].content).toContain("可直接重试");
    const second = ensureTerminalRunFeedback(first, { ...run, status: "failed" }, run.updatedAt, failure);
    expect(second).toHaveLength(2);
    expect(second[1].itemId).toBe("run-terminal:run-1");
  });

  it("does not duplicate a receipt when a visible tool failure card already exists", () => {
    const messages: AgentMessage[] = [userMessage, {
      role: "tool",
      itemId: "tool-1",
      content: "工具执行失败",
      timestamp: run.updatedAt,
      toolResult: { durableRunId: "run-1", success: false, status: "failed" },
    }];
    const result = ensureTerminalRunFeedback(messages, { ...run, status: "failed" }, run.updatedAt, {
      summary: "这次处理没有完成。你可以稍后重试；若反复失败，请反馈让我核查。",
      retryability: "retry",
    });
    expect(result).toEqual(messages);
  });

  it("asks the user to verify side effects before retrying when the failure is not retryable", () => {
    const result = ensureTerminalRunFeedback([userMessage], { ...run, status: "failed" }, run.updatedAt, {
      summary: "本轮回答未能生成，但已有写入（如记忆候选或草稿）生效。请先到对应页面核对，再重试，避免重复写入。",
      retryability: "never",
    });
    expect(result[1].content).toContain("核对已完成的结果");
  });

  it("moves an approved run gate to completed when the run succeeds", () => {
    const messages: AgentMessage[] = [userMessage, {
      role: "tool",
      itemId: "gate-1",
      content: "",
      timestamp: run.updatedAt,
      toolResult: { uiPayload: { type: "run_gate", runId: "run-1", status: "approved" } },
    }];
    const result = ensureTerminalRunFeedback(messages, { ...run, status: "succeeded" }, run.updatedAt);
    expect((result[1].toolResult as Record<string, unknown>).uiPayload).toMatchObject({ status: "completed" });
  });

  it("does not rewrite a denied gate on success", () => {
    const messages: AgentMessage[] = [userMessage, {
      role: "tool",
      itemId: "gate-2",
      content: "",
      timestamp: run.updatedAt,
      toolResult: { uiPayload: { type: "run_gate", runId: "run-1", status: "denied" } },
    }];
    const result = ensureTerminalRunFeedback(messages, { ...run, status: "succeeded" }, run.updatedAt);
    expect((result[1].toolResult as Record<string, unknown>).uiPayload).toMatchObject({ status: "denied" });
  });
});
