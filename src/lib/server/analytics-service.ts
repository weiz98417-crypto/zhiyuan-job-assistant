import { withPostgresClient } from "@/lib/postgres";
import { buildAnalyticsSnapshot, type AnalyticsRange } from "@/lib/analytics-snapshot";
import type { PoolClient } from "pg";
import { memoryFactSuppressionSql, memorySourcePresenceSql } from "@/lib/memory/erasure-sql";
import { REJECTION_LABEL_DESCRIPTIONS } from "@/lib/server/rejection-parsing";
import type { AnalyticsRow } from "@/lib/analytics-snapshot";

function jsonObject(value: unknown): AnalyticsRow {
  if (typeof value === "string") { try { return jsonObject(JSON.parse(value)); } catch { return {}; } }
  return value && typeof value === "object" && !Array.isArray(value) ? value as AnalyticsRow : {};
}

async function readConfirmedRejections(client: PoolClient, userId: string, applications: AnalyticsRow[], now: Date) {
  // Use the transaction's connection so a one-connection pool cannot deadlock.
  const gate = (await client.query("SELECT state FROM memory_runtime_gates WHERE gate_name='read'")).rows[0];
  if (gate?.state !== "open") throw new Error("Memory read gate is closed");
  const facts = (await client.query(`
    SELECT f.id, f.user_id, f.subject, f.object_json, f.valid_at,
           e.source_type, e.source_id, e.content_json
    FROM memory_facts f
    JOIN memory_episodes e ON e.id=f.source_episode_id AND e.user_id=f.user_id
    WHERE f.user_id=$1 AND f.predicate='rejection_reason' AND f.invalid_at IS NULL AND date_trunc('milliseconds', f.valid_at) <= $2
      AND e.source_type='application'
      AND EXISTS (SELECT 1 FROM memory_partitions p WHERE p.user_id=f.user_id AND p.partition=f.partition AND 'user'=ANY(p.readable_agents))
      AND ${memorySourcePresenceSql("e")}
      AND NOT ${memoryFactSuppressionSql("f", "e")}
      AND ((e.content_json->>'confirmedByUser'='true' AND EXISTS (
        SELECT 1 FROM memory_admission_candidates c
        WHERE c.user_id=f.user_id AND c.fact_id=f.id AND c.status='confirmed'
          AND c.source_type=e.source_type AND c.source_id=e.source_id
      )) OR (e.source_id LIKE 'rejection:%'
        AND e.content_json->>'admissionReason'='verified_task_artifact'
        AND e.content_json->'evidence'->>'extractionMethod'='rejection_notice_user_confirmed'
        AND e.content_json->'evidence'->>'verifiedReadBack'='true'
        AND length(btrim(e.content_json->'evidence'->>'artifactId'))>0
        AND length(btrim(e.content_json->'evidence'->>'resultEvidence'))>0))
    ORDER BY f.valid_at, f.id
  `, [userId, now])).rows;
  return facts.flatMap((fact) => {
    const object = jsonObject(fact.object_json), content = jsonObject(fact.content_json), evidence = jsonObject(content.evidence);
    const label = typeof object.reasonLabel === "string" ? object.reasonLabel : "";
    if (!Object.hasOwn(REJECTION_LABEL_DESCRIPTIONS, label) || typeof evidence.quote !== "string" || !evidence.quote.trim()) return [];
    const applicationId = Number(object.applicationId);
    const matches = Number.isSafeInteger(applicationId) && applicationId > 0
      ? applications.filter((app) => Number(app.id) === applicationId && app.user_id === fact.user_id)
      : applications.filter((app) => app.user_id === fact.user_id && typeof object.role === "string" && object.role.trim()
        && String(app.company).trim() === String(object.company ?? fact.subject).trim() && String(app.role).trim() === object.role.trim());
    // Older rejection sources have a content fingerprint instead of an application ID.
    // Only an exact, unique owner/company/role match can bind them to an application.
    if (matches.length !== 1) return [];
    return [{ application_id: Number(matches[0].id), user_id: fact.user_id,
      reason: REJECTION_LABEL_DESCRIPTIONS[label as keyof typeof REJECTION_LABEL_DESCRIPTIONS], quote: evidence.quote,
      source: `${fact.source_type}:${fact.source_id}`, evidence_id: Number(fact.id), kind: "memory_fact", confirmed: true, created_at: fact.valid_at }];
  });
}

/** One owner, one consistent database snapshot, no presentation-layer row limit. */
export async function getUserAnalytics(userId: string, range: AnalyticsRange = "8w", now = new Date()) {
  if (!userId) throw new Error("Analytics requires an authenticated owner");
  return withPostgresClient(async (client) => {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      const applications = (await client.query("SELECT * FROM applications WHERE user_id=$1 ORDER BY id", [userId])).rows;
      const events = (await client.query("SELECT e.* FROM application_events e JOIN applications a ON a.id=e.application_id AND a.user_id=e.user_id WHERE e.user_id=$1 ORDER BY e.created_at,e.id", [userId])).rows;
      const interviews = (await client.query("SELECT i.* FROM application_interviews i JOIN applications a ON a.id=i.application_id AND a.user_id=i.user_id WHERE i.user_id=$1 ORDER BY i.scheduled_at,i.id", [userId])).rows;
      const rejectionEvidence = await readConfirmedRejections(client, userId, applications, now);
      const snapshot = buildAnalyticsSnapshot({ applications, events, interviews, rejectionEvidence }, range, now);
      await client.query("COMMIT");
      return snapshot;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}
