import { Pool, type PoolClient } from "pg";
import { getDatabaseDriver, isPostgresConfigured, withPostgresClient } from "@/lib/postgres";
import { resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";

let scopePool: Pool | undefined;

class CaptureScopeBusyError extends Error {}

export async function withProfileCaptureClient<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (true) {
    try {
      return await withPostgresClient(operation);
    } catch (error) {
      if (!(error instanceof CaptureScopeBusyError) || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

export async function lockProfileCaptureScope(client: PoolClient, userId: string, conversationId: number | null): Promise<void> {
  if (conversationId === null) return;
  const result = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [JSON.stringify(["profile-capture/v1", userId, conversationId])]);
  if (result.rows[0]?.acquired === false) throw new CaptureScopeBusyError("Profile capture scope is busy; retry this input");
}

export async function acquireProfileCaptureScope(userId: string, conversationId: number): Promise<() => Promise<void>> {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0 || getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) {
    return async () => undefined;
  }
  scopePool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  const client = await scopePool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(["profile-capture/v1", userId, conversationId])]);
  } catch (error) {
    try { await client.query("ROLLBACK"); } finally { client.release(); }
    throw error;
  }
  return async () => {
    try { await client.query("COMMIT"); } finally { client.release(); }
  };
}

export async function closeProfileCaptureScopePool(): Promise<void> {
  const previous = scopePool;
  scopePool = undefined;
  await previous?.end();
}

export async function retireWithdrawnProfileCandidates(client: PoolClient, userId: string, conversationId: number | null, input: { content: string; persistInConversation?: boolean }): Promise<void> {
  if (conversationId === null || input.persistInConversation === false
    || resolveProfileSignalCapturePolicy(input.content).reason !== "personal_capture_forbidden") return;
  await client.query(`
    UPDATE profile_signals
    SET content_json = content_json || '{"status":"rejected","rejectedReason":"capture_scope_withdrawn"}'::jsonb
    WHERE user_id=$1 AND session_id=$2 AND source='auto_scan'
      AND content_json->>'status'='candidate'
      AND content_json->'captureScope'->>'version'='profile-capture/v1'
      AND content_json->'captureScope'->>'ownerId'=$1
  `, [userId, String(conversationId)]);
  await client.query(`
    UPDATE memory_admission_candidates
    SET status='rejected', resolved_at=NOW(),
        evidence_json = evidence_json || '{"rejectedReason":"capture_scope_withdrawn"}'::jsonb
    WHERE user_id=$1 AND status='pending'
      AND evidence_json->'metadata'->'captureScope'->>'version'='profile-capture/v1'
      AND evidence_json->'metadata'->'captureScope'->>'ownerId'=$1
      AND evidence_json->'metadata'->'captureScope'->>'conversationId'=$2
  `, [userId, String(conversationId)]);
}
