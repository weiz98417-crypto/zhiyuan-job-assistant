import { AgentItemAssembler } from "@/lib/agent/item-projection";

export function accumulateDurableTextEvent(input: {
  assembler: AgentItemAssembler | null;
  runId: string;
  sequence: number;
  event: Record<string, unknown>;
  currentText: string;
}): { content: string; itemId: string } | null {
  const text = typeof input.event.content === "string" ? input.event.content : "";
  if (!text && input.event.textMode !== "replace") return null;
  const item = input.assembler?.apply({
    cursor: input.sequence,
    type: input.event.textMode === "replace" ? "completed" : "delta",
    itemId: typeof input.event.itemId === "string" && input.event.itemId.trim()
      ? input.event.itemId
      : `run:${input.runId}:assistant`,
    content: text,
  });
  if (!item) return null;
  return {
    content: item.content,
    itemId: item.itemId,
  };
}
