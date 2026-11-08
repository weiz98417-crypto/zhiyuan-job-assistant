/**
 * Episodic Memory — legacy compatibility surface.
 *
 * The browser-side ReAct loop that generated session summaries through
 * /api/agent/think was removed in M1 (ADR-0023). Durable runs are the only
 * transcript writer; session digests are persisted with the session instead.
 * These helpers stay import-compatible but never call the legacy proxy.
 */

import { countUserMessages } from "./working";

const SUMMARIZE_THRESHOLD = 15;

export interface EpisodeSummary {
  content: string;
  createdAt: string;
}

/** Check if the conversation has grown enough to trigger a summary */
export function shouldSummarize(
  messages: { role: string; content: string }[],
): boolean {
  return countUserMessages(messages) > SUMMARIZE_THRESHOLD;
}

/** Legacy no-op. Browser-generated summaries are not authoritative for durable runs. */
export async function generateSummary(
  earlyMessages: { role: string; content: string }[],
): Promise<string> {
  void earlyMessages;
  return "";
}

export async function saveSummary(
  sessionId: number,
  summary: string,
): Promise<void> {
  void sessionId;
  void summary;
}

export async function loadSummary(sessionId: number): Promise<string> {
  void sessionId;
  return "";
}
