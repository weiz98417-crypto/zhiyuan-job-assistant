import type { ExecutionConversationMessage } from "@/lib/memory/session-message-codec";

// Ticket 13: single token-estimation and context-budget source of truth for both
// the durable engine and the loop. Estimation is calibrated against provider
// usage (prompt_tokens / estimate), clamped so a bad sample cannot wreck budgets.
export const IMAGE_TOKEN_RESERVATION = 1_500;
const CJK_TOKENS_PER_CHAR = 1.6;
const ASCII_TOKENS_PER_CHAR = 0.3;
const DEFAULT_CONTEXT_WINDOW_TOKENS = 1_000_000;
const DEFAULT_MODEL_MAX_TOKENS = 16_384;
const DEFAULT_SAFETY_TOKENS = 8_000;
const DEFAULT_CONTEXT_MAX_TOKENS = 200_000;

export interface CompactableMessage {
  role: string;
  content: string;
  images?: string[];
  toolName?: string;
  timestamp?: string;
}

export function estimateTextTokens(content: string): number {
  if (!content) return 0;
  let cjk = 0;
  for (const char of content) {
    const code = char.codePointAt(0) || 0;
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)
      || (code >= 0xf900 && code <= 0xfaff) || (code >= 0x3040 && code <= 0x30ff)) cjk += 1;
  }
  const other = content.length - cjk;
  return Math.ceil(cjk * CJK_TOKENS_PER_CHAR + other * ASCII_TOKENS_PER_CHAR);
}

export function estimateConversationTokens(
  messages: ReadonlyArray<{ role: string; content: string; images?: string[] }>,
  calibration = 1,
): number {
  const factor = clampCalibration(calibration);
  let total = 0;
  for (const message of messages) {
    total += Math.ceil(estimateTextTokens(message.content) * factor)
      + (message.images?.length || 0) * IMAGE_TOKEN_RESERVATION;
  }
  return total;
}

export function clampCalibration(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(3, Math.max(0.5, value));
}

export function contextInputBudgetTokens(): number {
  const windowTokens = positiveInteger(process.env.AGENT_CONTEXT_WINDOW_TOKENS, DEFAULT_CONTEXT_WINDOW_TOKENS);
  const maxOutputTokens = positiveInteger(process.env.AGENT_MODEL_MAX_TOKENS, DEFAULT_MODEL_MAX_TOKENS);
  const safetyTokens = positiveInteger(process.env.AGENT_CONTEXT_SAFETY_TOKENS, DEFAULT_SAFETY_TOKENS);
  const ceilingTokens = positiveInteger(process.env.AGENT_CONTEXT_MAX_TOKENS, DEFAULT_CONTEXT_MAX_TOKENS);
  return Math.max(4_000, Math.min(ceilingTokens, windowTokens - maxOutputTokens - safetyTokens));
}

export interface CompactConversationOptions {
  budgetTokens: number;
  calibration?: number;
}

export interface CompactConversationResult<T extends CompactableMessage> {
  messages: T[];
  compacted: boolean;
  omittedCount: number;
}

