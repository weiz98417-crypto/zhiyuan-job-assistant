import { hashScanCriteriaSnapshot } from "../../../lib/scan/criteria-snapshot.mjs";
import { withPostgresClient } from "@/lib/postgres";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { contextSourceAllowed } from "@/lib/agent/context-read-scope";
import { extractJobDiscoveryConditions, jobDiscoveryInputFromCriteria, keywordList, normalizeJobDiscoveryCriteria,
  type JobDiscoveryCriteria, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";

export function jobDiscoveryCriteriaHash(criteria: JobDiscoveryCriteria): string {
  return hashScanCriteriaSnapshot(criteria);
}

export async function resolveJobDiscoveryToolInput<T extends JobDiscoveryRunInput & { confirmed?: boolean; userConfirmed?: boolean }>(
  input: T, context?: ToolExecutionContext,
): Promise<T> {
  if (!context?.workerId) return { ...input, confirmed: input.confirmed === true || input.userConfirmed === true };
  const source = await withPostgresClient(async (client) => {
    const current = (await client.query(`
      SELECT input.content_json, run.session_id FROM agent_run_inputs input
      JOIN agent_runs run ON run.id=input.run_id AND run.user_id=input.user_id
      WHERE input.run_id=$1 AND input.user_id=$2 AND input.request_id=$3
        AND input.input_type='turn' AND input.status IN ('pending','consumed')
    `, [context.runId, context.principal.userId, context.captureRequestId || context.requestId || ""])).rows[0];
    if (!current || !current.session_id || current.content_json?.persistInConversation === false) return null;
    const previous = contextSourceAllowed(context.contextReadScope, "history") ? (await client.query(`
      SELECT attempt.result_json FROM agent_tool_attempts attempt
      JOIN agent_runs run ON run.id=attempt.run_id AND run.user_id=attempt.user_id
      WHERE attempt.user_id=$1 AND run.session_id=$2 AND attempt.tool_name='scan_portals'
        AND attempt.status='succeeded' AND attempt.result_json->'uiPayload'->>'type'='job_discovery_confirmation'
        AND attempt.started_at <= (SELECT created_at FROM agent_run_inputs WHERE user_id=$1 AND request_id=$3)
      ORDER BY attempt.started_at DESC, attempt.attempt_sequence DESC LIMIT 1
    `, [context.principal.userId, current.session_id, context.captureRequestId || context.requestId || ""])).rows[0] : undefined;
    const latestInput = (await client.query(`
      SELECT input.request_id FROM agent_run_inputs input
      JOIN agent_runs run ON run.id=input.run_id AND run.user_id=input.user_id
      WHERE input.user_id=$1 AND run.session_id=$2 AND input.input_type='turn'
        AND input.status IN ('pending','consumed') AND input.content_json->>'persistInConversation' IS DISTINCT FROM 'false'
      ORDER BY input.id DESC LIMIT 1
    `, [context.principal.userId, current.session_id])).rows[0];
    // Before the first confirmation card exists, assemble the criteria from the
    // recent user turns so a clarification answer keeps the conditions given
    // earlier in the same session.
    let recentQuery: unknown = null;
    if (!previous) {
      try {
        recentQuery = await client.query(`
          SELECT input.content_json->>'content' AS content FROM agent_run_inputs input
          JOIN agent_runs run ON run.id=input.run_id AND run.user_id=input.user_id
          WHERE input.user_id=$1 AND run.session_id=$2 AND input.input_type='turn'
            AND input.status IN ('pending','consumed') AND input.content_json->>'persistInConversation' IS DISTINCT FROM 'false'
          ORDER BY input.id DESC LIMIT 8
        `, [context.principal.userId, current.session_id]);
      } catch {
        recentQuery = null;
      }
    }
    const recentTurns = (Array.isArray((recentQuery as { rows?: unknown[] } | null)?.rows)
      ? (recentQuery as { rows: Array<{ content?: string }> }).rows
        .map((row) => String(row.content || ""))
        .filter(Boolean)
        .reverse()
      : []);
    return { content: String(current.content_json?.content || ""), previous: previous?.result_json?.uiPayload,
      recentTurns, latest: latestInput?.request_id === (context.captureRequestId || context.requestId) };
  });
  if (!source) throw new Error("岗位发现缺少可信的当前用户输入，请重新确认条件。");
  if (!source.latest) throw new Error("岗位发现条件已有新的用户输入，请核对最新要求后重新确认。");
  const prior = source.previous?.criteria as JobDiscoveryCriteria | undefined;
  const priorHash = source.previous?.criteriaHash;
  const confirmation = source.content.trim().match(/^确认开始岗位发现(?:\s*\[条件凭据:([a-f0-9]{64})\])?\s*$/);
  if (confirmation && prior && priorHash === jobDiscoveryCriteriaHash(prior)
    && (!confirmation[1] || confirmation[1] === priorHash)) {
    return { ...input, ...jobDiscoveryInputFromCriteria(prior), criteriaHash: priorHash, confirmed: true, userConfirmed: false };
  }
  if (confirmation) {
    return { ...input, ...(prior ? jobDiscoveryInputFromCriteria(prior) : {
      titleKeywords: [], titleKeyword: "", query: "", location: "", maxResults: null, salary: null, companies: undefined,
    }), confirmed: false, userConfirmed: false };
  }
  const explicit = extractJobDiscoveryConditions(source.content);
  const base: JobDiscoveryRunInput = prior ? jobDiscoveryInputFromCriteria(prior) : (() => {
    const folded = mergeRecentDiscoveryInputs((source as { recentTurns?: string[] }).recentTurns || []);
    if (!keywordList(folded.titleKeywords).length && Array.isArray(input.titleKeywords)) {
      folded.titleKeywords = input.titleKeywords.filter((title) => source.content.includes(title));
    }
    if (!folded.location && input.location && source.content.includes(input.location)) folded.location = input.location;
    return folded;
  })();
  const criteria = normalizeJobDiscoveryCriteria({ ...base, ...explicit, query: source.content });
  if (prior && explicit.excludeKeywords && !/条件不完整|修正|纠正|不是岗位排除/.test(source.content)) {
    criteria.titleNegative = [...new Set([...prior.titleNegative, ...criteria.titleNegative])];
  }
  return { ...input, ...jobDiscoveryInputFromCriteria(criteria), criteriaHash: jobDiscoveryCriteriaHash(criteria), confirmed: false, userConfirmed: false };
}

/** Fold conditions from recent user turns (oldest → newest); unknown fields carry forward. */
function mergeRecentDiscoveryInputs(turns: string[]): JobDiscoveryRunInput {
  let merged: JobDiscoveryRunInput = {};
  for (const text of turns) {
    const explicit = extractJobDiscoveryConditions(text);
    merged = {
      ...merged,
      ...explicit,
      excludeKeywords: [...new Set([...keywordList(merged.excludeKeywords), ...keywordList(explicit.excludeKeywords)])],
      operationConstraints: [...new Set([...(merged.operationConstraints || []), ...(explicit.operationConstraints || [])])],
    };
  }
  return merged;
}
