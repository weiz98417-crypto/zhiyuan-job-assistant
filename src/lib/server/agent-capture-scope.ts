import { AsyncLocalStorage } from "node:async_hooks";
import { getDatabaseDriver, isPostgresConfigured, withPostgresClient } from "@/lib/postgres";
import { resolveProfileSignalCapturePolicy, type ProfileCaptureDomain } from "@/lib/agent/profile-signal-capture-policy";
import { acquireProfileCaptureScope } from "@/lib/server/profile-capture-lifecycle";
import { AgentWriteAuthorizationError, assertAgentWriteAllowed } from "@/lib/server/agent-write-authorization";

interface CaptureExecution {
  userId: string;
  runId: string;
  conversationId: number | null;
  requestId: string | null;
  signal?: AbortSignal;
  workerId?: string;
  fencingToken?: number;
}

const executions = new AsyncLocalStorage<CaptureExecution>();

export async function withAgentCaptureContext<T>(input: { principal: { userId: string }; runId: string; captureRequestId?: string;
  signal?: AbortSignal; workerId?: string; fencingToken?: number }, operation: () => Promise<T>): Promise<T> {
  if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) return operation();
  const source = await withPostgresClient(async (client) => (await client.query<{ session_id: string | null; request_id: string }>(`
    SELECT run.session_id, input.request_id FROM agent_runs run
    JOIN agent_run_inputs input ON input.run_id=run.id AND input.user_id=run.user_id
    WHERE run.id=$1 AND run.user_id=$2 AND input.request_id=$3
      AND input.input_type='turn' AND input.status IN ('pending','consumed')
    LIMIT 1
  `, [input.runId, input.principal.userId, input.captureRequestId ?? "__missing_capture_request__"])).rows[0]);
  return executions.run({ userId: input.principal.userId, runId: input.runId,
    conversationId: source?.session_id ? Number(source.session_id) : null, requestId: source?.request_id ?? null,
    signal: input.signal, workerId: input.workerId, fencingToken: input.fencingToken }, operation);
}

export async function withAgentPersonalWrite<T>(userId: string, domain: ProfileCaptureDomain,
  operation: (scope?: Record<string, unknown>) => Promise<T>, denied: () => T, evidenceText?: string): Promise<T> {
  try { await assertAgentWriteAllowed(domain === "memory_index" || domain === "memory_candidate" ? "memory_candidate" : "profile",
    domain === "memory_index" || domain === "memory_candidate" ? "memory" : "profile", userId); }
  catch (error) { if (error instanceof AgentWriteAuthorizationError) return denied(); throw error; }
  const execution = executions.getStore();
  if (!execution) return operation();
  if (execution.userId !== userId || execution.conversationId === null || !execution.requestId) return denied();
  const release = await acquireProfileCaptureScope(userId, execution.conversationId);
  try {
    if (execution.signal?.aborted) return denied();
    const live = await withPostgresClient(async (client) => (await client.query(`
      SELECT status,owner_id,fencing_token FROM agent_runs WHERE id=$1 AND user_id=$2
    `, [execution.runId, userId])).rows[0]);
    if (!live || ["cancel_requested", "cancelled", "failed", "succeeded", "paused"].includes(live.status)
      || execution.workerId && (live.owner_id !== execution.workerId || Number(live.fencing_token) !== execution.fencingToken)) return denied();
    const { loadProfileSignalCaptureContext } = await import("@/lib/server/profile-signal-capture-context");
    const context = await loadProfileSignalCaptureContext(userId, execution.conversationId, execution.runId, execution.requestId);
    if (!context) return denied();
    const policy = resolveProfileSignalCapturePolicy(context.content, context.priorUserContent);
    if (!policy.allowedWriteDomains.includes(domain)) return denied();
    if (evidenceText !== undefined) {
      const quote = evidenceText.trim();
      const inputs = [...context.priorUserContent, context.content];
      if (!quote || !inputs.some((text, index) => text.includes(quote)
        && resolveProfileSignalCapturePolicy(text, inputs.slice(0, index)).allowedWriteDomains.includes(domain))) return denied();
    }
    return await operation({ ...policy, ownerId: userId, conversationId: execution.conversationId,
      runId: execution.runId, requestId: execution.requestId });
  } finally {
    await release();
  }
}
