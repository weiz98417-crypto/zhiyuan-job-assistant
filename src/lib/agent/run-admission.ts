import {
  createAgentTaskContract,
  type AgentTaskContract,
  type AgentTaskType,
} from "@/lib/agent/task-contract";
import {
  isBaseResumeDraftApplyRequest,
  isBaseResumeDraftRequest,
  isBaseResumeDraftRevisionRequest,
  isGuidedSessionActive,
  isInterviewSessionStartRequest,
  isResumeIntakeAnswer,
  isZeroStartResumeRequest,
  taskAgentId,
  taskLabelZh,
  type GuidedSessionState,
} from "@/lib/agent/guided-session-state";
import {
  routeAgentTask,
  type AgentTaskRouteDecision,
  mapAgentTaskToMemoryTask,
  isDraftOnlyResumeIntent,
} from "@/lib/agent/task-routing";
import type { ArtifactKind } from "@/lib/agent/task-journey";
import { evaluateToolGovernance, getTaskContractPolicy, listToolNamesForTask } from "@/lib/agent/tool-governance";
import type { AgentRunSnapshot, DurableRunInput } from "@/lib/agent/runtime/durable-agent-run";
import type { IntentEnvelopeResolution } from "@/lib/agent/intent-envelope";
import { deriveIntentConstraints, mergeIntentConstraints, type IntentConstraints } from "@/lib/agent/intent-constraints";
import { inferJDResumeMatchingDirective } from "@/lib/agent/jd-resume-scope-intent";
import { requestsReadOnlyOfferFacts } from "@/lib/agent/runtime/run-read-only-offer-facts";
import { resolveContextReadScope } from "@/lib/agent/context-read-scope";
import { resolveTaskOperation } from "@/lib/agent/task-operation";
import { buildResumeEditProposalActionPlan } from "@/lib/agent/resume-save-guard";
import { readApplicationOfferFollowup } from "@/lib/agent/offer-handoff";

export type AgentRunAdmissionKind =
  | "continue_current_run"
  | "start_new_run"
  | "start_new_conversation"
  | "clarify"
  | "defer_switch"
  | "reject";

export interface AgentRunEntryHints {
  agentId?: string;
  taskType?: string;
  source?: string;
  /** M1 gap closure: client-side image intake routing result (hint only; server routes authoritatively). */
  imageDocumentType?: "jd" | "offer" | "resume";
  /** M1 gap closure: journey artifact refs collected from the current conversation. */
  journeyArtifacts?: Array<{
    artifactId: string;
    kind: string;
    version: string;
    hash: string;
    stale?: boolean;
  }>;
}

export interface AgentRunAdmissionInput {
  conversationId: number | null;
  input: DurableRunInput;
  entryHints?: AgentRunEntryHints;
  activeRun?: Pick<AgentRunSnapshot, "id" | "taskType" | "status" | "contract"> | null;
  /** M2: resolved IntentEnvelope (structured LLM routing) for this turn. */
  envelope?: IntentEnvelopeResolution;
  inheritedIntentConstraints?: IntentConstraints;
  /** Persisted server guided session for this conversation; authoritative over client hints. */
  activeGuidedSession?: GuidedSessionState | null;
}

export interface AgentRunAdmissionDecision {
  kind: AgentRunAdmissionKind;
  taskType: AgentTaskType | null;
  agentId: string | null;
  contract: AgentTaskContract | null;
  route: AgentTaskRouteDecision | null;
  primaryGoal: string | null;
  constraints: string[];
  evidence: string[];
  currentRunId?: string;
  safeMessage?: string;
}

const ROUTING_HINT_AGENT_IDS = new Set([
  "general",
  "resume",
  "evaluate",
  "offer",
  "interview",
  "profile",
]);

const ARTIFACT_KINDS = new Set<string>([
  "jd", "resume", "offer", "report", "draft", "profile", "application", "export",
]);

