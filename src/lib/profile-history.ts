import type { ProfileHistoryEntry } from "@/types";

const MAX_HISTORY_ENTRIES = 50;

function isHistoryEntry(value: unknown): value is ProfileHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.event === "string" && Array.isArray(entry.changes);
}

function historyKey(entry: ProfileHistoryEntry): string {
  return `${entry.event}\u0000${entry.changes.map((change) => String(change)).join("\u0001")}`;
}

function asHistory(value: unknown): ProfileHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isHistoryEntry).map((entry) => ({
    timestamp: typeof entry.timestamp === "string" ? entry.timestamp : "",
    event: entry.event,
    changes: entry.changes.map(String),
  }));
}

/**
 * Append engine history without duplicating an entry that carries the same
 * event and change summary. Re-analysis at a later timestamp updates the
 * original entry instead of appending a copy.
 */
export function mergeProfileHistory(existing: unknown, incoming: unknown): ProfileHistoryEntry[] {
  const order: string[] = [];
  const byKey = new Map<string, ProfileHistoryEntry>();
  for (const entry of [...asHistory(existing), ...asHistory(incoming)]) {
    const key = historyKey(entry);
    if (!byKey.has(key)) order.push(key);
    byKey.set(key, entry);
  }
  return order.map((key) => byKey.get(key)!).slice(-MAX_HISTORY_ENTRIES);
}
