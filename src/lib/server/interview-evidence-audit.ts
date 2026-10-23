import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { classifyInterviewControl } from "@/lib/agent/interview/engine";
import { findMissingEvidence } from "@/lib/server/interview-rubric";
import { interviewAnswerSegments, interviewRecord, verifiedInterviewWeakBand } from "@/lib/server/interview-evidence";

interface AuditFinding {
  table: string;
  id: string;
  reasons: string[];
  sha256: string;
}

function answerIssues(value: unknown): string[] {
  const state = interviewRecord(value);
  const reasons = new Set<string>();
  if (interviewRecord(state.legacyRecovery).requiresReview) reasons.add("legacy_state_requires_review");
  if (Array.isArray(state.questionGraph) && state.questionGraph.length) {
    reasons.add("legacy_state_requires_review");
    const artifacts = Array.isArray(state.scoreArtifacts) ? state.scoreArtifacts.map(interviewRecord) : [];
    if (artifacts.length) reasons.add("legacy_score_requires_review");
    const answerTurnIds = new Set([...state.questionGraph.map(interviewRecord), ...artifacts]
      .flatMap((item) => Array.isArray(item.answerTurnIds) ? item.answerTurnIds.map(String) : []));
    const transcript = Array.isArray(state.transcript) ? state.transcript.map(interviewRecord) : [];
    if (transcript.some((turn) => turn.role === "user" && answerTurnIds.has(String(turn.id))
      && typeof turn.content === "string" && classifyInterviewControl(turn.content))) reasons.add("control_in_answer");
  }
  for (const entry of Array.isArray(state.answers) ? state.answers : []) {
    const answer = interviewRecord(entry);
    const segments = interviewAnswerSegments(answer);
    if (segments.some((text) => classifyInterviewControl(text))) reasons.add("control_in_answer");
    if (answer.score !== undefined || answer.rubric) {
      if (!answer.rubric) reasons.add("legacy_score_without_rubric");
      else if (findMissingEvidence(interviewRecord(answer.rubric), segments.join("\n\n"), segments).length) reasons.add("invalid_answer_citation");
      if (Array.isArray(answer.followups) && answer.followups.length && !answer.primaryAnswer) reasons.add("missing_primary_answer_provenance");
    }
  }
  for (const archive of Array.isArray(state.archivedInterviews) ? state.archivedInterviews : []) {
    if (answerIssues(interviewRecord(archive).state).length) reasons.add("archived_interview_requires_review");
  }
  return [...reasons].sort();
}