const AGENT_TASK_TYPES = new Set<AgentTaskType>([
  "general_chat",
  "career_positioning_guidance",
  "resume_query",
  "resume_diagnosis",
  "resume_edit",
  "jd_evaluation",
  "offer_evaluation",
  "interview_coaching",
  "profile_update",
  "reference_resume_save",
  "file_export",
  "job_search",
]);

const DRAFT_ONLY_ALLOWED_TOOLS = new Set([
  "read_file",
  "get_recent_jd_context",
  "create_base_resume_draft",
  "optimize_resume_section",
  "get_reference_detail",
  "check_ats_compatibility",
]);

const BASE_DRAFT_ALLOWED_TOOLS = new Set([
  "create_base_resume_draft",
  "read_file",
  "get_recent_jd_context",
  "get_reference_detail",
  "check_ats_compatibility",
]);

const BASE_DRAFT_REVISION_ALLOWED_TOOLS = new Set([
  "read_base_resume_draft",
  "revise_base_resume_draft",
]);

const BASE_DRAFT_RESEARCH_ALLOWED_TOOLS = new Set([
  "delegate_research",
  "get_application_context",
  "read_file",
  "get_recent_jd_context",
]);

const BASE_DRAFT_APPLY_ALLOWED_TOOLS = new Set([
  "read_base_resume_draft",
  "apply_base_resume_draft",
]);

function specializeResumeEditRoute(route: AgentTaskRouteDecision, target: string): AgentTaskRouteDecision {
  if (route.taskType === "resume_edit" && isBaseResumeDraftApplyRequest(target)) {
    return {
      ...route,
      resumeEditMode: "apply",
      allowedTools: route.allowedTools.filter((tool) => BASE_DRAFT_APPLY_ALLOWED_TOOLS.has(tool)),
      auditSummary: `${route.auditSummary}:base_draft_apply`,
    };
  }
  if (route.taskType === "resume_edit" && isBaseResumeDraftRevisionRequest(target)) {
    const expertResearch = /(?:委派|委托|delegate_research|岗位(?:评估)?专家)/i.test(target)
      && /(?:研究|核对|分析|调研|解释)/i.test(target)
      && !/[?？]|什么是|什么意思|如何|怎么/i.test(target);
    return {
      ...route,
      resumeEditMode: "draft_only",
      allowedTools: route.allowedTools.filter((tool) => BASE_DRAFT_REVISION_ALLOWED_TOOLS.has(tool)
        || expertResearch && BASE_DRAFT_RESEARCH_ALLOWED_TOOLS.has(tool)),
      auditSummary: `${route.auditSummary}:base_draft_revision`,
    };
  }
  if (route.taskType === "resume_edit" && isBaseResumeDraftRequest(target)) {
    return {
      ...route,
      resumeEditMode: "draft_only",
      allowedTools: route.allowedTools.filter((tool) => BASE_DRAFT_ALLOWED_TOOLS.has(tool)),
      auditSummary: `${route.auditSummary}:base_draft_only`,
    };
  }
  if (route.taskType === "resume_edit" && (buildResumeEditProposalActionPlan([{ role: "user", content: target }])
    || /^(?:确认|批准|同意).{0,12}(?:应用|写入|执行)/.test(target))) {
    return { ...route, resumeEditMode: "apply" };
  }
  if (route.taskType !== "resume_edit" || !isDraftOnlyResumeIntent(target)) return route;
  return {
    ...route,
    resumeEditMode: "draft_only",
    allowedTools: route.allowedTools.filter((tool) => DRAFT_ONLY_ALLOWED_TOOLS.has(tool)),
    auditSummary: route.auditSummary.includes("draft_only") ? route.auditSummary : `${route.auditSummary}:draft_only`,
  };
}

