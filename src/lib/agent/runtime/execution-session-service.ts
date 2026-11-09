import { getDataRepositories } from "@/lib/data-repositories";
import { getDatabaseDriver, isPostgresConfigured } from "@/lib/postgres";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import type { InterviewSessionState } from "@/types";
import type { DurableRunContextMaterial } from "@/lib/agent/runtime/run-context";
import { reconcileRunGateMessages } from "@/lib/agent/run-gate-message-status";
import { getSessionMemoryAdapter } from "@/lib/memory/postgres-memory";
import { fromSessionMemoryMessage, toSessionMemoryMessage, type ExecutionConversationMessage } from "@/lib/memory/session-message-codec";

export type { ExecutionConversationMessage } from "@/lib/memory/session-message-codec";

export function reconcileExecutionRunGates(
  messages: ExecutionConversationMessage[],
  gates: DurableRunContextMaterial["gates"],
): ExecutionConversationMessage[] {
  return reconcileRunGateMessages(messages, gates);
}

export async function loadExecutionConversation(
  principal: ExecutionPrincipal,
  conversationId: number | null,
): Promise<ExecutionConversationMessage[]> {
  if (conversationId === null) return [];
  const row = await getDataRepositories().sessions.get(conversationId, principal.userId);
  if (!row) return [];
  if (!usesDurableSessionMemory()) {
    return parseConversationMessages(row.messages_json ?? row.messages);
  }
  const adapter = getSessionMemoryAdapter();
  const stored = await adapter.load({ userId: principal.userId, conversationId });
  if (stored.length) return stored.map(fromSessionMemoryMessage);

  const legacy = parseConversationMessages(row.messages_json ?? row.messages);
  if (!legacy.length) return [];
  await adapter.append(
    { userId: principal.userId, conversationId },
    legacy.map((message, index) => toSessionMemoryMessage(message, index)),
    `legacy-session:${conversationId}`,
  );
  return (await adapter.load({ userId: principal.userId, conversationId })).map(fromSessionMemoryMessage);
}

function parseConversationMessages(value: unknown): ExecutionConversationMessage[] {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value as ExecutionConversationMessage[] : [];
}

export async function saveExecutionConversation(
  principal: ExecutionPrincipal,
  conversationId: number | null,
  messages: ExecutionConversationMessage[],
): Promise<void> {
  if (conversationId === null) return;
  const sessions = getDataRepositories().sessions;
  const row = await sessions.get(conversationId, principal.userId);
  if (!row) throw new Error("Agent Conversation not found");
  if (!usesDurableSessionMemory()) {
    const updated = await sessions.update(conversationId, principal.userId, {
      messages,
    });
    if (!updated) throw new Error("Agent Conversation not found");
    return;
  }
  await getSessionMemoryAdapter().append(
    { userId: principal.userId, conversationId },
    messages.map((message, index) => toSessionMemoryMessage(message, index)),
  );
}

function usesDurableSessionMemory(): boolean {
  return getDatabaseDriver() === "postgres" && isPostgresConfigured();
}

export function parseInterviewState(value: unknown): InterviewSessionState | undefined {
  if (!value) return undefined;
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && (parsed as InterviewSessionState).planSnapshot
      ? parsed as InterviewSessionState
      : undefined;
  } catch {
    return undefined;
  }
}
