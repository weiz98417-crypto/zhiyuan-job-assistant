import { AsyncLocalStorage } from "node:async_hooks";
import { contextSourceAllowed, intersectContextReadScopes, type ContextReadScope, type PrivateContextSource } from "@/lib/agent/context-read-scope";

interface ReadExecution { userId: string; scope: ContextReadScope; accesses: Array<{ source: PrivateContextSource; caller: string; allowed: boolean; cacheHit: boolean }> }
const executions = new AsyncLocalStorage<ReadExecution>();

export function withAgentReadScope<T>(userId: string, scope: ContextReadScope, operation: () => T): T {
  const parent = executions.getStore();
  if (parent && parent.userId !== userId) throw new Error("context_owner_denied");
  return executions.run({ userId, scope: intersectContextReadScopes(parent?.scope, scope), accesses: parent?.accesses || [] }, operation);
}

export function currentAgentReadScope(): ContextReadScope | undefined { return executions.getStore()?.scope; }
export function agentReadAccesses() { return executions.getStore()?.accesses || []; }
export function drainAgentReadAccesses() {
  const accesses = executions.getStore()?.accesses;
  if (!accesses || accesses.length === 0) return [];
  return accesses.splice(0, accesses.length);
}

export function assertAgentSourceRead(source: PrivateContextSource, caller: string, userId?: string, cacheHit = false): void {
  const execution = executions.getStore();
  if (!execution) return;
  const allowed = (!userId || execution.userId === userId) && contextSourceAllowed(execution.scope, source);
  execution.accesses.push({ source, caller, allowed, cacheHit });
  if (!allowed) throw new Error(`context_source_denied:${source}`);
}
