import { stableContentHash, type VerifiedActionResult } from "@/lib/agent/verified-action";
import type { AgentArtifactRef } from "@/lib/agent/task-journey";
import { bindTaskProgram, getTaskProgram, type TaskProgramBinding } from "@/lib/agent/task-program";
import type { IntentConstraints } from "@/lib/agent/intent-constraints";
import type { ContextReadScope } from "@/lib/agent/context-read-scope";
import { isConversationalOperation, operationNeedsSource, type TaskOperationPlan } from "@/lib/agent/task-operation";
import { readApplicationOfferFollowup } from "@/lib/agent/offer-handoff";

export type AgentTaskType =
  | "general_chat"
  | "career_positioning_guidance"
  | "resume_query"
  | "resume_diagnosis"
  | "resume_edit"
  | "jd_evaluation"
  | "offer_evaluation"
  | "interview_coaching"
  | "profile_update"
  | "reference_resume_save"
  | "file_export"
  | "job_search"
  /** Spec 19: system-initiated only — never reachable from a user turn (kept out of TASK_ENUM). */
  | "job_digest";

/** How a resume_edit run is allowed to affect the canonical resume. */
export type ResumeEditMode = "draft_only" | "propose" | "apply";

export interface AgentTaskContract {
  operation?: TaskOperationPlan["operation"];
  phase?: TaskOperationPlan["phase"];
  writeScope?: TaskOperationPlan["writeScope"];
  taskType: AgentTaskType;
  program?: TaskProgramBinding;
  target: string;
  requiresUserApproval: boolean;
  /** Present for resume_edit runs so the worker cannot infer write intent from prose. */
  resumeEditMode?: ResumeEditMode;
  baseVersion?: string;
  baseHash?: string;
  successCriteria: string[];
  validators: string[];
  routing?: {
    goalHandoff?: import("@/lib/agent/runtime/goal-handoff-admission").GoalHandoff;
    contextReadScope?: ContextReadScope;
    contractPolicy?: string | null;
    memoryTask?: string | null;
    allowedTools?: string[];
    requiresClarification?: boolean;
    clarificationQuestion?: string;
    blockedReason?: string;
    auditSummary?: string;
    activeTaskId?: string;
    activeTaskType?: string;
    activeTaskPhase?: string;
    routeLocked?: boolean;
    jdMatchResume?: boolean;
    resumeEditMode?: ResumeEditMode;
    intentConstraints?: IntentConstraints;
    completionMode?: "read_only_facts";
    /** Deterministic write command from admission (explicit user action). */
    command?: string;
    commandTool?: string;
    commandArgs?: Record<string, unknown>;
  };
  journey?: {
    graphVersion: string;
    artifacts: AgentArtifactRef[];
  };
  createdAt: string;
}

export interface AgentTaskBaseSnapshot {
  baseVersion?: string;
  baseHash?: string;
}

export interface ToolCriteriaSignals {
  toolName: string;
  toolSuccess: boolean;
  data?: unknown;
  uiPayload?: Record<string, unknown>;
  verifiedAction?: VerifiedActionResult | null;
  readBackVerified?: boolean;
}

export interface TaskContractGateResult {
  canClaimSuccess: boolean;
  completedCriteria: string[];
  unmetCriteria: string[];
  safeMessage?: string;
}

export interface TaskContractRunOutcome {
  status: "succeeded" | "waiting_user" | "failed";
  gate: TaskContractGateResult;
  replaceAssistantMessage: boolean;
  safeMessage?: string;
}

export type RunContractEnforcement = "advisory" | "verified_effect";

const RUN_CONTRACT_ENFORCEMENT: Record<AgentTaskType, RunContractEnforcement> = {
  general_chat: "advisory",
  career_positioning_guidance: "advisory",
  resume_query: "advisory",
  resume_diagnosis: "advisory",
  resume_edit: "verified_effect",
  jd_evaluation: "verified_effect",
  offer_evaluation: "verified_effect",
  interview_coaching: "advisory",
  profile_update: "verified_effect",
  reference_resume_save: "verified_effect",
  file_export: "verified_effect",
  job_search: "verified_effect",
  job_digest: "advisory",
};

