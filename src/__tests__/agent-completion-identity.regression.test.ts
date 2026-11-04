import { describe, expect, it } from "vitest";
import { AgentItemAssembler, conversationItemsToAgentMessages, projectConversationItems } from "@/lib/agent/item-projection";
import { accumulateDurableTextEvent } from "@/lib/agent/runtime/durable-text-observer";

const runId = "lifecycle-dialogue";
const completionItemId = (id: string) => `run:${runId}:completion:${id}:assistant`;
const at = "2026-11-04T10:00:00.000Z";

describe("same-run completion identity", () => {
  it("keeps separate completions, including identical replies, while deduplicating replayed chunks", () => {
    const assembler = new AgentItemAssembler(`run:${runId}`);
    const update = (sequence: number, completionId: string, content: string, replace = false) => accumulateDurableTextEvent({
      assembler, runId, sequence, currentText: "",
      event: { type: "text", itemId: completionItemId(completionId), content, ...(replace ? { textMode: "replace" } : {}) },
    });

    expect(update(1, "first", "先澄清你的方向。")?.itemId).toBe(completionItemId("first"));
    expect(update(2, "second", "收到，")?.content).toBe("收到，");
    expect(update(3, "second", "我们继续。")?.content).toBe("收到，我们继续。");
    expect(update(3, "second", "我们继续。")).toBeNull();
    expect(update(4, "third", "收到，我们继续。", true)?.itemId).toBe(completionItemId("third"));
    expect(assembler.snapshot().map(({ itemId, content }) => ({ itemId, content }))).toEqual([
      { itemId: completionItemId("first"), content: "先澄清你的方向。" },
      { itemId: completionItemId("second"), content: "收到，我们继续。" },
      { itemId: completionItemId("third"), content: "收到，我们继续。" },
    ]);
  });

  it("isolates hidden protocol accumulation and empty replacement to the current completion", () => {
    const assembler = new AgentItemAssembler(`run:${runId}`);
    const events = [
      { itemId: completionItemId("first"), content: "先前的正常回答。", textMode: "replace" },
      { itemId: completionItemId("second"), content: "<think>PRIVATE" },
      { itemId: completionItemId("second"), content: "</think>新一轮正常回答。" },
      { itemId: completionItemId("second"), content: "", textMode: "replace" },
    ];
    const updates = events.map((event, index) => accumulateDurableTextEvent({
      assembler, runId, sequence: index + 1, event, currentText: "",
    }));
    expect(updates.map((item) => item?.content)).toEqual(["先前的正常回答。", "", "新一轮正常回答。", ""]);
    expect(assembler.snapshot()).toEqual([expect.objectContaining({ itemId: completionItemId("first"), content: "先前的正常回答。" })]);
    expect(JSON.stringify(updates)).not.toContain("PRIVATE");
  });

  it("reconstructs persisted completions by completionId and does not add a checkpoint duplicate", () => {
    const events = [
      { sequence: 1, completionId: "first", content: "第一轮的回答。" },
      { sequence: 2, completionId: "second", content: "第二轮" },
      { sequence: 3, completionId: "second", content: "的回答。" },
      { sequence: 4, completionId: "third", content: "第二轮的回答。" },
    ].map(({ sequence, completionId, content }) => ({
      runId, sequence, type: "run.ui_event", createdAt: at,
      payload: { completionId, event: { type: "text", content } },
    }));
    const messages = conversationItemsToAgentMessages(projectConversationItems({
      conversationId: 78, runId, events, assistantText: "第二轮的回答。", now: at,
    }));
    expect(messages.map(({ itemId, content }) => ({ itemId, content }))).toEqual([
      { itemId: completionItemId("first"), content: "第一轮的回答。" },
      { itemId: completionItemId("second"), content: "第二轮的回答。" },
      { itemId: completionItemId("third"), content: "第二轮的回答。" },
    ]);
  });

  it("prefers the public itemId and avoids overwriting live text with a previous checkpoint", () => {
    const messages = conversationItemsToAgentMessages(projectConversationItems({
      conversationId: 78, runId, assistantText: "上一轮已完成回答。", now: at,
      events: [{ runId, sequence: 1, type: "run.ui_event", createdAt: at, payload: {
        completionId: "wrong-legacy-id",
        event: { type: "text", itemId: completionItemId("current"), content: "当前回答正在生成", textMode: "replace" },
      } }],
    }));
    expect(messages).toEqual([expect.objectContaining({ itemId: completionItemId("current"), content: "当前回答正在生成" })]);
  });

  it("retains the legacy event and checkpoint fallbacks when no completion identity exists", () => {
    const streamed = accumulateDurableTextEvent({
      assembler: new AgentItemAssembler(`run:${runId}`), runId, sequence: 1,
      currentText: "", event: { type: "text", content: "旧流式回答。" },
    });
    expect(streamed).toEqual({ itemId: `run:${runId}:assistant`, content: "旧流式回答。" });
    expect(conversationItemsToAgentMessages(projectConversationItems({
      conversationId: 78, runId, assistantText: "旧快照回答。", now: at,
    }))).toEqual([expect.objectContaining({ itemId: `${runId}:assistant`, content: "旧快照回答。" })]);
  });

  it("does not mark a previous checkpoint completion as new when the next completion is streaming", () => {
    const items = projectConversationItems({
      conversationId: 78, runId, assistantText: "上一轮已完成回答。", assistantItemId: completionItemId("previous"),
      events: [
        { runId, sequence: 10, type: "run.ui_event", createdAt: at, payload: {
          completionId: "previous", event: { type: "text", content: "上一轮已完成回答。", textMode: "replace" },
        } },
        { runId, sequence: 20, type: "run.ui_event", createdAt: "2026-11-04T10:00:10.000Z", payload: {
          completionId: "current", event: { type: "text", content: "当前回答正在生成", textMode: "replace" },
        } },
      ],
    });
    expect(items.map(({ itemId, eventCursor, updatedAt }) => ({ itemId, eventCursor, updatedAt }))).toEqual([
      { itemId: completionItemId("previous"), eventCursor: 10, updatedAt: at },
      { itemId: completionItemId("current"), eventCursor: 20, updatedAt: "2026-11-04T10:00:10.000Z" },
    ]);
  });
});
