import {
  createAgentTaskContract,
  type AgentTaskContract,
  type AgentTaskType,
} from "@/lib/agent/task-contract";
import {
  taskAgentId,
  taskLabelZh,
  type GuidedSessionState,
} from "@/lib/agent/guided-session-state";
import {
  routeAgentTask,
  type AgentTaskRouteDecision,
  mapAgentTaskToMemoryTask,
  isDraftOnlyResumeIntent,
  isInterviewRecordIntent,
  isOfferReceiptIntent,
} from "@/lib/agent/task-routing";
import type { ArtifactKind } from "@/lib/agent/task-journey";
import { evaluateToolGovernance, getTaskContractPolicy, listToolNamesForTask } from "@/lib/agent/tool-governance";
import type { AgentRunSnapshot, DurableRunInput } from "@/lib/agent/runtime/durable-agent-run";
import type { IntentEnvelopeResolution } from "@/lib/agent/intent-envelope";
import { deriveIntentConstraints, mergeIntentConstraints, type IntentConstraints } from "@/lib/agent/intent-constraints";
import { isZeroStartResumeRequest } from "@/lib/agent/resume-intent";
import { inferJDResumeMatchingDirective } from "@/lib/agent/jd-resume-scope-intent";
import { requestsReadOnlyOfferFacts } from "@/lib/agent/runtime/run-read-only-offer-facts";
import { resolveContextReadScope } from "@/lib/agent/context-read-scope";
import { resolveTaskOperation } from "@/lib/agent/task-operation";
import { buildResumeEditProposalActionPlan } from "@/lib/agent/resume-save-guard";
import { readApplicationOfferFollowup } from "@/lib/agent/offer-handoff";
import { detectExplicitWriteCommand } from "@/lib/agent/write-command";
import { detectCommandPriority } from "@/lib/agent/command-priority";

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
  "create_resume_draft",
  "optimize_resume_section",
  "get_reference_detail",
  "check_ats_compatibility",
]);