export function compactConversation<T extends CompactableMessage>(
  messages: T[],
  options: CompactConversationOptions,
): CompactConversationResult<T> {
  const budget = Math.max(2_000, Math.floor(options.budgetTokens));
  const calibration = clampCalibration(options.calibration ?? 1);
  const cost = (message: CompactableMessage) => estimateTextTokens(message.content) * calibration
    + (message.images?.length || 0) * IMAGE_TOKEN_RESERVATION;
  const total = messages.reduce((sum, message) => sum + cost(message), 0);
  if (total <= budget) return { messages: messages.map(cloneMessage), compacted: false, omittedCount: 0 };

  const anchor = isCompactionMessage(messages[0]) ? messages[0] : null;
  const body = anchor ? messages.slice(1) : messages;
  const pinned = pinIndices(body);
  const units = buildUnits(body);
  const retainedBudget = Math.floor(budget * 0.72);

  const keptUnitIds = new Set<number>();
  let retainedCost = 0;
  for (let unitIndex = units.length - 1; unitIndex >= 0; unitIndex -= 1) {
    const unit = units[unitIndex];
    const unitCost = unit.indices.reduce((sum, index) => sum + cost(body[index]), 0);
    const hasPin = unit.indices.some((index) => pinned.has(index));
    if (hasPin || retainedCost + unitCost <= retainedBudget) {
      keptUnitIds.add(unitIndex);
      retainedCost += unitCost;
      continue;
    }
    break;
  }
  // Pinned units older than the retention tail must still be kept (e.g. contract).
  for (const index of pinned) {
    const unitIndex = unitIndexOf(units, index);
    if (!keptUnitIds.has(unitIndex)) {
      keptUnitIds.add(unitIndex);
      retainedCost += units[unitIndex].indices.reduce((sum, item) => sum + cost(body[item]), 0);
    }
  }

  const retained: T[] = [];
  const omitted: T[] = [];
  units.forEach((unit, unitIndex) => {
    const target = keptUnitIds.has(unitIndex) ? retained : omitted;
    for (const index of unit.indices) target.push(cloneMessage(body[index]));
  });
  if (omitted.length === 0) return { messages: messages.map(cloneMessage), compacted: false, omittedCount: 0 };

  const digestBudget = Math.max(400, budget - retainedCost - 100);
  // Keep the previous digest body verbatim (bounded) as an anchor; re-summarizing
  // a summary degrades evidence, so only newly omitted messages are digested.
  const anchorBody = anchor ? anchor.content.replace(/^\[CONTEXT_COMPACTION[^\n]*\]\n?/, "") : "";
  const anchorContent = truncateTokenTail(anchorBody, Math.floor(digestBudget * 0.6));
  const freshDigest = truncateTokenTail(omitted
    .map((message) => `[${message.role}${message.toolName ? `:${message.toolName}` : ""}] ${message.content.replace(/\s+/g, " ").slice(0, 240)}`)
    .join("\n"), Math.max(200, digestBudget - estimateTextTokens(anchorContent) - 20));
  const digestMessage: ExecutionConversationMessage = {
    role: "system",
    content: `[CONTEXT_COMPACTION omitted=${(anchor ? anchorOmittedCount(anchor) : 0) + omitted.length}]\n${[anchorContent, freshDigest].filter(Boolean).join("\n")}`,
    timestamp: new Date().toISOString(),
  };
  return { messages: [digestMessage as T, ...retained], compacted: true, omittedCount: omitted.length };
}

function pinIndices(messages: CompactableMessage[]): Set<number> {
  const pinned = new Set<number>();
  messages.forEach((message, index) => {
    // System prompts (contract, coach persona, digests) and verified facts are
    // never omitted; dropping them silently changes model behavior.
    if (message.role === "system" || isVerifiedToolFact(message)) pinned.add(index);
  });
  const lastUser = findLastIndex(messages, (message) => message.role === "user" && !isVerifiedToolFact(message));
  if (lastUser >= 0) pinned.add(lastUser);
  const lastTool = findLastIndex(messages, (message) => Boolean(message.toolName) || message.role === "tool");
  if (lastTool >= 0) {
    pinned.add(lastTool);
    if (lastTool > 0 && messages[lastTool - 1].role === "assistant") pinned.add(lastTool - 1);
  }
  return pinned;
}

function findLastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index])) return index;
  }
  return -1;
}

function buildUnits(messages: CompactableMessage[]): Array<{ indices: number[] }> {
  const units: Array<{ indices: number[] }> = [];
  let current: { indices: number[] } | null = null;
  messages.forEach((message, index) => {
    if (message.role === "user" && !isVerifiedToolFact(message)) {
      current = { indices: [index] };
      units.push(current);
      return;
    }
    if (!current) {
      current = { indices: [] };
      units.push(current);
    }
    current.indices.push(index);
  });
  return units.filter((unit) => unit.indices.length > 0);
}

function unitIndexOf(units: Array<{ indices: number[] }>, index: number): number {
  for (let unitIndex = 0; unitIndex < units.length; unitIndex += 1) {
    if (units[unitIndex].indices.includes(index)) return unitIndex;
  }
  return units.length - 1;
}

function isVerifiedToolFact(message: CompactableMessage): boolean {
  return message.content.startsWith("[VERIFIED_TOOL_FACT");
}

function isCompactionMessage(message: CompactableMessage | undefined): message is CompactableMessage {
  return Boolean(message && message.role === "system" && message.content.startsWith("[CONTEXT_COMPACTION"));
}

function anchorOmittedCount(anchor: CompactableMessage): number {
  const match = anchor.content.match(/omitted=(\d+)/);
  return match ? Number(match[1]) || 0 : 0;
}

function truncateTokenTail(text: string, maxTokens: number): string {
  const estimated = estimateTextTokens(text);
  if (estimated <= maxTokens || text.length === 0) return text;
  const tokensPerChar = estimated / text.length;
  const maxChars = Math.max(200, Math.floor(maxTokens / Math.max(tokensPerChar, 0.05)));
  return text.slice(-maxChars);
}

function cloneMessage<T extends CompactableMessage>(message: T): T {
  return { ...message, ...(message.images ? { images: [...message.images] } : {}) };
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}