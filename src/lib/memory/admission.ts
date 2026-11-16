import { getPostgresPool } from "@/lib/postgres";
import { getReadableMemoryPartitions, recordEpisode, recordFact, type FactCandidate, type RecordedFact } from "@/lib/memory/fact-ledger";
import { hasExplicitMemoryErasureIntent, isMemorySuppressed, liftMemorySuppression } from "@/lib/memory/erasure";
import { assertMemoryExtractionGateOpen, assertMemoryGateOpen } from "@/lib/memory/runtime-gates";
import { memoryFactSuppressionSql, memorySourcePresenceSql } from "@/lib/memory/erasure-sql";
import { withAgentPersonalWrite } from "@/lib/server/agent-capture-scope";
import { normalizeConfirmedRejection } from "@/lib/rejection-fact-identity";

export { hasExplicitMemoryErasureIntent } from "@/lib/memory/erasure";

const CANDIDATE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export type MemoryAdmissionKind =
  | "conversation"
  | "session_observation"
  | "remember_request"
  | "current_preference"
  | "verified_task"
  | "source_document"
  | "behavior"
  | "team_review";

export type MemoryCandidateKind = "conversation" | "remember_request" | "behavior";

export interface MemoryAdmissionEvidence {
  quote: string;
  extractionMethod?: string;
  metadata?: Record<string, unknown>;
  directCurrentIntent?: boolean;
  confirmedJobUse?: boolean;
  verifiedReadBack?: boolean;
  artifactId?: string;
  resultEvidence?: string;
  isQuotation?: boolean;
  isHypothetical?: boolean;
  isHistorical?: boolean;
  isInterviewAnswer?: boolean;
  isDocument?: boolean;
  isDerived?: boolean;
  consistentBehaviorCount?: number;
}

export interface MemoryAdmissionInput {
  userId: string;
  agentId: string;
  kind: MemoryAdmissionKind;
  sourceType: string;
  sourceId: string;
  fact: FactCandidate;
  evidence: MemoryAdmissionEvidence;
}

export interface MemoryAdmissionDecision {
  outcome: "active" | "candidate" | "clarify" | "rejected" | "behavior_signal";
  reason: string;
  candidateKind?: MemoryCandidateKind;
}

export interface MemoryCandidate {
  id: number;
  kind: MemoryCandidateKind;
  fact: FactCandidate;
  sourceType: string;
  sourceId: string;
  evidence: MemoryAdmissionEvidence;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "confirmed" | "rejected";
  sensitivity: "none" | "job_sensitive";
  factId: number | null;
}

export interface MemoryDiscoveryState {
  enabled: boolean;
  noticeAcknowledged: boolean;
}

export interface ActiveMemoryFact {
  id: number;
  status: "active";
  partition: string;
  subject: string;
  predicate: string;
  canonicalText: string;
  confidence: number;
  importance: number;
  validAt: string;
  sourceType: string | null;
  sourceId: string | null;
}

export interface MemoryAdmissionResult extends MemoryAdmissionDecision {
  candidate?: MemoryCandidate;
  recorded?: RecordedFact[];
}

