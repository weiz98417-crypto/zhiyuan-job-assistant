import { intersectContextReadScopes, resetsContextInputBoundary, resolveContextReadScope, unrestrictedContextReadScope } from "@/lib/agent/context-read-scope";
import type { AgentTaskContract } from "@/lib/agent/task-contract";
import type { AgentRunCheckpoint, AgentRunSnapshot, DurableAgentRunService } from "./durable-agent-run";

export async function resolveRunReadPolicy(runtime: DurableAgentRunService, run: AgentRunSnapshot, checkpoint?: AgentRunCheckpoint | null) {
  const principal = { userId: run.userId };
  const inputs = await runtime.listContextInputs(principal, run.id);
  let scope = unrestrictedContextReadScope();
  let boundary = 0;
  for (let index = 0; index < inputs.length; index++) {
    const next = resolveContextReadScope(inputs[index].content.content, scope);
    if (resetsContextInputBoundary(inputs[index].content.content) || JSON.stringify(next) !== JSON.stringify(scope)) boundary = index;
    scope = next;
  }
  const saved = checkpoint === undefined ? await runtime.getLatestCheckpoint(principal, run.id) : checkpoint;
  const contract = (saved?.context.taskContract || run.contract) as AgentTaskContract | undefined;
  scope = intersectContextReadScopes(contract?.routing?.contextReadScope, scope);
  for (const input of await runtime.listPendingInputs(principal, run.id)) scope = resolveContextReadScope(input.content.content, scope);
  return { scope, boundary, inputs };
}