export function getRunContractEnforcement(taskType: AgentTaskType): RunContractEnforcement {
  return RUN_CONTRACT_ENFORCEMENT[taskType];
}

const DEFAULT_SUCCESS_CRITERIA: Record<AgentTaskType, string[]> = {
  general_chat: [
    "answer generated",
  ],
  career_positioning_guidance: [
    "next question or guidance response generated",
  ],
  resume_query: [
    "resume context read",
    "answer generated",
  ],
  resume_diagnosis: [
    "answer generated",
  ],
  resume_edit: [
    "draft generated",
    "user approved draft",
    "target section read-back hash matches applied content",
    "content validator passes",
    "version snapshot created",
  ],
  jd_evaluation: [
    "source content extracted or fetched",
    "A-G evaluation generated",
    "report persisted",
    "saved report read-back verification passes",
  ],
  offer_evaluation: [
    "offer content extracted or fetched",
    "offer modules generated",
    "offer/report persisted",
    "saved offer/report read-back verification passes",
  ],
  interview_coaching: [
    "JD/resume context bound",
    "one question generated",
    "session state updated without losing context",
  ],
  profile_update: [
    "candidate signals extracted",
    "signal validator passes",
    "profile or memory write read-back verification passes",
  ],
  reference_resume_save: [
    "source resume content present",
    "role category confirmed",
    "reference resume persisted",
    "reference resume read-back verification passes",
  ],
  file_export: [
    "export generated",
    "file exists",
    "file size is non-zero",
    "file hash verified",
  ],
  job_search: [
    "job discovery criteria confirmed",
    "scan creation gated by user confirmation",
    "scan read-back or opportunity pool response returned",
  ],
  job_digest: [
    "opportunity pool read since watermark",
    "digest summary generated (top opportunities with dedup note)",
  ],
};

const DEFAULT_VALIDATORS: Record<AgentTaskType, string[]> = {
  general_chat: ["assistant_response"],
  career_positioning_guidance: ["guidance_response"],
  resume_query: ["read_only_resume_response"],
  resume_diagnosis: ["read_only_resume_diagnosis"],
  resume_edit: ["base_hash", "document_field", "read_back_match", "no_placeholder_content"],
  jd_evaluation: ["source_content_present", "report_blocks_present", "read_back_match"],
  offer_evaluation: ["source_content_present", "offer_modules_present", "read_back_match"],
  interview_coaching: ["context_binding", "single_question"],
  profile_update: ["signal_quality", "source_evidence", "read_back_match"],
  reference_resume_save: ["source_resume_present", "role_category", "read_back_match"],
  file_export: ["file_exists", "file_size", "file_hash"],
  job_search: ["confirmation_required", "scan_read_back", "opportunity_pool_response"],
  job_digest: ["digest_generated", "digest_persisted"],
};

function classifyOfferSubtask(target: string): "compare" | "guidance" | "evaluate" {
  const text = target.trim();
  if (!text) return "evaluate";
  if (/(?:加入对比|加入比较|对比|比较|选哪个|二选一).{0,24}(?:offer|两家|这两份|这几个)?/i.test(text)
    && !/(?:录入|独立|重新|按新条件)完整?评估/.test(text)) {
    return "compare";
  }
  if (/(?:HR|hr|人事).{0,16}(?:核实|问询|问题|清单)|(?:谈薪|谈判|怎么谈|策略|筹码)|(?:条件性.*建议|选择建议|下一步行动)/.test(text)
    && !/(?:独立|重新|按新条件)完整?评估|(?:录入|评估).{0,12}offer/i.test(text)) {
    return "guidance";
  }
  return "evaluate";
}