const HISTORICAL_OR_HYPOTHETICAL = /(?:忘记了?(?:我)?曾|忘掉了?(?:我)?曾|曾经|以前|过去|假设|假如|如果|比如|举例|面试回答|岗位描述|职位描述|\bJD\b|\bresume\b)/i;
const SALARY_MEMORY_CONTENT = /(?:薪资|薪酬|工资|月薪|年薪|salary|compensation|(?:期望|不接受低于)\s*(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千]+)\s*[k万千元](?:元)?(?:\s*(?:到|至|[-–~～])\s*(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千]+)\s*[k万千元](?:元)?)?(?=\s*(?:[，。；;！!？?\n"'}]|\/(?:月|年)|每(?:月|年)|左右|以上|以下|的(?:岗位|工作|职位|机会)|$)))/i;
const SENSITIVE_JOB_CONTENT = new RegExp(`${SALARY_MEMORY_CONTENT.source}|工作许可|工作签证|签证限制|健康限制|疾病|病史|残疾|work\\s*(?:authorization|permit)|medical|health\\s*(?:condition|restriction)`, "i");
const CURRENT_USER_PREFERENCE_SOURCES = new Set(["conversation_message", "user_explicit_memory"]);
const NONCURRENT_PREFERENCE_QUOTE = /(?:引用|引述|示例|例子|去年|前年|当年|曾经|以前|过去|之前|假设|假如|如果|比如|举例|并非|不是我的|不(?:是|再)?(?:我)?(?:的)?(?:期望|希望|想要)|我不要|期望的不是|没有(?:说|表示|要求|期望|希望)|别把|不要把|\b(?:used\s+to|previously|formerly|example|hypothetical|quote[ds]?|my\s+(?:friend|colleague)|(?:do|does|did)\s+not\s+(?:expect|want|prefer)|(?:am|is|was)\s+not\s+(?:expecting|wanting))\b)/i;
const PERSONAL_SENSITIVE_QUOTE = /^(?:我(?!(?:的)?(?:朋友|同事|同学|家人|客户|老板))|(?:i|my)\b|(?:salary|compensation)(?=\s*\d)|(?:税前|税后)?(?:月薪|年薪|工资|薪资|薪酬)|期望\s*(?:\d|[一二两三四五六七八九十])|不接受低于)/i;
const FORBIDDEN_SECRET = /(?:密码|password|passcode|api[\s_-]*key|密钥|secret|access[\s_-]*token)\s*["']?\s*(?:是|为|[:：=])\s*["']?[^\s,，。;；"'}]{4,}|\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|Bearer\s+[A-Za-z0-9._~-]{16,})\b|(?:身份证(?:号|号码)?|identity\s*(?:card|number|no\.?))\s*["']?\s*(?:是|为|[:：=])?\s*["']?\d{17}[\dXx]|\b\d{17}[\dXx]\b/i;

export function containsForbiddenMemoryContent(text: string): boolean {
  return FORBIDDEN_SECRET.test(text);
}

export function containsSensitiveJobMemoryContent(text: string): boolean {
  return SENSITIVE_JOB_CONTENT.test(text);
}

export function containsSalaryMemoryContent(text: string): boolean {
  return SALARY_MEMORY_CONTENT.test(text);
}

export function resolveAdmissionPartition(fact: FactCandidate, evidenceQuote = ""): string {
  return SENSITIVE_JOB_CONTENT.test(`${fact.predicate}\n${fact.canonicalText}\n${JSON.stringify(fact.object)}\n${evidenceQuote}`)
    ? "private"
    : fact.partition;
}

export function classifyMemoryAdmission(
  input: MemoryAdmissionInput,
  state: { discoveryEnabled: boolean; suppressed?: boolean },
): MemoryAdmissionDecision {
  const { fact, evidence } = input;
  const content = `${fact.canonicalText}\n${JSON.stringify(fact.object)}\n${evidence.quote}`;
  if (!input.userId || !input.sourceType || !input.sourceId || !fact.canonicalText.trim()
    || !fact.subject.trim() || !fact.predicate.trim()) {
    return { outcome: "rejected", reason: "missing_source_or_fact" };
  }
  if (containsForbiddenMemoryContent(content)) {
    return { outcome: "rejected", reason: "forbidden_secret_or_identity_number" };
  }
  if (hasExplicitMemoryErasureIntent(content)) {
    return { outcome: "clarify", reason: "explicit_memory_erasure_requires_scope_confirmation" };
  }
  if (state.suppressed && input.kind !== "remember_request") {
    return { outcome: "rejected", reason: "erasure_suppression" };
  }
  if (input.kind === "source_document" || input.kind === "team_review") {
    return { outcome: "rejected", reason: "source_not_personal_admission" };
  }
  if (input.kind === "behavior") {
    return (evidence.consistentBehaviorCount ?? 0) >= 3 && state.discoveryEnabled
      ? { outcome: "candidate", candidateKind: "behavior", reason: "repeated_behavior_needs_user_confirmation" }
      : { outcome: "behavior_signal", reason: "single_or_disabled_behavior_not_preference" };
  }
  const sensitive = SENSITIVE_JOB_CONTENT.test(`${fact.predicate}\n${content}`);
  if (input.kind === "remember_request") {
    return { outcome: "candidate", candidateKind: "remember_request", reason: sensitive
      ? "explicit_request_requires_fact_and_job_use_confirmation"
      : "explicit_request_requires_exact_fact_confirmation" };
  }
  if (input.kind === "current_preference") {
    if (!CURRENT_USER_PREFERENCE_SOURCES.has(input.sourceType)) {
      return { outcome: "rejected", reason: "source_not_current_user_preference" };
    }
    const quote = evidence.quote.trim();
    if (!evidence.directCurrentIntent || evidence.isQuotation || evidence.isHypothetical
      || evidence.isHistorical || evidence.isInterviewAnswer || evidence.isDocument
      || evidence.isDerived || HISTORICAL_OR_HYPOTHETICAL.test(content)
      || !quote || /^["'“‘`]/.test(quote) || NONCURRENT_PREFERENCE_QUOTE.test(quote)
      || (sensitive && !PERSONAL_SENSITIVE_QUOTE.test(quote))) {
      return { outcome: "clarify", reason: "current_preference_intent_ambiguous" };
    }
    if (sensitive && !evidence.confirmedJobUse) {
      return { outcome: "clarify", reason: "sensitive_job_use_confirmation_required" };
    }
    return { outcome: "active", reason: "direct_current_user_preference" };
  }
  if (input.kind === "verified_task") {
    if (!evidence.verifiedReadBack || !evidence.artifactId || !evidence.resultEvidence) {
      return { outcome: "rejected", reason: "task_artifact_readback_required" };
    }
    if (sensitive) return { outcome: "clarify", reason: "sensitive_job_use_confirmation_required" };
    return { outcome: "active", reason: "verified_task_artifact" };
  }
  if (!state.discoveryEnabled) {
    return { outcome: "rejected", reason: "automatic_discovery_disabled" };
  }
  if (sensitive) {
    return { outcome: "clarify", reason: "sensitive_job_use_confirmation_required" };
  }
  return { outcome: "candidate", candidateKind: "conversation", reason: "incidental_personal_fact_needs_confirmation" };
}

export async function getMemoryDiscoveryState(userId: string): Promise<MemoryDiscoveryState> {
  const result = await getPostgresPool().query(
    "SELECT enabled, notice_acknowledged_at FROM memory_discovery_settings WHERE user_id = $1",
    [userId],
  );
  const row = result.rows[0] as { enabled?: boolean; notice_acknowledged_at?: Date | null } | undefined;
  return { enabled: row?.enabled !== false, noticeAcknowledged: Boolean(row?.notice_acknowledged_at) };
}

export async function setMemoryDiscoveryState(
  userId: string,
  input: { enabled?: boolean; acknowledgeNotice?: boolean },
): Promise<MemoryDiscoveryState> {
  const client = await getPostgresPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO memory_discovery_settings (user_id, enabled, notice_acknowledged_at)
       VALUES ($1, COALESCE($2::boolean, true), CASE WHEN $3::boolean THEN NOW() ELSE NULL END)
       ON CONFLICT (user_id) DO UPDATE SET
         enabled = COALESCE($2::boolean, memory_discovery_settings.enabled),
         notice_acknowledged_at = CASE WHEN $3::boolean THEN COALESCE(memory_discovery_settings.notice_acknowledged_at, NOW()) ELSE memory_discovery_settings.notice_acknowledged_at END,
         updated_at = NOW()`,
      [userId, input.enabled ?? null, input.acknowledgeNotice === true],
    );
    if (input.enabled === false) {
      await client.query(
        "DELETE FROM memory_admission_candidates WHERE user_id = $1 AND kind IN ('conversation', 'behavior') AND status = 'pending'",
        [userId],
      );
    }
    const result = await client.query(
      "SELECT enabled, notice_acknowledged_at FROM memory_discovery_settings WHERE user_id = $1",
      [userId],
    );
    await client.query("COMMIT");
    return {
      enabled: result.rows[0]?.enabled === true,
      noticeAcknowledged: Boolean(result.rows[0]?.notice_acknowledged_at),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function expirePendingMemoryCandidates(userId?: string, now = new Date()): Promise<number> {
  const result = await getPostgresPool().query(
    `DELETE FROM memory_admission_candidates
     WHERE status = 'pending' AND expires_at <= $1
       AND ($2::text IS NULL OR user_id = $2)`,
    [now, userId ?? null],
  );
  return result.rowCount ?? 0;
}

export async function listMemoryCandidates(userId: string): Promise<MemoryCandidate[]> {
  await assertMemoryGateOpen("read");
  const result = await getPostgresPool().query(
    `SELECT * FROM memory_admission_candidates
     WHERE user_id = $1 AND status = 'pending' AND expires_at > NOW()
     ORDER BY created_at DESC`,
    [userId],
  );
  return result.rows.map(mapCandidate);
}

export async function listActiveMemoryFacts(userId: string, agentId = "user"): Promise<ActiveMemoryFact[]> {
  await assertMemoryGateOpen("read");
  const readablePartitions = await getReadableMemoryPartitions({ userId }, agentId);
  if (!readablePartitions.length) return [];
  const result = await getPostgresPool().query(
    `SELECT f.id, f.partition, f.subject, f.predicate, f.canonical_text,
            f.confidence, f.importance, f.valid_at,
            e.source_type, e.source_id
     FROM memory_facts f
     JOIN memory_episodes e ON e.id = f.source_episode_id AND e.user_id = f.user_id
     WHERE f.user_id = $1 AND f.invalid_at IS NULL
       AND f.partition = ANY($2::text[])
       AND ${memorySourcePresenceSql("e")}
       AND NOT ${memoryFactSuppressionSql("f", "e")}
     ORDER BY f.valid_at DESC, f.importance DESC`,
    [userId, readablePartitions],
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    status: "active" as const,
    partition: String(row.partition),
    subject: String(row.subject),
    predicate: String(row.predicate),
    canonicalText: String(row.canonical_text),
    confidence: Number(row.confidence),
    importance: Number(row.importance),
    validAt: new Date(row.valid_at).toISOString(),
    sourceType: row.source_type == null ? null : String(row.source_type),
    sourceId: row.source_id == null ? null : String(row.source_id),
  }));
}

export async function admitMemory(input: MemoryAdmissionInput): Promise<MemoryAdmissionResult> {
  const verifiedArtifact = input.kind === "verified_task" && input.evidence.verifiedReadBack === true
    && Boolean(input.evidence.artifactId) && Boolean(input.evidence.resultEvidence);
  return withAgentPersonalWrite<MemoryAdmissionResult>(input.userId, "memory_candidate", (scope) => admitScopedMemory(scope ? {
    ...input, evidence: { ...input.evidence, metadata: { ...input.evidence.metadata, captureScope: scope } },
  } : input), () => ({ outcome: "rejected", reason: "personal_capture_forbidden" }), verifiedArtifact ? undefined : input.evidence.quote);
}

async function admitScopedMemory(input: MemoryAdmissionInput): Promise<MemoryAdmissionResult> {
  await assertMemoryExtractionGateOpen();
  await expirePendingMemoryCandidates(input.userId);
  const state = await getMemoryDiscoveryState(input.userId);
  const sensitive = SENSITIVE_JOB_CONTENT.test(
    `${input.fact.predicate}\n${input.fact.canonicalText}\n${JSON.stringify(input.fact.object)}\n${input.evidence.quote}`,
  );
  const admittedFact = {
    ...input.fact,
    partition: resolveAdmissionPartition(input.fact, input.evidence.quote),
    currentPreference: input.kind === "current_preference",
  };
  const source = {
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    subject: input.fact.subject,
    predicate: input.fact.predicate,
  };
  const suppressed = await isMemorySuppressed(input.userId, admittedFact.canonicalText, source);
  const decision = classifyMemoryAdmission(input, { discoveryEnabled: state.enabled, suppressed });
  if (decision.outcome === "candidate" && decision.candidateKind) {
    const expiresAt = new Date(Date.now() + CANDIDATE_LIFETIME_MS);
    const pool = getPostgresPool();
    // One pending candidate per subject+predicate applies only to explicit 「请记住」 requests:
    // rejection/session observations legitimately keep multiple roles under the same subject.
    if (decision.candidateKind === "remember_request") {
      const existing = await pool.query(
        `SELECT id FROM memory_admission_candidates
         WHERE user_id = $1 AND kind = $2 AND subject = $3 AND predicate = $4 AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
        [input.userId, decision.candidateKind, admittedFact.subject, admittedFact.predicate],
      );
      if (existing.rows[0]) {
        const updated = await pool.query(
          `UPDATE memory_admission_candidates
           SET partition = $3, object_json = $4::jsonb, canonical_text = $5, source_type = $6, source_id = $7,
               evidence_json = $8::jsonb, sensitivity = $9, confidence = $10, importance = $11,
               expires_at = $12, created_at = NOW()
           WHERE id = $1 AND user_id = $2 AND status = 'pending'
           RETURNING *`,
          [
            existing.rows[0].id, input.userId, admittedFact.partition, JSON.stringify(admittedFact.object),
            admittedFact.canonicalText, input.sourceType, input.sourceId, JSON.stringify(input.evidence),
            sensitive ? "job_sensitive" : "none", admittedFact.confidence, admittedFact.importance, expiresAt,
          ],
        );
        return { ...decision, candidate: mapCandidate(updated.rows[0]), reason: "pending_candidate_refreshed" };
      }
    }
    const exact = await pool.query(
      `SELECT * FROM memory_admission_candidates
       WHERE user_id = $1 AND kind = $2 AND canonical_text = $3 AND status = 'pending'
       ORDER BY created_at DESC LIMIT 1`,
      [input.userId, decision.candidateKind, admittedFact.canonicalText],
    );
    if (exact.rows[0]) {
      return { ...decision, candidate: mapCandidate(exact.rows[0]) };
    }
    const result = await pool.query(
      `INSERT INTO memory_admission_candidates
         (user_id, kind, partition, subject, predicate, object_json, canonical_text,
          source_type, source_id, evidence_json, sensitivity, confidence, importance, status, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11,$12,$13,'pending',$14)
       ON CONFLICT (user_id, kind, source_type, source_id, canonical_text)
       DO UPDATE SET source_id = EXCLUDED.source_id
       RETURNING *`,
      [
        input.userId, decision.candidateKind, admittedFact.partition, admittedFact.subject,
        admittedFact.predicate, JSON.stringify(admittedFact.object), admittedFact.canonicalText,
        input.sourceType, input.sourceId, JSON.stringify(input.evidence),
        sensitive ? "job_sensitive" : "none",
        admittedFact.confidence,
        admittedFact.importance,
        expiresAt,
      ],
    );
    const candidate = mapCandidate(result.rows[0]);
    return { ...decision, candidate, reason: candidate.status === "pending" ? decision.reason : "already_resolved" };
  }
  if (decision.outcome === "active") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const episodeId = await recordEpisode(
        { userId: input.userId },
        {
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          content: { fact: input.fact.canonicalText, evidence: input.evidence, admissionReason: decision.reason },
        },
        client,
      );
      const recorded = await recordFact(
        { userId: input.userId }, admittedFact,
        { episodeId, agentId: input.agentId, useLlmDecision: false, client },
      );
      await client.query("COMMIT");
      return { ...decision, recorded };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  return decision;
}

