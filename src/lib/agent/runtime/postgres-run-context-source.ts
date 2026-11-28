import type { PoolClient } from "pg";
import { isRestrictedContextReadScope, PRIVATE_CONTEXT_SOURCES, type ContextReadScope } from "@/lib/agent/context-read-scope";
import { assertAgentSourceRead } from "@/lib/server/agent-read-scope";
import { withPostgresClient } from "@/lib/postgres";
import { normalizeAttempt } from "@/lib/agent/runtime/postgres-tool-attempt-store";
import { assertToolAttemptIdentity } from "@/lib/agent/runtime/tool-attempt-identity";
import { bindToolResult } from "@/lib/agent/runtime/tool-result-binding";
import { formatOfferReportModelContext } from "@/lib/agent/offer-report-model-context";
import type {
  DurableRunContextMaterial,
  DurableRunContextSource,
} from "@/lib/agent/runtime/run-context";

type WithClient = <T>(callback: (client: PoolClient) => Promise<T>) => Promise<T>;

export class PostgresRunContextSource implements DurableRunContextSource {
  constructor(private readonly withClient: WithClient = withPostgresClient) {}

  async load(principal: { userId: string }, runId: string, scope?: ContextReadScope): Promise<DurableRunContextMaterial> {
    const restricted = isRestrictedContextReadScope(scope);
    const stored = await this.withClient(async (client) => {
      const attempts = await client.query(`
          SELECT attempt.*
          FROM agent_tool_attempts attempt
          JOIN agent_runs run ON run.id = attempt.run_id
          WHERE attempt.run_id = $1 AND run.user_id = $2 AND attempt.status = 'succeeded'
            AND ($3::text[] IS NULL OR (
              attempt.result_json->'contextReadScope'->>'version' = 'context-read/v1'
              AND jsonb_typeof(attempt.result_json->'contextReadScope'->'allowedSources') = 'array'
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE
                WHEN jsonb_typeof(attempt.result_json->'contextReadScope'->'allowedSources') = 'array'
                THEN attempt.result_json->'contextReadScope'->'allowedSources' ELSE '[]'::jsonb END) source
                WHERE NOT (source = ANY($3::text[])))
            ))
          ORDER BY attempt.attempt_sequence ASC
        `, [runId, principal.userId, restricted ? scope!.allowedSources : null]);
      const recoveryAttempts = await client.query(`
          SELECT attempt.tool_name, attempt.status, attempt.effect_state,
                 attempt.error_json, attempt.updated_at
          FROM agent_tool_attempts attempt
          JOIN agent_runs run ON run.id = attempt.run_id
          WHERE attempt.run_id = $1 AND run.user_id = $2
            AND attempt.status <> 'succeeded'
            AND NOT $3::boolean
          ORDER BY attempt.attempt_sequence ASC
        `, [runId, principal.userId, restricted]);
      const gates = await client.query(`
          SELECT gate.id, gate.tool_name, gate.status, gate.scope_hash, gate.request_json, gate.resolved_at
          FROM agent_run_gates gate
          JOIN agent_runs run ON run.id = gate.run_id
          WHERE gate.run_id = $1 AND run.user_id = $2
          ORDER BY gate.created_at ASC
        `, [runId, principal.userId]);
      const evidence = await client.query(`
          SELECT event.event_type, event.payload_json
          FROM agent_run_events event
          JOIN agent_runs run ON run.id = event.run_id
          WHERE event.run_id = $1 AND run.user_id = $2
            AND event.event_type IN ('run.model_output_complete', 'run.model_output_interrupted')
            AND NOT $3::boolean
          ORDER BY event.sequence ASC
        `, [runId, principal.userId, restricted]);

      return { attempts: attempts.rows, recoveryAttempts: recoveryAttempts.rows, gates: gates.rows, evidence: evidence.rows };
    });
    const { recoveryAttempts, gates, evidence } = stored;
    const completed: Record<string, unknown>[] = [];
    const invalidAttempts: Array<{ toolName: string; summary: string }> = [];
    for (const row of stored.attempts) {
      const requiresBinding = Boolean(record(row.result_json).binding)
        || ["download_report_pdf", "generate_interview_questions", "evaluate_jd_full"].includes(String(row.tool_name));
      if (requiresBinding) {
        const attempt = normalizeAttempt(row);
        try {
          assertToolAttemptIdentity(attempt, { principal, runId, toolName: attempt.toolName, argsHash: attempt.argsHash });
          if (!(await bindToolResult(attempt.result || { success: false, data: null }, attempt)).success) throw new Error("Invalid receipt");
        } catch {
          invalidAttempts.push({ toolName: attempt.toolName, summary: "工具回执或目标产物未通过核对，禁止作为已完成事实使用" });
          continue;
        }
      }
      completed.push(row);
    }
    for (const row of completed) {
      const allowedSources = record(record(row.result_json).contextReadScope).allowedSources;
      for (const source of PRIVATE_CONTEXT_SOURCES) {
        if (Array.isArray(allowedSources) && allowedSources.includes(source)) {
          assertAgentSourceRead(source, "postgres-run-context-source", principal.userId, true);
        }
      }
    }
    return {
      ...(restricted ? { scopedFacts: true } : {}),
      completedToolFacts: completed.map((row) => ({
        toolName: String(row.tool_name || ""),
        summary: attemptSummary(row),
        sourceRef: { type: "tool_attempt", id: String(row.id || ""), version: String(row.effect_state || "succeeded"),
          hash: String(row.args_hash || "") || undefined },
      })),
      recoveryObservations: [...invalidAttempts, ...(restricted ? [] : recoveryAttempts).map((row) => ({
        toolName: String(row.tool_name || "unknown"),
        summary: recoverySummary(row),
      }))],
      evidence: (restricted ? [] : evidence).flatMap((row) => {
        const payload = record(row.payload_json);
        const summary = cleanSummary(payload.summary);
        if (summary && String(row.event_type) === "run.model_output_complete") {
          return [{ type: "model.output_complete", content: summary }];
        }
        const charCount = Number(payload.charCount || 0);
        return [{
          type: String(row.event_type) === "run.model_output_interrupted"
            ? "model.output_interrupted"
            : "model.output_complete_meta",
          content: `charCount=${Number.isFinite(charCount) ? Math.max(0, charCount) : 0}`,
        }];
      }),
      gates: gates.map((row) => ({
        gateId: String(row.id || ""),
        toolName: String(row.tool_name || ""),
        status: String(row.status || ""),
        scopeHash: String(row.scope_hash || ""),
        request: record(row.request_json),
        resolvedAt: row.resolved_at instanceof Date ? row.resolved_at.toISOString() : String(row.resolved_at || "") || null,
      })),
      factRefs: completed.map((row) => ({
        type: "tool_attempt",
        id: String(row.id || ""),
        version: String(row.effect_state || "succeeded"),
        hash: String(row.args_hash || "") || undefined,
      })),
    };
  }
}

function attemptSummary(row: Record<string, unknown>): string {
  const result = record(row.result_json);
  if (String(row.tool_name || "") === "read_offer_report") {
    return cleanSummary(formatOfferReportModelContext(String(result.llmSummary || "已读取 Offer 报告"), result.rawData ?? result.data), 16_000);
  }
  return cleanSummary(result.llmSummary)
    || `工具 ${String(row.tool_name || "unknown")} 已完成并记录为 ${String(row.effect_state || "succeeded")}`;
}

function recoverySummary(row: Record<string, unknown>): string {
  const error = record(row.error_json);
  const observation = record(error.observation);
  const userSafeSummary = cleanSummary(observation.userSafeSummary);
  const status = String(row.status || "unknown");
  const effectState = String(row.effect_state || "unknown");
  return userSafeSummary
    ? `工具尝试状态为 ${status}/${effectState}：${userSafeSummary}`
    : `工具尝试状态为 ${status}/${effectState}，恢复前必须先确认其副作用状态`;
}

function cleanSummary(value: unknown, maxChars = 2_000): string {
  return typeof value === "string"
    ? value.trim().slice(0, maxChars)
    : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
