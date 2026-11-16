import { describe, expect, it } from "vitest";
import {
  buildRunRecoveryMessage,
  DEFAULT_RUN_FAILURE_SUMMARY,
  ensureTerminalRunFeedback,
  runFailureRetryHint,
  upsertRunRecoveryStatusMessage,
  visibleTerminalFailure,
} from "@/lib/agent/run-recovery-message";
import type { AgentMessage } from "@/types";

describe("agent run recovery status messages", () => {
  it("updates the existing recovery status message for the same run instead of appending duplicates", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "帮我评估这个 JD", timestamp: "2026-06-16T00:00:00.000Z" },
    ];

    const once = upsertRunRecoveryStatusMessage(
      messages,
      "1ce2be63-d220-48b0-913a-e707aa6898c5",
      "first status",
      "2026-06-16T00:00:01.000Z",
    );
    const twice = upsertRunRecoveryStatusMessage(
      once,
      "1ce2be63-d220-48b0-913a-e707aa6898c5",
      "second status",
      "2026-06-16T00:00:02.000Z",
    );

    expect(twice).toHaveLength(2);
    expect(twice[1]).toMatchObject({
      role: "assistant",
      content: "second status",
      toolName: "agent_run_status",
    });
    expect(JSON.stringify(twice)).toContain("agent-run-recovery:1ce2be63-d220-48b0-913a-e707aa6898c5");
    expect(JSON.stringify(twice)).not.toContain("first status");
  });

  it("derives a visible terminal failure for empty or internal summaries without changing the helper contract", () => {
    expect(visibleTerminalFailure()).toEqual({ summary: DEFAULT_RUN_FAILURE_SUMMARY, retryability: "retry" });
    expect(visibleTerminalFailure({ summary: "这次操作未能完成。", retryability: "never" }))
      .toEqual({ summary: DEFAULT_RUN_FAILURE_SUMMARY, retryability: "never" });
    expect(visibleTerminalFailure({ summary: "模型服务暂时不可用", retryability: "retry" }))
      .toEqual({ summary: "模型服务暂时不可用", retryability: "retry" });

    const base: AgentMessage[] = [{ role: "user", content: "帮我继续定位", timestamp: "2026-11-16T00:00:00.000Z" }];
    const run = { id: "run-failed", status: "failed", createdAt: "2026-11-16T00:00:00.000Z", updatedAt: "2026-11-16T00:00:02.000Z" };
    expect(ensureTerminalRunFeedback(base, run, "2026-11-16T00:00:02.000Z")).toEqual(base);
  });

  it("keeps a safe user-facing failure summary and its retry hint", () => {
    const feedback = ensureTerminalRunFeedback(
      [{ role: "user", content: "继续", timestamp: "2026-11-16T00:00:00.000Z" }],
      { id: "run-failed-2", status: "failed" },
      "2026-11-16T00:00:02.000Z",
      { summary: "模型服务暂时不可用", retryability: "wait_user" },
    );
    expect(feedback.at(-1)?.content).toContain("模型服务暂时不可用");
    expect(feedback.at(-1)?.content).toContain(runFailureRetryHint("wait_user"));
    expect(feedback.at(-1)?.content).toContain("请补充所需信息后重试");
  });

  it("describes a running durable Run as continuing from checkpoints", () => {
    const content = buildRunRecoveryMessage({
      id: "1ce2be63-d220-48b0-913a-e707aa6898c5",
      userId: "user-1",
      conversationId: 1,
      requestId: "request-1",
      taskType: "jd_evaluation",
      agentId: "evaluate",
      status: "recovering",
      snapshotVersion: 4,
      eventCursor: 9,
    contract: {},
    budgets: {},
    lastObservation: {},
    error: {},
      runtimeMode: "worker_all",
      parentRunId: null,
      depth: 0,
      ownerId: null,
      fencingToken: 2,
      executionEpoch: 0,
      heartbeatAt: "2026-06-16T00:00:01.000Z",
      leaseExpiresAt: "2026-06-16T00:00:31.000Z",
      wakeAt: "2026-06-16T00:00:00.000Z",
      createdAt: "2026-06-16T00:00:00.000Z",
      updatedAt: "2026-06-16T00:00:01.000Z",
    });

    expect(content).toContain("已查看 Agent run #1ce2be63 的运行状态");
    expect(content).toContain("事件游标：9");
    expect(content).toContain("Worker 会从最近的安全检查点继续");
    expect(content).not.toContain("已恢复 Agent run");
  });
});
