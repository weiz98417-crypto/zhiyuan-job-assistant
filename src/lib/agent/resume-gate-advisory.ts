import { getDataRepositories } from "@/lib/data-repositories";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export interface ResumeGateAdvisoryItem {
  item: string;
  reason: string;
}

export interface ResumeGateAdvisory {
  sourceDraftId: string;
  advisoryReason?: string;
  flagged: ResumeGateAdvisoryItem[];
  flaggedCount: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function textValue(value: unknown, limit = 300): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

/** Best-effort bridge from a resume proposal back to the advisory draft that produced it. */
export async function loadResumeGateAdvisory(
  principal: ExecutionPrincipal,
  proposalId: string | undefined,
): Promise<ResumeGateAdvisory | null> {
  const id = typeof proposalId === "string" ? proposalId.trim() : "";
  if (!id || !principal.userId) return null;
  try {
    const repositories = getDataRepositories();
    const proposal = await repositories.resumeEditProposals.get(id, principal.userId);
    if (!proposal?.proposed_content) return null;
    const drafts = await repositories.resumeDrafts.findByContent(principal.userId, proposal.proposed_content);
    for (const draft of drafts) {
      let parsed: unknown = draft.content_json;
      if (typeof parsed === "string") {
        try { parsed = JSON.parse(parsed); } catch { continue; }
      }
      const factuality = asRecord(asRecord(parsed)?.factuality);
      if (!factuality) continue;
      const rawFlagged = Array.isArray(factuality.flagged) ? factuality.flagged : [];
      const advisory = factuality.advisory === true;
      if (!advisory && rawFlagged.length === 0) continue;
      const seen = new Set<string>();
      const flagged: ResumeGateAdvisoryItem[] = [];
      for (const entry of rawFlagged) {
        const record = asRecord(entry);
        if (!record) continue;
        const item = textValue(record.item);
        const reason = textValue(record.reason);
        if (!item && !reason) continue;
        const key = `${item}\u0000${reason}`;
        if (seen.has(key)) continue;
        seen.add(key);
        flagged.push({ item, reason });
        if (flagged.length >= 20) break;
      }
      const advisoryReason = textValue(factuality.advisoryReason);
      if (!flagged.length && !advisoryReason) continue;
      return {
        sourceDraftId: draft.id,
        ...(advisoryReason ? { advisoryReason } : {}),
        flagged,
        flaggedCount: rawFlagged.length,
      };
    }
    return null;
  } catch {
    // Advisory display must never block the approval gate.
    return null;
  }
}
