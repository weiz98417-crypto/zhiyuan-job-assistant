import { describe, expect, it } from "vitest";
import { UserRunEventReader } from "@/lib/agent/runtime/run-event-projection";
import { DurableAgentRunService, InMemoryAgentRunStore, type AgentRunEvent } from "@/lib/agent/runtime/durable-agent-run";

function textEvent(sequence: number, content: string, completionId = "completion-1"): AgentRunEvent {
  return {
    runId: "run-1", userId: "user-1", sequence, type: "run.ui_event", schemaVersion: 1,
    payload: { completionId, event: { type: "text", textMode: "replace", content } },
    createdAt: "2026-11-09T00:00:00.000Z",
  };
}

function makeRuntime(events: AgentRunEvent[]) {
  return {
    listEvents: async (_principal: unknown, _runId: string, after: number) =>
      events.filter((event) => event.sequence > after),
  } as unknown as Pick<DurableAgentRunService, "listEvents">;
}

describe("ticket 12 Q4: SSE text projection emits deltas", () => {
  it("streams only appended suffixes after an initial full snapshot", async () => {
    const events = [
      textEvent(1, "第一段内容。"),
      textEvent(2, "第一段内容。第二段内容。"),
      textEvent(3, ""),
    ];
    const projected = await new UserRunEventReader(makeRuntime(events), { userId: "user-1" }, "run-1").read(0);
    const text = projected.map((event) => (event.payload.event as Record<string, unknown>));
    expect(text[0]).toMatchObject({ content: "第一段内容。", textMode: "replace" });
    expect(text[1]).toMatchObject({ content: "第二段内容。", textMode: "delta" });
    expect(text[2]).toMatchObject({ content: "", textMode: "replace" });
    expect(text.every((entry) => entry.itemId === "run:run-1:completion:completion-1:assistant")).toBe(true);
  });

  it("keeps deltas across incremental reads of the same reader", async () => {
    const events = [textEvent(1, "甲"), textEvent(2, "甲乙")];
    const reader = new UserRunEventReader(makeRuntime(events), { userId: "user-1" }, "run-1");
    const first = await reader.read(0);
    expect((first[0].payload.event as Record<string, unknown>)).toMatchObject({ content: "甲", textMode: "replace" });
    expect((first[1].payload.event as Record<string, unknown>)).toMatchObject({ content: "乙", textMode: "delta" });
    events.push(textEvent(3, "甲乙丙"));
    const second = await reader.read(2);
    expect((second[0].payload.event as Record<string, unknown>)).toMatchObject({ content: "丙", textMode: "delta" });
  });

  it("replays the full text as a replace baseline after a mid-completion cursor", async () => {
    const events = [
      textEvent(1, "前半段。"),
      textEvent(2, "前半段。后半段。"),
    ];
    // A fresh reader subscribing with a cursor keeps the full snapshot as its
    // first frame so a fresh client assembler can rebuild the item.
    const projected = await new UserRunEventReader(makeRuntime(events), { userId: "user-1" }, "run-1").read(1);
    const first = projected[0].payload.event as Record<string, unknown>;
    expect(first).toMatchObject({ content: "前半段。后半段。", textMode: "replace" });
  });
});

describe("ticket 12 Q3: event summaries", () => {
  it("projects metadata without text payloads and supports type filters", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "user-1" }, {
      requestId: "req-1", conversationId: null, agentId: "general", taskType: "general_chat",
      input: { content: "hi" },
    });
    const claimed = (await runtime.claimNextRun({ workerId: "worker-t12" }))!;
    await runtime.recordEvent({ runId: run.id, workerId: "worker-t12",
      fencingToken: claimed.fencingToken, type: "run.ui_event",
      payload: { completionId: "completion-9", event: { type: "text", textMode: "replace", content: "很长的正文" } } });
    await runtime.recordEvent({ runId: run.id, workerId: "worker-t12",
      fencingToken: claimed.fencingToken, type: "run.input_accepted", payload: { requestId: "req-9", inputId: "input-1" } });

    const summaries = await runtime.listEventSummaries({ userId: "user-1" }, run.id, 0);
    expect(summaries.length).toBeGreaterThanOrEqual(2);
    expect(summaries.every((summary) => !("payload" in summary))).toBe(true);
    const textSummary = summaries.find((summary) => summary.completionId === "completion-9");
    expect(textSummary).toMatchObject({ type: "run.ui_event", textHash: expect.stringMatching(/^[a-f0-9]{32}$/) });
    const inputSummary = summaries.find((summary) => summary.requestId === "req-9");
    expect(inputSummary?.type).toBe("run.input_accepted");

    const gates = await runtime.listEventSummaries({ userId: "user-1" }, run.id, 0, ["run.gate_resolved"]);
    expect(gates).toEqual([]);
  });
});