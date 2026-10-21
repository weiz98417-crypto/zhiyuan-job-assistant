import { createHash } from "node:crypto";

export interface SessionMemoryMessage { id?: string; role: string; content: string; createdAt?: string; metadata?: Record<string, unknown> }

export interface ExecutionConversationMessage {
  id?: string;
  itemId?: string;
  role: string;
  content: string;
  images?: string[];
  toolName?: string;
  toolResult?: unknown;
  timestamp?: string;
}

export function resolveExecutionRole(message: SessionMemoryMessage): string {
  const execution = message.metadata?.execution;
  const originalRole = execution && typeof execution === "object" && !Array.isArray(execution)
    ? (execution as Record<string, unknown>).role
    : undefined;
  return typeof originalRole === "string" ? originalRole : message.role;
}

export function toSessionMemoryMessage(message: ExecutionConversationMessage & Partial<SessionMemoryMessage>, index: number): SessionMemoryMessage {
  const previous = message.metadata?.execution;
  const execution: Record<string, unknown> = {
    ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}),
    role: resolveExecutionRole(message),
  };
  if (message.images) execution.images = [...message.images];
  if (message.toolName) execution.toolName = message.toolName;
  if (message.toolResult !== undefined) execution.toolResult = message.toolResult;
  return {
    id: message.id || message.itemId || createHash("sha256")
      .update(`${message.role}\u0000${message.timestamp || ""}\u0000${index}`)
      .digest("hex"),
    role: message.role,
    content: message.content,
    createdAt: message.timestamp || message.createdAt,
    metadata: { ...message.metadata, execution },
  };
}

export function fromSessionMemoryMessage(message: SessionMemoryMessage): ExecutionConversationMessage {
  const execution = message.metadata?.execution;
  const metadata = execution && typeof execution === "object" && !Array.isArray(execution)
    ? execution as Record<string, unknown>
    : {};
  return {
    id: message.id,
    itemId: message.id,
    role: resolveExecutionRole(message),
    content: message.content,
    images: Array.isArray(metadata.images) ? metadata.images.filter((value): value is string => typeof value === "string") : undefined,
    toolName: typeof metadata.toolName === "string" ? metadata.toolName : undefined,
    toolResult: metadata.toolResult,
    timestamp: message.createdAt,
  };
}
