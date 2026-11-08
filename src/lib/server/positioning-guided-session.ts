import type { GuidedSessionState } from "@/lib/agent/guided-session-state";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { withPostgresClient } from "@/lib/postgres";

export async function savePositioningGuidedSession(
  principal: ExecutionPrincipal,
  conversationId: number,
  session: GuidedSessionState,
  runStartedAt: string,
  runId: string,
): Promise<boolean> {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0 || !principal.userId || !runId
    || session.taskType !== "career_positioning_guidance" || !Number.isFinite(Date.parse(runStartedAt))) {
    throw new Error("Invalid positioning guided session");
  }
  const runTime = new Date(runStartedAt).toISOString();
  const stored = { ...session, updatedAt: new Date().toISOString(), lastRunStartedAt: runTime, lastRunId: runId };
  return withPostgresClient(async (client) => {
    const result = await client.query(`
      UPDATE sessions
      SET agent_state_json = jsonb_set(agent_state_json, '{serverGuidedSession}', $3::jsonb, true),
          updated_at = now()
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        AND jsonb_typeof(agent_state_json) = 'object'
        AND (
          agent_state_json #>> '{serverGuidedSession,lastRunStartedAt}' IS NULL
          OR agent_state_json #>> '{serverGuidedSession,lastRunStartedAt}' < $4
          OR (agent_state_json #>> '{serverGuidedSession,lastRunStartedAt}' = $4
              AND agent_state_json #>> '{serverGuidedSession,lastRunId}' = $5)
        )
      RETURNING id
    `, [conversationId, principal.userId, JSON.stringify(stored), runTime, runId]);
    return Boolean(result.rowCount);
  });
}