export function createAgentTaskContract(input: {
  operationPlan?: TaskOperationPlan;
  taskType: AgentTaskType;
  target: string;
  requiresUserApproval?: boolean;
  resumeEditMode?: ResumeEditMode;
  baseVersion?: string;
  baseHash?: string;
  successCriteria?: string[];
  validators?: string[];
  routing?: AgentTaskContract["routing"];
    journey?: AgentTaskContract["journey"];
}): AgentTaskContract {
  const taskProgram = getTaskProgram(input.taskType);
  const resumeEditMode = input.taskType === "resume_edit"
    ? (input.resumeEditMode || input.routing?.resumeEditMode || "propose")
    : undefined;
  const draftOnly = resumeEditMode === "draft_only";
  const proposalOnly = resumeEditMode === "propose";
  const conversational = input.operationPlan && isConversationalOperation(input.operationPlan);
  const preservesTaskCriteria = input.operationPlan?.operation === "query"
    && ["general_chat", "career_positioning_guidance", "resume_query", "resume_diagnosis"].includes(input.taskType);
  const operationCriteria = conversational && !draftOnly && !preservesTaskCriteria
    ? [...(operationNeedsSource(input.taskType, input.operationPlan!.operation, input.target) ? ["operation source bound"] : []), "operation response generated"]
    : undefined;
  const binding = bindTaskProgram(input.taskType, input.operationPlan);
  const pendingMemory = input.operationPlan?.writeScope.includes("memory_candidate");
  // interview_coaching 的 writeScope 含 application 是为了反馈写回，但出题/追问轮
  // 本身不写 application；把整个 Run 的成功标准压成 application 回读会让每一轮
  // 面试都判未完成（N-34）。面试轮的完成标准交给面试程序本身。
  const applicationWrite = input.operationPlan?.writeScope.includes("application")
    && input.taskType !== "interview_coaching";
  const offerSubtask = input.taskType === "offer_evaluation" && !conversational && !pendingMemory && !applicationWrite
    ? classifyOfferSubtask(input.target)
    : "evaluate";
  const offerSubtaskCriteria = offerSubtask === "compare"
    ? ["offers compared"]
    : offerSubtask === "guidance"
      ? ["offer guidance generated"]
      : undefined;
  const offerSubtaskValidators = offerSubtask === "compare"
    ? ["offer_comparison_complete"]
    : offerSubtask === "guidance"
      ? ["source_grounded_response"]
      : undefined;
  return {
    ...input.operationPlan,
    taskType: input.taskType,
    program: binding,
    target: input.target,
    requiresUserApproval: input.requiresUserApproval ?? (conversational ? false : input.taskType === "resume_edit" || input.taskType === "job_search"),
    resumeEditMode,
    baseVersion: input.baseVersion,
    baseHash: input.baseHash,
    successCriteria: input.successCriteria || (pendingMemory ? ["pending memory candidate created"] : applicationWrite ? ["application write read-back verification passes"] : operationCriteria) || offerSubtaskCriteria || (proposalOnly ? ["pending proposal read-back verification passes"] : draftOnly ? ["draft generated", "draft read-back verification passes"] : [...taskProgram.successCriteria]) || DEFAULT_SUCCESS_CRITERIA[input.taskType],
    validators: input.validators || (pendingMemory ? ["pending_candidate_receipt"] : applicationWrite ? ["application_read_back", "transition_event"] : operationCriteria ? ["operation_response", ...(operationNeedsSource(input.taskType, input.operationPlan!.operation, input.target) ? ["source_content_present"] : [])] : offerSubtaskValidators) || (draftOnly ? ["draft_read_back"] : [...taskProgram.validators]) || DEFAULT_VALIDATORS[input.taskType],
    routing: input.routing,
    journey: input.journey,
    createdAt: new Date().toISOString(),
  };
}

export function createResumeBaseSnapshot(cvData: unknown): AgentTaskBaseSnapshot {
  if (!cvData || typeof cvData !== "object") return {};
  const record = cvData as Record<string, unknown>;
  const activeVersion = typeof record.activeVersion === "string" ? record.activeVersion : undefined;
  const versions = record.versions && typeof record.versions === "object"
    ? record.versions as Record<string, unknown>
    : {};
  const activeData = activeVersion ? versions[activeVersion] : undefined;
  const hashSource = activeData || cvData;
  return {
    baseVersion: activeVersion,
    baseHash: stableContentHash(hashSource),
  };
}

export function unmetSuccessCriteria(
  contract: AgentTaskContract,
  completedCriteria: string[],
): string[] {
  const completed = new Set(completedCriteria);
  return contract.successCriteria.filter((criterion) => !completed.has(criterion));
}