export async function resolveMemoryCandidate(
  userId: string,
  id: number,
  action: "confirm" | "reject",
  options: { confirmedJobUse?: boolean } = {},
): Promise<{ candidate: MemoryCandidate; recorded?: RecordedFact[] }> {
  const client = await getPostgresPool().connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT * FROM memory_admission_candidates WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [id, userId],
    );
    const row = result.rows[0];
    if (!row) throw new Error("memory candidate not found");
    const candidate = mapCandidate(row);
    if (candidate.status !== "pending") {
      await client.query("COMMIT");
      return { candidate };
    }
    if (Date.parse(candidate.expiresAt) <= Date.now()) {
      await client.query("DELETE FROM memory_admission_candidates WHERE id = $1 AND user_id = $2", [id, userId]);
      await client.query("COMMIT");
      throw new Error("memory candidate expired");
    }
    if (action === "reject") {
      const updated = await client.query(
        "UPDATE memory_admission_candidates SET status = 'rejected', resolved_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING *",
        [id, userId],
      );
      await client.query("COMMIT");
      return { candidate: mapCandidate(updated.rows[0]) };
    }
    const sensitive = candidate.sensitivity === "job_sensitive"
      || SENSITIVE_JOB_CONTENT.test(
        `${candidate.fact.predicate}\n${candidate.fact.canonicalText}\n${JSON.stringify(candidate.fact.object)}\n${candidate.evidence.quote}`,
      );
    if (sensitive && !options.confirmedJobUse) throw new Error("job-seeking use confirmation required");
    const admittedFact = normalizeConfirmedRejection({ ...candidate.fact, partition: sensitive ? "private" : candidate.fact.partition });
    const confirmedEvidence = sensitive ? {
      ...candidate.evidence,
      confirmedJobUse: true,
      metadata: {
        ...candidate.evidence.metadata,
        jobUseConfirmation: {
          purpose: "job_seeking", userId, candidateId: candidate.id,
          sourceType: candidate.sourceType, sourceId: candidate.sourceId,
          fact: {
            partition: admittedFact.partition, subject: admittedFact.subject, predicate: admittedFact.predicate,
            object: admittedFact.object, canonicalText: admittedFact.canonicalText,
          },
          confirmedAt: new Date().toISOString(),
        },
      },
    } : candidate.evidence;
    const legacySource = {
      sourceType: candidate.sourceType,
      sourceId: candidate.sourceId,
      subject: candidate.fact.subject,
      predicate: candidate.fact.predicate,
    };
    const source = { ...legacySource, subject: admittedFact.subject };
    const legacySuppressed = source.subject !== legacySource.subject
      && await isMemorySuppressed(userId, candidate.fact.canonicalText, legacySource, client);
    const suppressed = legacySuppressed || await isMemorySuppressed(userId, candidate.fact.canonicalText, source, client);
    if (suppressed && candidate.kind !== "remember_request") throw new Error("memory source is suppressed");
    const episodeId = await recordEpisode(
      { userId },
      {
        sourceType: candidate.sourceType,
        sourceId: candidate.sourceId,
        content: { fact: candidate.fact.canonicalText, evidence: confirmedEvidence, confirmedByUser: true },
      },
      client,
    );
    const recorded = await recordFact(
      { userId }, admittedFact,
      { episodeId, agentId: "profile", useLlmDecision: false, client },
    );
    if (suppressed) {
      await liftMemorySuppression(userId, candidate.fact.canonicalText, source, client);
      if (legacySuppressed) await liftMemorySuppression(userId, candidate.fact.canonicalText, legacySource, client);
    }
    const updated = await client.query(
      `UPDATE memory_admission_candidates
       SET status = 'confirmed', fact_id = $3, partition = $4, sensitivity = $5, evidence_json = $6::jsonb, resolved_at = NOW()
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [id, userId, recorded.find((item) => item.factId > 0)?.factId ?? null, admittedFact.partition,
        sensitive ? "job_sensitive" : candidate.sensitivity, JSON.stringify(confirmedEvidence)],
    );
    await client.query("COMMIT");
    return { candidate: mapCandidate(updated.rows[0]), recorded };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function mapCandidate(row: Record<string, unknown>): MemoryCandidate {
  const object = typeof row.object_json === "string" ? JSON.parse(row.object_json) : row.object_json;
  const evidence = typeof row.evidence_json === "string" ? JSON.parse(row.evidence_json) : row.evidence_json;
  return {
    id: Number(row.id),
    kind: String(row.kind) as MemoryCandidateKind,
    fact: {
      partition: String(row.partition),
      subject: String(row.subject),
      predicate: String(row.predicate),
      object: object as Record<string, unknown>,
      canonicalText: String(row.canonical_text),
      confidence: Number(row.confidence ?? 0.8),
      importance: Number(row.importance ?? 0.5),
    },
    sourceType: String(row.source_type),
    sourceId: String(row.source_id),
    evidence: evidence as MemoryAdmissionEvidence,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    expiresAt: new Date(row.expires_at as string | Date).toISOString(),
    status: String(row.status) as MemoryCandidate["status"],
    sensitivity: String(row.sensitivity || "none") as MemoryCandidate["sensitivity"],
    factId: row.fact_id == null ? null : Number(row.fact_id),
  };
}