export function admitAgentRun(input: AgentRunAdmissionInput): AgentRunAdmissionDecision {
  const content = input.input.content.trim();
  if (!content) {
    return {
      kind: "reject",
      taskType: null,
      agentId: null,
      contract: null,
      route: null,
      primaryGoal: null,
      constraints: [],
      evidence: ["input.content_missing"],
      safeMessage: "请先说明希望纸鸢帮你完成什么。",
    };
  }

  const evidence = admissionEvidence(input.entryHints);
  if (isGuidedSessionActive(input.activeGuidedSession)) {
    evidence.push(`server.active_guided_session:${input.activeGuidedSession.taskType}`);
  }
  // M2: envelope clarification wins before any routing — ask one precise
  // question, never guess the task from regex.
  if (input.envelope?.kind === "clarify") {
    return {
      kind: "clarify",
      taskType: null,
      agentId: null,
      contract: null,
      route: null,
      primaryGoal: null,
      constraints: ["clarification_required"],
      evidence: [...admissionEvidence(input.entryHints), ...input.envelope.envelope.audit],
      safeMessage: input.envelope.question,
    };
  }
  const envelopeTask = input.envelope?.kind === "resolved"
    ? input.envelope.envelope.primaryTask
    : null;
  const envelopeAudit = input.envelope?.kind === "resolved" ? input.envelope.envelope.audit : [];
  let route = routeAgentTask({
    agentId: normalizedHintAgentId(input.entryHints?.agentId, evidence),
    content,
    hasImages: Boolean(input.input.images?.length),
    activeTask: guidedSessionForActiveRun(input.activeRun) ?? input.activeGuidedSession ?? undefined,
    preferredDocumentType: input.entryHints?.imageDocumentType,
    envelopeTask,
    envelopeAudit,
  });
  if (!route.taskType && input.conversationId !== null && !input.activeRun) {
    route = routeAgentTask({ agentId: "general", content, envelopeTask: "general_chat" });
  }
  const boundedRoute = specializeResumeEditRoute(route, content);
  const taskType = boundedRoute.taskType;
  if (!taskType) {
    return {
      kind: "reject",
      taskType: null,
      agentId: null,
      contract: null,
      route: boundedRoute,
      primaryGoal: null,
      constraints: [],
      evidence: [...evidence, "admission.task_not_resolved"],
      safeMessage: "我还不能确认要执行的求职任务，请补充目标、材料或期望结果。",
    };
  }

  const agentId = taskAgentId(taskType);
  const currentIntentConstraints = input.envelope?.envelope.constraints || deriveIntentConstraints(content);
  const intentConstraints = mergeIntentConstraints(input.inheritedIntentConstraints, currentIntentConstraints, content);
  const contract = createServerOwnedContract(taskType, content, boundedRoute, input.entryHints?.journeyArtifacts, intentConstraints);
  const primaryGoal = taskLabelZh(taskType);
  const constraints = boundedRoute.requiresClarification
    ? ["clarification_required"]
    : [];

  if (input.activeRun) {
    // 0.11.0-A: a waiting clarification run always absorbs the next turn —
    // the worker's envelope decides whether the turn continues the clarify
    // (second question) or redirects to the real task (in-run handoff).
    if (isClarifyRun(input.activeRun)) {
      return {
        kind: "continue_current_run",
        taskType,
        agentId,
        contract,
        route: boundedRoute,
        primaryGoal,
        constraints: ["clarify_continuation"],
        evidence: [...evidence, "admission.clarify_run_continuation"],
        currentRunId: input.activeRun.id,
      };
    }
    if (input.activeRun.taskType === taskType) {
      return {
        kind: "continue_current_run",
        taskType,
        agentId,
        contract,
        route: boundedRoute,
        primaryGoal,
        constraints,
        evidence: [...evidence, "admission.continue_current_run"],
        currentRunId: input.activeRun.id,
      };
    }
    return {
      kind: "defer_switch",
      taskType,
      agentId,
      contract,
      route: boundedRoute,
      primaryGoal,
      constraints,
      evidence: [...evidence, "admission.active_run_switch_deferred"],
      currentRunId: input.activeRun.id,
      safeMessage: `当前「${taskLabelZh(input.activeRun.taskType)}」尚未结束。请先完成、取消或在安全切换点暂停当前任务，再开始「${primaryGoal}」。`,
    };
  }

  if (boundedRoute.requiresClarification) {
    return {
      kind: "clarify",
      taskType,
      agentId,
      contract,
      route: boundedRoute,
      primaryGoal,
      constraints,
      evidence: [...evidence, "admission.clarification_required"],
    };
  }

  return {
    kind: input.conversationId === null ? "start_new_conversation" : "start_new_run",
    taskType,
    agentId,
    contract,
    route: boundedRoute,
    primaryGoal,
    constraints,
    evidence: [...evidence, "admission.start_run"],
  };
}

