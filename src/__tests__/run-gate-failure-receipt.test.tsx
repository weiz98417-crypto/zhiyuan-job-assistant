// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@/types";
import { ensureTerminalRunFeedback } from "@/lib/agent/run-recovery-message";
import { RunGateCard } from "@/components/agent/AgentDomainCards";

afterEach(() => cleanup());

function gateMessage(runId: string): AgentMessage {
  return {
    role: "tool",
    content: "",
    timestamp: "2026-11-13T06:00:00Z",
    toolName: "run_gate",
    toolResult: {
      uiPayload: { type: "run_gate", gateId: "g1", runId, toolName: "apply_resume_edit_proposal", status: "approved", request: { userVisibleName: "保存简历修改" } },
    },
  };
}

describe("票37 F10 批准后失败回执", () => {
  it("失败终态把摘要写进本次 Run 的审批卡，别的 Run 不动", () => {
    const messages = [gateMessage("run-1"), gateMessage("run-2")];
    const next = ensureTerminalRunFeedback(messages, { id: "run-1", status: "failed" }, "2026-11-13T06:00:01Z", {
      summary: "这次操作可能已部分生效，请先核对当前结果再重试，避免重复写入。",
      retryability: "never",
    });
    const payload = (message: AgentMessage) => ((message.toolResult as Record<string, unknown>).uiPayload as Record<string, unknown>);
    expect(payload(next[0]).failureSummary).toContain("可能已部分生效");
    expect(payload(next[0]).retryability).toBe("never");
    expect(payload(next[1]).failureSummary).toBeUndefined();
  });

  it("对照：没有失败摘要时审批卡保持原样", () => {
    const messages = [gateMessage("run-1")];
    const next = ensureTerminalRunFeedback(messages, { id: "run-1", status: "failed" }, "2026-11-13T06:00:01Z");
    expect((next[0].toolResult as Record<string, unknown>).uiPayload).toEqual((messages[0].toolResult as Record<string, unknown>).uiPayload);
  });

  it("卡片：已批准失败显示原因与重试按钮（retry 可重试）", () => {
    const onRetry = vi.fn();
    render(<RunGateCard payload={{
      gateId: "g1", status: "approved", request: { userVisibleName: "保存简历修改", toolName: "apply_resume_edit_proposal" },
      failureSummary: "这次处理没有完成。你可以稍后重试；若反复失败，请反馈让我核查。", retryability: "retry",
    }} onRetry={onRetry} />);
    expect(screen.getByText(/已批准 · 执行失败/)).toBeTruthy();
    expect(screen.getByText(/这次处理没有完成/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("正在继续")).toBeNull();
  });

  it("卡片：写入可能已生效（never）不给重试入口", () => {
    render(<RunGateCard payload={{
      gateId: "g1", status: "approved", request: { userVisibleName: "保存简历修改" },
      failureSummary: "这次操作可能已部分生效，请先核对当前结果再重试，避免重复写入。", retryability: "never",
    }} onRetry={() => {}} />);
    expect(screen.getAllByText(/请先核对当前结果/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
  });
});
