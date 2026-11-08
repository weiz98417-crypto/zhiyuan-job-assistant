/**
 * Semantic extraction compatibility helpers.
 * Durable memory is owned by the server governed ledger; these client helpers
 * only preserve the extraction API used by legacy screens.
 */

export interface SemanticFacts {
  skills: string[];
  salary: { min?: number; max?: number; currency?: string };
  industries: string[];
  roles: string[];
  dealbreakers: string[];
  preferences: Record<string, string>;
}

/** Legacy extraction API; durable memory is owned by the server governed ledger. */
export async function extractFacts(
  messages: { role: string; content: string }[],
): Promise<SemanticFacts | null> {
  void messages;
  return null;
}

/** Legacy compatibility hook. Governed memory candidates are server-owned. */
export async function saveSemanticFacts(facts: SemanticFacts): Promise<void> {
  void facts;
}

/** Legacy compatibility hook. Client memory is not an authority for Agent context. */
export async function loadSemanticContext(): Promise<string> {
  return "";
}
