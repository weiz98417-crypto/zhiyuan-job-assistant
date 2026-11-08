import { describe, expect, it } from "vitest";
import { ensureTerminalRunFeedback } from "@/lib/agent/run-recovery-message";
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
});
