import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Regression: ISSUE-ONLINE-001 — waiting_user runs kept the composer disabled
// Found by /qa on 2026-08-28
// Report: .gstack/qa-reports/qa-report-121-43-198-13-2026-08-28.md
describe("waiting_user Agent input regression", () => {
  it("enables user input while keeping the durable observer alive", () => {
    const source = readFileSync(path.join(process.cwd(), "src/components/agent/use-agent-conversation.tsx"), "utf8");
    const start = source.indexOf("const notice = activeRunNoticeRef.current;");
    const end = source.indexOf("}, [observerRunId, observerStatusBucket, currentSessionId, mounted]);", start);
    const observer = source.slice(start, end);

    expect(observer).toContain('setStreaming(notice.status !== "waiting_user")');
    expect(observer).toContain('if (notice.status === "waiting_user") setPhase(null);');
    expect(observer).not.toContain('if (notice.status === "waiting_user") {');
    expect(observer).toContain('if (status === "waiting_user") {');
    expect(observer).toContain("void refreshPersistedMessages();");
  });

  it("does not submit a new message into a paused Run", () => {
    const source = readFileSync(path.join(process.cwd(), "src/components/agent/use-agent-conversation.tsx"), "utf8").replace(/\r\n/g, "\n");
    const start = source.indexOf("if (\n        activeRunNotice?.conversationId === sessionId");
    const end = source.indexOf("const pendingInput", start);
    const continuationGuard = source.slice(start, end);

    expect(continuationGuard).toContain('activeRunNotice.status !== "paused"');
  });
});