export function canClaimTaskSuccess(
  contract: AgentTaskContract,
  completedCriteria: string[],
): boolean {
  return unmetSuccessCriteria(contract, completedCriteria).length === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasNonEmptyString(value: unknown, minLength = 1): boolean {
  return typeof value === "string" && value.trim().length >= minLength;
}

function hasReportBlocks(data: unknown): boolean {
  if (!isRecord(data) || !isRecord(data.blocks)) return false;
  const blocks = data.blocks as Record<string, unknown>;
  return ["a", "b", "c", "d", "e", "f", "g"].every((key) => {
    const block = blocks[key] ?? blocks[key.toUpperCase()];
    if (typeof block === "string") return block.trim().length > 0;
    if (!isRecord(block)) return false;
    return hasNonEmptyString(block.content) || typeof block.score === "number";
  });
}

function hasOfferModules(data: unknown, uiPayload?: Record<string, unknown>): boolean {
  const payloadModules = Array.isArray(uiPayload?.modules) && uiPayload.modules.length > 0;
  if (payloadModules) return true;
  if (!isRecord(data)) return false;
  return Array.isArray(data.modules) && data.modules.length > 0;
}

function hasVerifiedReadBack(verifiedAction?: VerifiedActionResult | null): boolean {
  return Boolean(verifiedAction?.success && verifiedAction.readBack?.ok);
}

function validatorsPassed(verifiedAction?: VerifiedActionResult | null): boolean {
  if (!verifiedAction?.success) return false;
  const validators = verifiedAction.evidence?.validators || [];
  return validators.length === 0 || validators.every((check) => check.ok);
}

export function inferCompletedCriteriaFromToolResult(
  contract: AgentTaskContract,
  signals: ToolCriteriaSignals,
): string[] {
  if (!signals.toolSuccess) return [];
  const completed = new Set<string>();
  const data = isRecord(signals.data) ? signals.data : {};
  const uiPayload = signals.uiPayload || {};
  const verifiedReadBack = hasVerifiedReadBack(signals.verifiedAction);
  const applicationFollowup = readApplicationOfferFollowup(contract.target);
  if (applicationFollowup && signals.toolName === "get_application_context"
    && isRecord(data.application) && data.application.id === applicationFollowup.applicationId) {
    completed.add("application context bound");
  }
  if (signals.toolName === "log_rejection_notice" && contract.writeScope?.includes("memory_candidate")
    && data.ledgerStatus === "pending_confirmation" && typeof data.candidateId === "number" && data.candidateId > 0) {
    completed.add("pending memory candidate created");
  }
  if (signals.toolName === "save_jd" && data.readBackVerified === true && Number(data.jdId) > 0) {
    completed.add("JD saved and read back");
  }
  if (["track_application", "update_application_status", "save_application_interview", "manage_application_reminder", "merge_applications"].includes(signals.toolName) && contract.writeScope?.includes("application")
    && isRecord(data.data) && typeof data.data.id === "number"
    && ((isRecord(data.event) && typeof data.event.id === "number")
      || (isRecord(data.entity) && typeof data.entity.id === "number")
      || (signals.toolName === "update_application_status" && data.success === true))
    && (signals.readBackVerified === true || uiPayload.readBackVerified === true)) completed.add("application write read-back verification passes");

  if (contract.taskType === "resume_edit") {
    // Importing a resume is a verified write, not a missing proposal branch: the
    // entity and its read-back are the authority, so do not fail on draft phrasing.
    if (signals.toolName === "import_resume") {
      const persisted = isRecord(data.persisted) ? data.persisted : {};
      const integrity = isRecord(data.integrity) ? data.integrity : {};
      const importedVersion = hasNonEmptyString(persisted.versionId);
      const importReadBack = persisted.readBackVerified === true || signals.readBackVerified === true;
      const importedSections = isRecord(data.sections) && Object.values(data.sections).some((value) => hasNonEmptyString(value));
      if (importedVersion && importReadBack) {
        if (importedSections) completed.add("draft generated");
        completed.add("user approved draft");
        completed.add("target section read-back hash matches applied content");
        completed.add("version snapshot created");
        if (integrity.status === "valid" || persisted.status === "active" || importReadBack) {
          completed.add("content validator passes");
        }
        if (contract.resumeEditMode === "propose") {
          completed.add("pending proposal read-back verification passes");
        }
      }
    }
    if (["discard_resume_edit_proposal", "rollback_resume_edit_proposal"].includes(signals.toolName)
      && isRecord(data.proposal) && hasNonEmptyString(data.proposal.id) && data.readBackVerified === true
      && data.proposal.status === (signals.toolName === "discard_resume_edit_proposal" ? "discarded" : "rolled_back")) {
      completed.add("proposal action read-back verification passes");
    }
    if (contract.resumeEditMode === "propose" && signals.toolName === "create_resume_edit_proposal"
      && data.status === "pending" && hasNonEmptyString(data.id) && hasNonEmptyString(data.proposedContent)
      && hasNonEmptyString(data.baseVersion) && hasNonEmptyString(data.baseHash)
      && data.readBackVerified === true && verifiedReadBack) completed.add("pending proposal read-back verification passes");
    const draftOnly = contract.resumeEditMode === "draft_only" || contract.routing?.resumeEditMode === "draft_only";
    if (
      signals.toolName === "optimize_resume_section"
      || signals.toolName === "create_resume_draft"
      || signals.toolName === "commit_resume_draft"
      || signals.toolName === "create_resume_edit_proposal"
      || signals.toolName === "apply_resume_edit_proposal"
      || signals.toolName === "save_resume_section"
    ) {
      completed.add("draft generated");
    }
    if (draftOnly && (signals.toolName === "optimize_resume_section" || signals.toolName === "create_resume_draft")) {
      const draftPersisted = hasNonEmptyString(data.artifactId)
        && (Array.isArray(data.draftIds) || Array.isArray(data.drafts) || Array.isArray(uiPayload.variants) || Array.isArray(data.variants));
      const readBack = signals.readBackVerified === true
        || data.readBackVerified === true
        || uiPayload.readBackVerified === true;
      if (draftPersisted && readBack) completed.add("draft read-back verification passes");
    }
    if (contract.resumeEditMode === "propose" && signals.toolName === "create_resume_draft"
      && hasNonEmptyString(data.artifactId) && Array.isArray(data.drafts) && data.drafts.length > 0
      && (data.readBackVerified === true || signals.readBackVerified === true)) {
      completed.add("pending proposal read-back verification passes");
    }
    if (draftOnly) return contract.successCriteria.filter((criterion) => completed.has(criterion));
    if (signals.toolName === "apply_resume_edit_proposal" || signals.toolName === "commit_resume_draft") {
      completed.add("user approved draft");
    }
    if (verifiedReadBack && (signals.toolName === "apply_resume_edit_proposal" || signals.toolName === "commit_resume_draft")) {
      completed.add("target section read-back hash matches applied content");
    }
    if (validatorsPassed(signals.verifiedAction)) {
      completed.add("content validator passes");
    }
    if (
      signals.verifiedAction?.evidence?.versionId !== undefined ||
      signals.toolName === "create_resume_edit_proposal" ||
      signals.toolName === "apply_resume_edit_proposal" ||
      signals.toolName === "commit_resume_draft" ||
      (verifiedReadBack && signals.verifiedAction?.evidence?.readBackHash)
    ) {
      completed.add("version snapshot created");
    }
  }

  if (contract.taskType === "career_positioning_guidance") {
    if (
      ["mine_profile", "guide_profile", "save_profile"].includes(signals.toolName || "") ||
      signals.toolName === "self_positioning" ||
      signals.toolName === "get_profile" ||
      signals.toolName === "get_profile_insights"
    ) {
      completed.add("guidance framework loaded");
    }
  }

  if (contract.taskType === "resume_query") {
    if (
      signals.toolName === "read_file" ||
      signals.toolName === "check_ats_compatibility" ||
      signals.toolName === "detect_skill_gaps" ||
      signals.toolName === "get_reference_detail"
    ) {
      completed.add("resume context read");
    }
  }

  if (contract.taskType === "jd_evaluation" && signals.toolName === "evaluate_jd_full") {
    const reportNum = typeof data.reportNum === "number" && data.reportNum > 0;
    const reportReadBackVerified = signals.readBackVerified === true
      || data.reportReadBackVerified === true;
    const persistedEvaluation = reportNum && reportReadBackVerified;
    if (hasNonEmptyString(data.jdText, 30) || hasReportBlocks(data) || persistedEvaluation) {
      completed.add("source content extracted or fetched");
    }
    if (hasReportBlocks(data) || persistedEvaluation) {
      completed.add("A-G evaluation generated");
    }
    if (reportNum) {
      completed.add("report persisted");
    }
    if (reportReadBackVerified) {
      completed.add("saved report read-back verification passes");
    }
  }

  // Spec 19: the digest material tool marks both completable criteria — a successful
  // read satisfies the pool-read criterion, and a material payload with totalNew
  // satisfies summary generation. Digest persistence itself is structural: the worker
  // is the single transcript writer (ADR-0030/0036), so the respond stage lands the
  // digest in the digest conversation without a separate criterion.
  if (contract.taskType === "job_digest" && signals.toolName === "get_job_digest") {
    completed.add("opportunity pool read since watermark");
    if (typeof data.totalNew === "number") {
      completed.add("digest summary generated (top opportunities with dedup note)");
    }
  }

  if (contract.taskType === "offer_evaluation") {
    if (signals.toolName === "evaluate_offer") {
      completed.add("offer content extracted or fetched");
      if (hasOfferModules(signals.data, uiPayload)) {
        completed.add("offer modules generated");
      }
      if (typeof data.id === "number" || typeof uiPayload.reportId === "number") {
        completed.add("offer/report persisted");
      }
      if (signals.readBackVerified === true || uiPayload.readBackVerified === true) {
        completed.add("saved offer/report read-back verification passes");
      }
    }
    if (signals.toolName === "compare_offers_deep" && Array.isArray(data.reports) && data.reports.length >= 2) {
      completed.add("offers compared");
      completed.add("offer guidance generated");
    }
    if (["generate_offer_hr_question_list", "generate_offer_negotiation_strategy", "read_offer_report"].includes(signals.toolName || "")) {
      completed.add("offer guidance generated");
    }
  }

  if (contract.taskType === "reference_resume_save" && signals.toolName === "save_reference_resume") {
    if (typeof data.id === "number" || typeof uiPayload.id === "number") {
      completed.add("reference resume persisted");
    }
    if (hasNonEmptyString(data.roleCategory) || hasNonEmptyString(uiPayload.roleCategory)) {
      completed.add("role category confirmed");
    }
    if (Array.isArray(data.sections) || Array.isArray(uiPayload.sections) || hasNonEmptyString(data.name) || hasNonEmptyString(uiPayload.name)) {
      completed.add("source resume content present");
    }
    if (verifiedReadBack || signals.readBackVerified === true || uiPayload.readBackVerified === true || data.readBackVerified === true) {
      completed.add("reference resume read-back verification passes");
    }
  }

  if (contract.taskType === "interview_coaching") {
    const questions = Array.isArray(data.questions) ? data.questions : Array.isArray(uiPayload.questions) ? uiPayload.questions : [];
    const planSnapshot = isRecord(data.planSnapshotSeed) ? data.planSnapshotSeed : {};
    const hasBoundContext = Object.values(planSnapshot).some((value) => hasNonEmptyString(value));
    if (signals.toolName === "prepare_interview_full" && (hasNonEmptyString(data.target) || data.hasPrepFramework === true)) {
      completed.add("JD/resume context bound");
    }
    if (signals.toolName === "generate_interview_questions") {
      if (hasBoundContext) completed.add("JD/resume context bound");
      if (questions.length > 0) completed.add("one question generated");
    }
    if (signals.toolName === "start_interview_session") {
      if (hasNonEmptyString(data.sessionId) && data.readBackVerified === true) {
        completed.add("JD/resume context bound");
        completed.add("session state updated without losing context");
      }
      if (hasNonEmptyString(data.question)) completed.add("one question generated");
    }
  }

  if (contract.taskType === "profile_update" && ["mine_profile", "guide_profile", "save_profile", "save_profile_facts", "save_profile_constraints"].includes(signals.toolName || "")) {
    const hasExtractedSignals = data.done === true || (isRecord(data.collected) && Object.keys(data.collected).length > 0);
    const verifiedWrite = data.done === true && data.readBackVerified === true && data.profileWritten !== false;
    if (hasExtractedSignals) completed.add("candidate signals extracted");
    if (verifiedWrite) {
      completed.add("signal validator passes");
      completed.add("profile or memory write read-back verification passes");
    }
  }

  if (contract.taskType === "file_export" && (signals.toolName === "export_file" || signals.toolName === "download_report_pdf")) {
    const readBackVerified = signals.readBackVerified === true || data.readBackVerified === true || uiPayload.readBackVerified === true;
    const size = typeof data.size === "number" ? data.size : Number(uiPayload.size || 0);
    const hash = typeof data.sha256 === "string" ? data.sha256 : typeof uiPayload.sha256 === "string" ? uiPayload.sha256 : "";
    const filename = data.filename || uiPayload.filename || data.downloadUrl || uiPayload.downloadUrl;
    if (readBackVerified) completed.add("export generated");
    if (readBackVerified && filename) completed.add("file exists");
    if (readBackVerified && size > 0) completed.add("file size is non-zero");
    if (readBackVerified && hash.trim().length > 0) completed.add("file hash verified");
  }

  if (contract.taskType === "job_search" && signals.toolName === "get_scan_status") {
    completed.add("job discovery criteria confirmed");
    completed.add("scan creation gated by user confirmation");
    completed.add("scan read-back or opportunity pool response returned");
  }

  if (contract.taskType === "job_search" && signals.toolName === "scan_portals") {
    const type = typeof uiPayload.type === "string" ? uiPayload.type : "";
    if (type === "job_discovery_confirmation" || type === "job_discovery_run" || type === "job_discovery_batch" || type === "job_discovery_detail") {
      completed.add("job discovery criteria confirmed");
      completed.add("scan creation gated by user confirmation");
      completed.add("scan read-back or opportunity pool response returned");
    }
  }

  return contract.successCriteria.filter((criterion) => completed.has(criterion));
}

export function buildContractUnmetAssistantMessage(
  contract: AgentTaskContract,
  unmetCriteria: string[],
): string {
  if (unmetCriteria.includes("operation source bound")) {
    const source = contract.taskType === "jd_evaluation" ? "JD 正文、清晰截图或链接"
      : contract.taskType === "offer_evaluation" ? "Offer 原文或清晰截图"
        : contract.taskType === "file_export" ? "要导出的材料或报告编号" : "要查看的简历内容或明确来源";
    return `请补充${source}。我会沿用当前任务继续处理。`;
  }
  if (contract.taskType === "resume_edit") {
    if (contract.resumeEditMode === "draft_only" || contract.routing?.resumeEditMode === "draft_only") {
      return "简历优化草稿还没有完成持久化校验，我先不把它当作可用结果。请补充可读的简历内容或稍后重试。";
    }
    return "这次简历修改还无法确认完成，我没有把它当作已保存的版本。你可以继续告诉我想调整的内容，我会在这里接着处理。";
  }
  if (contract.taskType === "career_positioning_guidance") {
    return "这次自我定位引导没有完成。你可以继续回答刚才的问题，或告诉我想先讨论哪个方向。";
  }
  if (contract.taskType === "profile_update") {
    return "这次事实还没有写入画像：请确认要保存的原话与字段（技能等级、底线、经历等），我会按原句记录并读回。";
  }
  if (contract.taskType === "resume_query") {
    return "我暂时没能读到你想讨论的简历。请粘贴简历文字、重新上传图片，或告诉我要查看哪一版，我会接着回答。";
  }
  if (contract.taskType === "resume_diagnosis") {
    return "我暂时没能读清这份简历。请重发清晰截图或直接粘贴文字，我会在当前对话继续给你建议。";
  }
  if (contract.taskType === "jd_evaluation") {
    return unmetCriteria.includes("source content extracted or fetched")
      ? "我暂时没能读出这份 JD。请发清晰截图、粘贴 JD 文字或提供链接，我会在这里继续分析。"
      : "这次 JD 分析还无法确认完成。你可以继续在这里提问或补充 JD 内容，我会先核对现有结果再继续。";
  }
  if (contract.taskType === "reference_resume_save") {
    return "这份参考简历的保存状态暂时无法确认。请先不要重复提交；你可以继续在这里提问，我会先核对现有记录。";
  }
  if (contract.taskType === "offer_evaluation") {
    if (contract.routing?.completionMode === "read_only_facts") {
      return "请补充这份 Offer 的文字或清晰截图。我会仅整理原文事实，未知条件保持未明确，不保存报告或更新业务数据。";
    }
    return unmetCriteria.includes("offer content extracted or fetched")
      ? "我暂时没能读出这份 Offer。请发清晰截图或粘贴文字，我会在这里继续分析。"
      : "这次 Offer 分析还无法确认完成。你可以继续在这里提问或补充内容，我会先核对现有结果再继续。";
  }
  return "这次处理还没有完成。你可以继续补充信息或告诉我下一步要做什么，我会在这里接着处理。";
}

export function shouldAwaitUserAfterContractUnmet(
  contract: AgentTaskContract,
  completedCriteria: string[],
  unmetCriteria: string[],
): boolean {
  const completed = new Set(completedCriteria);
  const unmet = new Set(unmetCriteria);
  if (unmet.has("operation source bound")) return true;
  if (contract.taskType === "resume_query") return unmet.has("resume context read");
  if (contract.taskType === "resume_diagnosis") return unmet.has("answer generated");
  if (contract.taskType === "jd_evaluation") {
    return unmet.has("source content extracted or fetched") || completed.has("report persisted");
  }
  if (contract.taskType === "offer_evaluation") {
    if (contract.routing?.completionMode === "read_only_facts") return unmet.has("source material bound");
    return unmet.has("offer content extracted or fetched") || completed.has("offer/report persisted");
  }
  if (contract.taskType === "reference_resume_save") {
    return unmet.has("source resume content present") || completed.has("reference resume persisted");
  }
  if (contract.taskType === "profile_update") {
    return completed.has("candidate signals extracted") && unmet.has("profile or memory write read-back verification passes");
  }
  return false;
}

export function evaluateTaskContractCompletion(
  contract: AgentTaskContract,
  completedCriteria: string[],
): TaskContractGateResult {
  const deduped = Array.from(new Set(completedCriteria));
  const unmetCriteria = unmetSuccessCriteria(contract, deduped);
  const canClaimSuccess = unmetCriteria.length === 0;
  return {
    canClaimSuccess,
    completedCriteria: deduped.filter((criterion) => contract.successCriteria.includes(criterion)),
    unmetCriteria,
    safeMessage: canClaimSuccess ? undefined : buildContractUnmetAssistantMessage(contract, unmetCriteria),
  };
}

export function resolveTaskContractRunOutcome(
  contract: AgentTaskContract,
  completedCriteria: string[],
  options: {
    requiresClarification?: boolean;
    hasAssistantResponse?: boolean;
    hasUserVisibleArtifact?: boolean;
  } = {},
): TaskContractRunOutcome {
  const gate = evaluateTaskContractCompletion(contract, completedCriteria);

  if (options.requiresClarification) {
    return {
      status: "waiting_user",
      gate,
      replaceAssistantMessage: false,
    };
  }

  if (gate.canClaimSuccess) {
    return {
      status: "succeeded",
      gate,
      replaceAssistantMessage: false,
    };
  }

  const draftReadyForApproval =
    contract.taskType === "resume_edit" &&
    gate.completedCriteria.includes("draft generated") &&
    gate.unmetCriteria.includes("user approved draft");

  if (draftReadyForApproval) {
    return {
      status: "waiting_user",
      gate,
      replaceAssistantMessage: false,
      safeMessage: options.hasAssistantResponse
        ? undefined
        : "简历优化草稿已经生成，尚未写入当前简历。请查看方案后确认应用、继续调整或取消。",
    };
  }

  if (shouldAwaitUserAfterContractUnmet(contract, gate.completedCriteria, gate.unmetCriteria)) {
    return {
      status: "waiting_user",
      gate,
      replaceAssistantMessage: true,
      safeMessage: gate.safeMessage,
    };
  }

  return {
    status: "failed",
    gate,
    replaceAssistantMessage: true,
    safeMessage: gate.safeMessage,
  };
}