export async function auditInterviewEvidence(pool: Pool, principal: { userId: string }): Promise<{
  schema: "interview-evidence-audit/v1";
  ownerId: string;
  readOnly: true;
  scanned: Record<string, number>;
  findings: AuditFinding[];
}> {
  if (!principal.userId.trim()) throw new Error("Interview audit requires an owner");
  const client = await pool.connect();
  const findings: AuditFinding[] = [];
  const scanned: Record<string, number> = {};
  const add = (table: string, id: unknown, row: unknown, reasons: string[]) => {
    if (reasons.length) findings.push({ table, id: String(id), reasons,
      sha256: createHash("sha256").update(JSON.stringify(row)).digest("hex") });
  };
  const rows = async (table: string, sql: string) => {
    const result = await client.query(sql, [principal.userId]);
    scanned[table] = result.rows.length;
    return result.rows;
  };
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '60000'");
    await client.query("SET LOCAL lock_timeout = '5000'");
    const sessions = await rows("sessions", "SELECT id,interview_state_json FROM sessions WHERE user_id=$1 ORDER BY id");
    const sessionStates = new Map(sessions.map((row) => [String(row.id), row.interview_state_json]));
    for (const row of sessions) add("sessions", row.id, row, answerIssues(row.interview_state_json));
    for (const row of await rows("interview_weakness_events", "SELECT * FROM interview_weakness_events WHERE user_id=$1 ORDER BY id")) {
      const sessionId = /^sess:([1-9]\d*)$/.exec(row.session_surrogate)?.[1];
      if (!sessionId || !verifiedInterviewWeakBand(sessionStates.get(sessionId), row.dimension, row.band)) {
        add("interview_weakness_events", row.id, row, ["unverified_completed_session"]);
      }
    }
    const candidates = await rows("memory_admission_candidates", "SELECT * FROM memory_admission_candidates WHERE user_id=$1 AND (source_type='interview' OR predicate LIKE 'interview_%') ORDER BY id");
    const suspectFacts = new Set<string>();
    const invalidCandidateIds = new Set<string>();
    for (const row of candidates) {
      const evidence = interviewRecord(row.evidence_json);
      const sourceIds = interviewRecord(evidence.metadata).sourceSessionIds;
      const dimension = interviewRecord(row.object_json).dimension;
      const verified = row.predicate === "interview_weakness_trend" && typeof dimension === "string"
        && Array.isArray(sourceIds) && new Set(sourceIds.map(String)).size >= 3
        && sourceIds.every((id) => verifiedInterviewWeakBand(sessionStates.get(String(id)), dimension));
      if (!verified) {
        invalidCandidateIds.add(String(row.id));
        add("memory_admission_candidates", row.id, row, [row.predicate === "interview_weakness_trend" ? "unverified_trend_sources" : "derived_memory_requires_review"]);
        if (row.fact_id) suspectFacts.add(String(row.fact_id));
      }
    }
    const facts = await rows("memory_facts", `SELECT fact.*, episode.source_type, episode.source_id, episode.content_json AS source_evidence
      FROM memory_facts fact LEFT JOIN memory_episodes episode ON episode.id=fact.source_episode_id AND episode.user_id=fact.user_id
      WHERE fact.user_id=$1 AND (fact.predicate LIKE 'interview_%' OR episode.source_type='interview'
        OR fact.id IN (SELECT fact_id FROM memory_admission_candidates WHERE user_id=$1 AND source_type='interview')) ORDER BY fact.id`);
    const verifiedFactIds = new Set(candidates.filter((candidate) => candidate.fact_id && !invalidCandidateIds.has(String(candidate.id))).map((candidate) => String(candidate.fact_id)));
    for (const row of facts) {
      const verified = !suspectFacts.has(String(row.id)) && verifiedFactIds.has(String(row.id));
      if (!verified) {
        suspectFacts.add(String(row.id));
        add("memory_facts", row.id, row, ["derived_fact_requires_review"]);
      }
    }
    const indexes = await rows("memory_fact_indexes", `SELECT 'memory_fact_chunks' AS source, fact_id, chunk_index::text AS index_id FROM memory_fact_chunks WHERE user_id=$1
      UNION ALL SELECT 'memory_entity_facts', link.fact_id, link.entity_id::text FROM memory_entity_facts link JOIN memory_entities entity ON entity.id=link.entity_id
        JOIN memory_facts fact ON fact.id=link.fact_id WHERE entity.user_id=$1 AND fact.user_id=$1
      UNION ALL SELECT 'memory_profile_block_facts', link.fact_id, link.profile_block_id::text FROM memory_profile_block_facts link JOIN profile_blocks block ON block.id=link.profile_block_id
        JOIN memory_facts fact ON fact.id=link.fact_id WHERE block.user_id=$1 AND fact.user_id=$1 ORDER BY 1,2,3`);
    for (const row of indexes) if (suspectFacts.has(String(row.fact_id))) add(row.source, `${row.fact_id}:${row.index_id}`, row, ["linked_to_suspect_fact"]);
    const suspectEpisodeIds = new Set(facts.filter((row) => suspectFacts.has(String(row.id)) && row.source_episode_id).map((row) => String(row.source_episode_id)));
    for (const row of await rows("memory_episodes", "SELECT * FROM memory_episodes WHERE user_id=$1 AND (source_type IN ('interview','story') OR id IN (SELECT source_episode_id FROM memory_facts WHERE user_id=$1 AND predicate LIKE 'interview_%')) ORDER BY id")) {
      if (suspectEpisodeIds.has(String(row.id))) add("memory_episodes", row.id, row, ["source_of_suspect_fact"]);
    }
    const suspectEntityIds = new Set(indexes.filter((row) => row.source === "memory_entity_facts" && suspectFacts.has(String(row.fact_id))).map((row) => String(row.index_id)));
    for (const row of await rows("memory_entities", "SELECT entity.* FROM memory_entities entity WHERE user_id=$1 AND EXISTS(SELECT 1 FROM memory_entity_facts link WHERE link.entity_id=entity.id) ORDER BY id")) {
      if (suspectEntityIds.has(String(row.id))) add("memory_entities", row.id, row, ["summary_contains_suspect_source"]);
    }
    const suspectBlockIds = new Set(indexes.filter((row) => row.source === "memory_profile_block_facts" && suspectFacts.has(String(row.fact_id))).map((row) => String(row.index_id)));
    for (const row of await rows("profile_blocks", "SELECT block.* FROM profile_blocks block WHERE user_id=$1 AND EXISTS(SELECT 1 FROM memory_profile_block_facts link WHERE link.profile_block_id=block.id) ORDER BY id")) {
      if (suspectBlockIds.has(String(row.id))) add("profile_blocks", row.id, row, ["profile_contains_suspect_source"]);
    }
    const suspectItemIds = new Set<string>();
    for (const row of await rows("memory_evidence", "SELECT * FROM memory_evidence WHERE user_id=$1 AND (source_type='interview' OR extraction_method LIKE 'interview_%') ORDER BY id")) {
      add("memory_evidence", row.id, row, ["legacy_derived_memory_requires_review"]);
      if (row.memory_item_id) suspectItemIds.add(String(row.memory_item_id));
    }
    for (const row of await rows("memory_items", "SELECT item.* FROM memory_items item WHERE user_id=$1 AND EXISTS(SELECT 1 FROM memory_evidence evidence WHERE evidence.memory_item_id=item.id AND evidence.user_id=$1 AND (evidence.source_type='interview' OR evidence.extraction_method LIKE 'interview_%')) ORDER BY id")) {
      if (suspectItemIds.has(String(row.id))) add("memory_items", row.id, row, ["linked_to_suspect_evidence"]);
    }
    for (const row of await rows("memory_chunks", "SELECT id,source_id,chunk_index,content_hash FROM memory_chunks WHERE user_id=$1 AND source_type IN ('interview','story') ORDER BY id")) {
      add("memory_chunks", row.id, row, ["legacy_interview_index_requires_review"]);
    }
    await client.query("COMMIT");
    return { schema: "interview-evidence-audit/v1", ownerId: principal.userId, readOnly: true, scanned, findings };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