export function createServerOwnedContract(
  taskType: AgentTaskType,
  target: string,
  route: AgentTaskRouteDecision,
  journeyArtifacts?: AgentRunEntryHints["journeyArtifacts"],
  intentConstraints: IntentConstraints = deriveIntentConstraints(target),
): AgentTaskContract {
  route = specializeResumeEditRoute(route, target);
  const applicationFollowup = taskType === "offer_evaluation" && readApplicationOfferFollowup(target);
  const offerCorrectionApply = taskType === "offer_evaluation"
    && /\bapply_offer_correction\b/i.test(target)
    && /\bpreviewHash\s*[=:：]\s*[a-f0-9]{64}\b/i.test(target)
    && /\bconfirmed\s*[=:：]\s*true\b/i.test(target);
  if (applicationFollowup) intentConstraints = { ...intentConstraints, writePolicy: "forbidden",
    noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true };
  const requiresClarification = route.requiresClarification;
  const validArtifacts: Array<{ artifactId: string; kind: ArtifactKind; version: string; hash: string }> = (journeyArtifacts || [])
    .filter((artifact) => artifact.artifactId && artifact.kind && artifact.version && artifact.hash && !artifact.stale)
    .filter((artifact) => ARTIFACT_KINDS.has(artifact.kind))
    .map((artifact) => ({
      artifactId: artifact.artifactId,
      kind: artifact.kind as ArtifactKind,
      version: artifact.version,
      hash: artifact.hash,
    }));
  const resumeEditMode = taskType === "resume_edit" ? (route.resumeEditMode || "propose") : undefined;
  const draftOnly = resumeEditMode === "draft_only";
  // LF-15: zero-start CV collection has no resume to read; it is a conversational
  // intake, not a resume_query that must produce a read-only resume response.
  const zeroStartCv = taskType === "resume_query"
    && (isZeroStartResumeRequest(target) || isResumeIntakeAnswer(target));
  const contract = createAgentTaskContract({
    operationPlan: requiresClarification ? { operation: "query", phase: "clarify", writeScope: [] }
      : zeroStartCv ? { operation: "query", phase: "respond", writeScope: [] }
      : resolveTaskOperation(taskType, target, intentConstraints, resumeEditMode),
    taskType,
    target,
    requiresUserApproval: draftOnly ? false : undefined,
    resumeEditMode,
    successCriteria: requiresClarification
      ? ["clarification question asked"]
      : zeroStartCv ? ["answer generated"]
      : applicationFollowup ? ["application context bound", "operation response generated"]
      : offerCorrectionApply ? ["offer correction read-back verification passes"]
      : draftOnly
        ? ["draft generated", "draft read-back verification passes"]
        : undefined,
    validators: requiresClarification
      ? ["user_intent_clarification"]
      : zeroStartCv ? []
      : applicationFollowup ? ["application_owner_and_id", "source_grounded_response", "read_only"]
      : offerCorrectionApply ? ["offer_read_back"]
      : draftOnly
        ? ["draft_read_back"]
        : undefined,
    routing: {
      contextReadScope: resolveContextReadScope(target),
      contractPolicy: route.contractPolicy,
      memoryTask: route.memoryTask,
      allowedTools: [...route.allowedTools],
      requiresClarification,
      clarificationQuestion: route.clarificationQuestion,
      blockedReason: route.blockedReason,
      auditSummary: route.auditSummary,
      ...(taskType === "jd_evaluation"
        ? { jdMatchResume: inferJDResumeMatchingDirective(target) }
        : {}),
      ...(resumeEditMode ? { resumeEditMode } : {}),
      intentConstraints,
    },
    journey: validArtifacts.length > 0
      ? { graphVersion: "task-journey/v1", artifacts: validArtifacts }
      : undefined,
  });
  return constrainTaskContract(contract, intentConstraints);
}

