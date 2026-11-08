import { resolveConversationIntentConstraints, type IntentConstraints } from "@/lib/agent/intent-constraints";
import type { DurableAgentRunService, ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export async function loadConversationIntentConstraints(
  runtime: DurableAgentRunService,
  principal: ExecutionPrincipal,
  conversationId: number | null,
): Promise<IntentConstraints | undefined> {
  if (conversationId === null) return undefined;
  const runs = await runtime.listRuns(principal, { conversationId, activeOnly: false, limit: 100 });
  const sourceRun = runs.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  if (!sourceRun) return undefined;
  const inputs = await runtime.listContextInputs(principal, sourceRun.id);
  return resolveConversationIntentConstraints(inputs
    .filter((input) => input.content.persistInConversation !== false)
    .map((input) => input.content.content));
}