function specializeResumeEditRoute(route: AgentTaskRouteDecision, target: string): AgentTaskRouteDecision {
  const isDraftCommitRequest = /(?:草稿|draft_base_cv_[a-z0-9_]+).{0,24}(?:提交|保存|写入|转为).{0,16}(?:正式|基础)?(?:简历|CV)|(?:提交|保存|批准|确认).{0,16}正式(?:基础)?(?:简历|CV)/i.test(target)
    && !/(?:暂不|不要|先不|只改草稿|只出草稿|不写入正式)/.test(target);
  if (route.taskType === "resume_edit" && (buildResumeEditProposalActionPlan([{ role: "user", content: target }])
    || /^(?:确认|批准|同意).{0,12}(?:应用|写入|执行)/.test(target)
    || isDraftCommitRequest)) {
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
  const route = routeAgentTask({
    agentId: normalizedHintAgentId(input.entryHints?.agentId, evidence),
    content,
    hasImages: Boolean(input.input.images?.length),
    activeTask: guidedSessionForActiveRun(input.activeRun),
    preferredDocumentType: input.entryHints?.imageDocumentType,
    envelopeTask,
    envelopeAudit,
  });
  const intentConstraints = input.envelope?.kind === "resolved"
    ? mergeIntentConstraints(input.envelope.envelope.constraints, deriveIntentConstraints(content))
    : deriveIntentConstraints(content);
  const writeCommand = detectExplicitWriteCommand(content);
  // N-39：谈薪继续轮里的“目标/底线 + 数字”是谈判参数。当前任务已经是
  // offer_evaluation（或 envelope 判为谈薪）时，不能把它升级成画像写入。
  const explicitProfileSave = /(?:记住|保存|写入|记录|记到|记在|存|加到|更新).{0,8}(?:画像|profile)|(?:画像|profile).{0,8}(?:保存|写入|记录|更新)/i.test(content);
  const negotiationContinuation = !explicitProfileSave
    && (input.activeRun?.taskType === "offer_evaluation" || envelopeTask === "offer_evaluation")
    && /(?:\d{2,3}(?:\.\d)?\s*[kK])|(?:目标|底线|期望|谈薪|谈判|涨薪|年包|总包)/.test(content);
  const commandAllowed = Boolean(writeCommand
    && intentConstraints.writePolicy !== "forbidden"
    && !(writeCommand.kind === "save_profile" && (intentConstraints.noProfileWrite || negotiationContinuation))
    && !(writeCommand.kind === "save_reference_resume" && intentConstraints.noReferenceResumeWrite));
  const commandPriority = detectCommandPriority(content);
  const negotiationRequest = commandPriority?.kind === "salary_negotiation" && commandPriority.explicit;
  const boundedRoute = commandAllowed && writeCommand
    ? {
        ...route,
        taskType: writeCommand.taskType,
        requiresClarification: false,
        clarificationQuestion: undefined,
        blockedReason: undefined,
        allowedTools: listToolNamesForTask(writeCommand.taskType),
        auditSummary: `command:${writeCommand.kind}:${route.auditSummary}`,
      }
    : negotiationRequest || negotiationContinuation && route.taskType === "profile_update"
      ? {
          ...route,
          taskType: "offer_evaluation" as const,
          requiresClarification: false,
          clarificationQuestion: undefined,
          blockedReason: undefined,
          allowedTools: listToolNamesForTask("offer_evaluation"),
          auditSummary: `${negotiationRequest ? "command:salary_negotiation" : "negotiation_continuation"}:${route.auditSummary}`,
        }
      : specializeResumeEditRoute(route, content);
  // 零起点没有可编辑正文：纯采集阶段按 prepare 处理；若用户已明确要求生成/保存草稿则放行进入 resume_edit。
  const zeroStartResume = isZeroStartResumeRequest(content)
    && !/生成|初稿|草稿|开始写|成稿|保存|提交|批准|写入|导出/.test(content);
  // N-14 复跑：真实面试反馈（“记到投递里/写进 #18 的面试记录”）常被路由成
  // general_chat（只读），导致面试教练的写入工具不可用。这里确定性提升为
  // interview_coaching，写入范围由该任务类型提供。
  const interviewRecordIntent = isInterviewRecordIntent(content);
  const offerReceiptIntent = isOfferReceiptIntent(content);
  const taskType = zeroStartResume && (boundedRoute.taskType === "resume_edit" || boundedRoute.taskType === "general_chat")
    ? "resume_query"
    : interviewRecordIntent && !offerReceiptIntent && (boundedRoute.taskType === "general_chat" || boundedRoute.taskType === "offer_evaluation")
      ? "interview_coaching"
      : boundedRoute.taskType;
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
  const commandIsSaveJd = commandAllowed && writeCommand?.kind === "save_jd";
  const contract = commandAllowed && writeCommand
    ? createAgentTaskContract({
        taskType: writeCommand.taskType,
        target: content,
        operationPlan: { operation: "execute", phase: "execute", writeScope: writeCommand.writeScope },
        requiresUserApproval: false,
        successCriteria: commandIsSaveJd ? ["JD saved and read back"] : undefined,
        validators: commandIsSaveJd ? ["read_back_match"] : undefined,
        routing: {
          command: writeCommand.kind,
          commandTool: writeCommand.toolName || undefined,
          commandArgs: writeCommand.args,
          intentConstraints,
          allowedTools: listToolNamesForTask(writeCommand.taskType),
          auditSummary: `command:${writeCommand.kind}`,
        },
      })
    : createServerOwnedContract(taskType, content, boundedRoute, input.entryHints?.journeyArtifacts, intentConstraints);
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
  const contract = createAgentTaskContract({
    operationPlan: requiresClarification ? { operation: "query", phase: "clarify", writeScope: [] }
      // 零起点简历纯采集阶段：不读取不存在的正文，也不触发写入门槛。
      : taskType === "resume_query" && isZeroStartResumeRequest(target) && !/生成|初稿|草稿|开始写|成稿|保存|提交|批准|写入|导出/.test(target)
        ? { operation: "prepare", phase: "respond", writeScope: [] }
      // 定位对话的交付物是一次经确认的画像写入；写入仍由 save_profile 的审批门与读回保护。
      // 但“只解释/只在本次会话”仍须保持只读；只有明确撤回长期事实时才恢复执行范围。
      : taskType === "career_positioning_guidance" && intentConstraints.writePolicy !== "forbidden"
        ? { operation: "execute", phase: "execute", writeScope: ["profile"] }
        : resolveTaskOperation(taskType, target, intentConstraints, resumeEditMode),
    taskType,
    target,
    requiresUserApproval: draftOnly ? false : undefined,
    resumeEditMode,
    successCriteria: requiresClarification
      ? ["clarification question asked"]
      : applicationFollowup ? ["application context bound", "operation response generated"]
      : draftOnly
        ? ["draft generated", "draft read-back verification passes"]
        : undefined,
    validators: requiresClarification
      ? ["user_intent_clarification"]
      : applicationFollowup ? ["application_owner_and_id", "source_grounded_response", "read_only"]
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
  const profileReauthorized = constraints.profileWriteReauthorized === true;
  const combined: IntentConstraints = {
    writePolicy: previous?.writePolicy === "forbidden" || constraints.writePolicy === "forbidden"
      ? "forbidden"
      : previous?.writePolicy === "proposal_only" || constraints.writePolicy === "proposal_only"
        ? "proposal_only"
        : "allowed",
    noProfileWrite: profileReauthorized ? false : previous?.noProfileWrite === true || constraints.noProfileWrite,
    noResumeWrite: previous?.noResumeWrite === true || constraints.noResumeWrite,
    noReferenceResumeWrite: previous?.noReferenceResumeWrite === true || constraints.noReferenceResumeWrite,
    ...((previous?.profileRetractAllowed || constraints.profileRetractAllowed) ? { profileRetractAllowed: true } : {}),
    ...(profileReauthorized ? { profileWriteReauthorized: true } : {}),
    ...((previous?.approvalAllWrites || constraints.approvalAllWrites) ? { approvalAllWrites: true } : {}),
    ...((previous?.approvalWriteDomains?.length || constraints.approvalWriteDomains?.length)
      ? { approvalWriteDomains: [...new Set([...(previous?.approvalWriteDomains || []), ...(constraints.approvalWriteDomains || [])])] } : {}),
    ...((previous?.forbiddenWriteDomains?.length || constraints.forbiddenWriteDomains?.length)
      ? { forbiddenWriteDomains: [...new Set([...(previous?.forbiddenWriteDomains || []), ...(constraints.forbiddenWriteDomains || [])])].filter((domain) => !(profileReauthorized && domain === "profile")) } : {}),
    ...((previous?.profileFieldWriteBans?.length || constraints.profileFieldWriteBans?.length)
      ? { profileFieldWriteBans: [...new Set([...(previous?.profileFieldWriteBans || []), ...(constraints.profileFieldWriteBans || [])])] } : {}),
  };
  if (profileReauthorized && !combined.noResumeWrite && !combined.noReferenceResumeWrite && constraints.writePolicy === "allowed") {
    combined.writePolicy = "allowed";
  }
  if (!previous && combined.writePolicy === "allowed"
    && !combined.noProfileWrite && !combined.noResumeWrite && !combined.noReferenceResumeWrite
    && !combined.approvalAllWrites && !combined.approvalWriteDomains?.length && !combined.forbiddenWriteDomains?.length
    && !contract.writeScope
    // A contract without an explicit tool list must still receive the task capability
    // set; returning it unchanged leaves the runtime with an empty whitelist and every
    // tool is denied as "not available in this Agent mode".
    && contract.routing?.allowedTools?.length) return contract;
  const boundedContract: AgentTaskContract = {
    ...contract,
    routing: { ...contract.routing, intentConstraints: combined },
  };
  if (combined.approvalAllWrites || combined.approvalWriteDomains?.length) boundedContract.requiresUserApproval = true;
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
      params: toolName === "mine_profile" || toolName === "guide_profile" ? { action: "start" }
        : toolName === "save_profile_facts" && combined.profileRetractAllowed ? { scope: "profile", retractKinds: ["intent"] }
          : undefined,
    }).allowed
  ));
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