export function constrainTaskContract(contract: AgentTaskContract, constraints: IntentConstraints, intentText = contract.target): AgentTaskContract {
  const previous = contract.routing?.intentConstraints;
  const combined: IntentConstraints = {
    writePolicy: previous?.writePolicy === "forbidden" || constraints.writePolicy === "forbidden"
      ? "forbidden"
      : previous?.writePolicy === "proposal_only" || constraints.writePolicy === "proposal_only"
        ? "proposal_only"
        : "allowed",
    noProfileWrite: previous?.noProfileWrite === true || constraints.noProfileWrite,
    noResumeWrite: previous?.noResumeWrite === true || constraints.noResumeWrite,
    noReferenceResumeWrite: previous?.noReferenceResumeWrite === true || constraints.noReferenceResumeWrite,
    ...((previous?.forbiddenAllWrites || constraints.forbiddenAllWrites) ? { forbiddenAllWrites: true } : {}),
    ...((previous?.approvalAllWrites || constraints.approvalAllWrites) ? { approvalAllWrites: true } : {}),
    ...((previous?.approvalWriteDomains?.length || constraints.approvalWriteDomains?.length)
      ? { approvalWriteDomains: [...new Set([...(previous?.approvalWriteDomains || []), ...(constraints.approvalWriteDomains || [])])] } : {}),
    ...((previous?.forbiddenWriteDomains?.length || constraints.forbiddenWriteDomains?.length)
      ? { forbiddenWriteDomains: [...new Set([...(previous?.forbiddenWriteDomains || []), ...(constraints.forbiddenWriteDomains || [])])] } : {}),
  };
  if (!previous && combined.writePolicy === "allowed"
    && !combined.noProfileWrite && !combined.noResumeWrite && !combined.noReferenceResumeWrite
    && !combined.approvalAllWrites && !combined.approvalWriteDomains?.length && !combined.forbiddenWriteDomains?.length && !contract.writeScope) return contract;
  const boundedContract: AgentTaskContract = {
    ...contract,
    routing: { ...contract.routing, intentConstraints: combined },
  };
  if (boundedContract.writeScope?.length && (combined.approvalAllWrites || combined.approvalWriteDomains?.length)) boundedContract.requiresUserApproval = true;
  if (contract.taskType === "offer_evaluation" && combined.writePolicy === "forbidden"
    && (contract.routing?.completionMode === "read_only_facts" || requestsReadOnlyOfferFacts(intentText))) {
    boundedContract.requiresUserApproval = false;
    boundedContract.successCriteria = ["source material bound", "read-only facts generated"];
    boundedContract.validators = ["owner_bound_source", "source_hash", "unknown_conditions_preserved"];
    boundedContract.routing!.completionMode = "read_only_facts";
  }
  const allowedTools = boundedContract.routing?.allowedTools || listToolNamesForTask(contract.taskType);
  boundedContract.routing!.allowedTools = allowedTools.filter((toolName) => (
    evaluateToolGovernance({
      toolName,
      taskContract: { ...boundedContract, routing: { ...boundedContract.routing, requiresClarification: false } },
      params: toolName === "mine_profile" ? { action: "start" } : undefined,
    }).allowed
  ));
  if (contract.taskType === "interview_coaching" && isInterviewSessionStartRequest(intentText)) {
    boundedContract.routing!.allowedTools = [...new Set([
      ...boundedContract.routing!.allowedTools,
      "prepare_interview_full",
      "start_interview_session",
    ])];
  }
  return boundedContract;
}


