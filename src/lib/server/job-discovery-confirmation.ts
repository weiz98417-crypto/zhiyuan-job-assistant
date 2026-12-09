import { hashScanCriteriaSnapshot } from "../../../lib/scan/criteria-snapshot.mjs";
import { withPostgresClient } from "@/lib/postgres";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { contextSourceAllowed } from "@/lib/agent/context-read-scope";
import { extractJobDiscoveryConditions, jobDiscoveryInputFromCriteria, normalizeJobDiscoveryCriteria,
  type JobDiscoveryCriteria, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";

export class JobDiscoveryPolicyError extends Error {}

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
    return { content: String(current.content_json?.content || ""), previous: previous?.result_json?.uiPayload,
      latest: latestInput?.request_id === (context.captureRequestId || context.requestId) };
  });
  if (!source) throw new Error("岗位发现缺少可信的当前用户输入，请重新确认条件。");
  if (!source.latest) throw new Error("岗位发现条件已有新的用户输入，请核对最新要求后重新确认。");
  const prior = source.previous?.criteria as JobDiscoveryCriteria | undefined;
  const priorHash = source.previous?.criteriaHash;
  // “开始岗位发现” without the literal 确认 prefix is still a confirmation when it
  // names the existing card: the hash (or the stored card itself) is the credential.
  const confirmation = source.content.trim().match(/^(?:确认)?\s*开始岗位发现(?:\s*\[条件凭据:([a-f0-9]{64})\])?\s*$/);
  if (confirmation && !prior && confirmation[1]
    && !contextSourceAllowed(context.contextReadScope, "history")) {
    // 有确认凭据但读不到历史卡片：无法核对凭据来源，不能按确认执行，也不能
    // 把模型参数当成新条件。明确拒绝，等用户重新出卡。
    throw new JobDiscoveryPolicyError("岗位发现确认凭据无法在当前读取范围内核对，请重新生成确认卡");
  }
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
  const base: JobDiscoveryRunInput = prior ? jobDiscoveryInputFromCriteria(prior) : {
    titleKeywords: Array.isArray(input.titleKeywords) ? input.titleKeywords.filter((title) => source.content.includes(title)) : undefined,
    location: input.location && source.content.includes(input.location) ? input.location : undefined,
  };
  // LF-27：条件修改要先分清“加上/补充”还是“改成/只要”。增加时不丢旧关键词，
  // 替换时才整体覆盖；否则“关键词加上数据运营”会把原方向悄悄删掉。
  const additive = /(?:加上|再加|增加|补充|同时|并且|还要|也要)/.test(source.content);
  const replacing = /(?:改成|改为|只要|只留|只考虑|换成|替换)/.test(source.content);
  const merged: JobDiscoveryRunInput = prior && additive && !replacing
    ? { ...base, ...explicit,
        titleKeywords: [...new Set([...prior.titlePositive, ...(explicit.titleKeywords || [])])],
        excludeKeywords: [...new Set([...prior.titleNegative, ...(explicit.excludeKeywords || [])])] }
    : { ...base, ...explicit };
  const criteria = normalizeJobDiscoveryCriteria({ ...merged, query: source.content });
  if (prior && explicit.excludeKeywords) {
    criteria.titleNegative = [...new Set([...prior.titleNegative, ...criteria.titleNegative])];
  }
  return { ...input, ...jobDiscoveryInputFromCriteria(criteria), criteriaHash: jobDiscoveryCriteriaHash(criteria), confirmed: false, userConfirmed: false };
}