/** 0.11.0-A: build a server-owned contract for a task without a full route
 * decision (worker-side envelope redirect). Tools come from the task policy. */
export function buildContractForTask(
  taskType: AgentTaskType,
  target: string,
  journeyArtifacts?: AgentRunEntryHints["journeyArtifacts"],
  intentConstraints?: IntentConstraints,
): AgentTaskContract {
  return createServerOwnedContract(taskType, target, {
    taskType,
    contractPolicy: getTaskContractPolicy(taskType),
    allowedTools: listToolNamesForTask(taskType),
    memoryTask: mapAgentTaskToMemoryTask(taskType),
    requiresClarification: false,
    auditSummary: "envelope_redirect",
  }, journeyArtifacts, intentConstraints);
}

function admissionEvidence(entryHints: AgentRunEntryHints | undefined): string[] {
  const evidence = ["client.taskType_ignored", "client.contract_ignored"];
  if (entryHints?.source?.trim()) evidence.push(`entry.source:${entryHints.source.trim().slice(0, 80)}`);
  return evidence;
}

function normalizedHintAgentId(rawAgentId: string | undefined, evidence: string[]): string {
  const agentId = rawAgentId?.trim() || "";
  if (!agentId) return "general";
  if (!ROUTING_HINT_AGENT_IDS.has(agentId)) {
    evidence.push("client.agentId_ignored");
    return "general";
  }
  evidence.push("client.agentId_used_as_hint");
  return agentId;
}

function guidedSessionForActiveRun(
  activeRun: AgentRunAdmissionInput["activeRun"],
): GuidedSessionState | undefined {
  if (!activeRun || !isAgentTaskType(activeRun.taskType)) return undefined;
  const now = new Date().toISOString();
  return {
    taskId: activeRun.id,
    taskType: activeRun.taskType,
    agentId: taskAgentId(activeRun.taskType),
    status: activeRun.status === "waiting_user" || activeRun.status === "paused" ? "waiting_user" : "active",
    startedAt: now,
    lastUpdatedAt: now,
    source: "agent_state",
  };
}

/** 0.11.0-A: a waiting-user run whose contract carries the clarify criterion. */
function isClarifyRun(activeRun: AgentRunAdmissionInput["activeRun"]): boolean {
  if (!activeRun || activeRun.status !== "waiting_user") return false;
  const contract = activeRun.contract as { taskType?: string; successCriteria?: string[] } | undefined;
  return contract?.taskType === "general_chat"
    && Array.isArray(contract?.successCriteria)
    && contract.successCriteria.includes("clarification question asked");
}

function isAgentTaskType(value: string): value is AgentTaskType {
  return AGENT_TASK_TYPES.has(value as AgentTaskType);
}

/* ── Spec 19 / ADR-0039: system-initiated admission entry ──
 * Unattended digest runs enter through the same decision shape as user turns,
 * but from the scheduler instead of a Conversation Turn. job_digest is kept out
 * of TASK_ENUM on purpose, so no turn path can produce this decision. */
export function admitScheduledDigestRun(): AgentRunAdmissionDecision {
  return {
    kind: "start_new_run",
    taskType: "job_digest",
    agentId: "general",
    contract: createAgentTaskContract({
      taskType: "job_digest",
      target: "每周岗位精选：汇总自水位线以来的机会池新增",
      requiresUserApproval: false,
      routing: {
        contractPolicy: "read_only",
        memoryTask: null,
        allowedTools: ["get_job_digest"],
        requiresClarification: false,
        auditSummary: "system scheduled digest: read-only unattended contract",
      },
    }),
    route: null,
    primaryGoal: "produce the weekly job digest",
    constraints: ["unattended_run", "read_only"],
    evidence: ["scheduled_run_due"],
    safeMessage: "岗位精选",
  };
}
