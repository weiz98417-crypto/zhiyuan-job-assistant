import type { ImageDocumentType, ImageIntakeResult } from "@/lib/agent/image-intake";
import type { AgentTaskType } from "@/lib/agent/task-contract";
import type { AgentMemoryTask } from "@/lib/agent/memory-policy";
import type { TaskContractPolicy } from "@/lib/agent/tool-governance";
import { getTaskContractPolicy, listToolNamesForTask } from "@/lib/agent/tool-governance";
import { routeImageIntake, type ImageIntakeRoutingDecision } from "@/lib/agent/image-intake-router";
import {
  getGuidedSwitchDecision,
  hasResumeQueryIntent,
  inferTaskFromImageClarificationReply,
  inferRequestedTaskFromText,
  isAmbiguousGuidedFollowUp,
  isBaseResumeDraftRevisionRequest,
  isExplicitGuidedTaskCancel,
  isConfirmedGuidedTaskSwitch,
  isGuidedSessionActive,
  taskLabelZh,
  type GuidedSessionState,
} from "@/lib/agent/guided-session-state";
import { isLegalTaskTransition } from "@/lib/agent/task-journey";
import { requestsPendingRejectionCandidate, requestsExplicitMemoryRemember } from "@/lib/agent/pending-memory-intent";
import { readApplicationOfferFollowup } from "@/lib/agent/offer-handoff";
import {
  detectNegatedWriteIntent,
  hasProfileWriteIntent,
  hasReferenceResumeSaveIntent,
  hasResumeSectionWorkIntent,
  hasResumeWriteIntent,
  independentRequestText,
} from "@/lib/agent/write-intent";

export interface AgentTaskRouteDecision {
  taskType: AgentTaskType | null;
  contractPolicy: TaskContractPolicy | null;
  allowedTools: string[];
  memoryTask: AgentMemoryTask | "general_chat" | null;
  requiresClarification: boolean;
  clarificationQuestion?: string;
  blockedReason?: string;
  resumeEditMode?: "draft_only" | "propose" | "apply";
  imageDecision?: ImageIntakeRoutingDecision;
  auditSummary: string;
}

export function isReferenceResumeSaveIntent(content: string): boolean {
  return hasReferenceResumeSaveIntent(content);
}

export function isSelfPositioningIntent(content: string): boolean {
  return /(自我定位|帮我定位|定位一下|找方向|职业方向|方向探索|迷茫|不知道.{0,12}(适合|方向|做什么)|不清楚.{0,12}(适合|方向|做什么))/i.test(content);
}

export function isProfileWriteIntent(content: string): boolean {
  return hasProfileWriteIntent(content);
}

export function isResumeEditIntent(content: string): boolean {
  return hasResumeWriteIntent(content)
    || (detectNegatedWriteIntent(content) !== "resume" && hasResumeSectionWorkIntent(content));
}

export function isResumeReadOnlyIntent(content: string): boolean {
  return hasResumeQueryIntent(content);
}

export function getJobDiscoveryIntent(content: string): {
  intent: boolean;
  requiresClarification: boolean;
  clarificationQuestion?: string;
  changeBatch: boolean;
} {
  const text = content.trim();
  if (!text) return { intent: false, requiresClarification: false, changeBatch: false };
  const changeBatch = /(换一批|再来一批|下一批|换几个|换一组)/i.test(text);
  const hasDiscoveryAction = /(岗位发现|职位搜索|找岗位|找职位|找工作|搜岗位|搜职位|搜索岗位|搜索职位|推荐岗位|推荐职位|扫一批\s*JD|扫描\s*JD|扫岗位|扫职位)/i.test(text)
    || /(找|搜|搜索|推荐|发现|扫描|扫).{0,16}(岗位|职位|工作|JD|jd|招聘|机会)/i.test(text)
    || /(岗位|职位|工作|JD|jd|招聘|机会).{0,16}(找|搜|搜索|推荐|发现|扫描|扫)/i.test(text);
  const isEvaluation = /(评估|分析|看看|看下|评价|打分|匹配).{0,16}(JD|jd|职位|岗位|招聘|这个)|\bJD\b.{0,16}(评估|分析|评价|打分|匹配)/i.test(text);
  if (!changeBatch && (!hasDiscoveryAction || isEvaluation)) {
    return { intent: false, requiresClarification: false, changeBatch: false };
  }

  const missing = missingDiscoveryCriteria(text);
  const requiresClarification = !changeBatch && missing.role;
  return {
    intent: true,
    requiresClarification,
    clarificationQuestion: requiresClarification
      ? `要生成条件确认卡，还差：岗位关键词（按已确认方向，用什么关键词搜）${missing.count ? "；本轮数量上限（最多想看几个岗位）" : ""}。其他条件我会保留。`
      : undefined,
    changeBatch,
  };
}

function missingDiscoveryCriteria(text: string): { role: boolean; count: boolean } {
  if (/^确认开始岗位发现\s*\[条件凭据:[a-f0-9]{64}\]\s*$/.test(text.trim())) return { role: false, count: false };
  return {
    role: !/(AI|Agent|大模型|产品|运营|开发|测试|算法|销售|市场|设计|数据|增长|策略|商业|用户|平台|B端|C端|经理|助理|工程师|分析|专员|负责人|实习|校招|社招)/i.test(text),
    count: !/\d+\s*(个|条|份|家|职位|岗位)|(?:数量上限|数量)\s*\d+/i.test(text),
  };
}

function hasJobDiscoveryCriteria(text: string): boolean {
  return !missingDiscoveryCriteria(text).role;
}

function isResumeProposalIntent(content: string): boolean {
  return /(?:简历|履历|resume|cv).{0,30}(?:优化|修改|改写|润色|重写|生成).{0,30}(?:提案|草稿|建议)|(?:优化|修改|改写|润色|重写|生成).{0,30}(?:简历|履历|resume|cv).{0,30}(?:提案|草稿|建议)/i.test(content);
}

/** A draft-only request is an explicit read-only boundary, even though it
 * routes through the resume-edit program to produce a persisted draft artifact. */
export function isDraftOnlyResumeIntent(content: string): boolean {
  const text = content.trim();
  if (!/(简历|履历|resume|cv)/i.test(text)) return false;
  const asksForDraft = /(?:草稿|初稿|提案|方案|建议|draft|proposal)/i.test(text)
    && /(?:优化|修改|改写|润色|重写|生成|定制)/i.test(text);
  const explicitDraftOnly = /(?:只|仅|先).{0,12}(?:生成|给|给我|做).{0,20}(?:草稿|初稿|建议|方案)|(?:草稿|初稿|建议|方案).{0,20}(?:不直接?应用|不覆盖|不保存|不写入|不落库|不新增)/i.test(text);
  return asksForDraft && explicitDraftOnly;
}

function isResumeDiagnosisIntent(content: string): boolean {
  return /(评估|分析|诊断|评价|测评|检查|审阅|看看|看下|看一下|给.*建议|提.*建议)/i.test(content)
    && !isResumeEditIntent(content)
    && !isReferenceResumeSaveIntent(content);
}

function isNonSemanticInput(content: string): boolean {
  const text = content.trim();
  return text.length > 0 && text.length <= 8 && /^[\p{P}\p{S}\s]+$/u.test(text);
}

function nonSemanticClarificationQuestion(content: string, taskLabel: string): string {
  return `我只看到“${content.trim()}”，还不能判断你的具体意图。你是想继续「${taskLabel}」、补充材料，还是做别的操作？请直接说明。`;
}

function isSavedOfferReportAssistIntent(content: string): boolean {
  const text = content.trim();
  if (!/\bofferReportId\s*=/.test(text)) return false;
  return /\b(generate_offer_hr_question_list|generate_offer_negotiation_strategy|read_offer_report)\b/.test(text);
}

export function inferAgentTaskType(input: {
  agentId: string;
  content: string;
  hasImages?: boolean;
  imageIntake?: ImageIntakeResult | null;
  preferredDocumentType?: ImageDocumentType;
  activeTask?: GuidedSessionState | null;
}): AgentTaskType | null {
  return routeAgentTask(input).taskType;
}

export function routeAgentTask(input: {
  agentId: string;
  content: string;
  hasImages?: boolean;
  imageIntake?: ImageIntakeResult | null;
  preferredDocumentType?: ImageDocumentType;
  activeTask?: GuidedSessionState | null;
  /** M2: resolved IntentEnvelope primary task; replaces the regex intent chain. */
  envelopeTask?: AgentTaskType | null;
  /** M2: envelope write constraints recorded on the routing audit. */
  envelopeAudit?: string[];
}): AgentTaskRouteDecision {
  const { agentId, content, hasImages, imageIntake, preferredDocumentType, activeTask } = input;
  const imageDecision = imageIntake ? routeImageIntake(content, imageIntake) : undefined;
  const fromImage = taskTypeFromImageDecision(imageDecision, content);
  const fromImageClarification = inferTaskFromImageClarificationReply(content, activeTask);
  const requestedTaskType = fromImage
    || fromImageClarification
    || inferRequestedTaskFromText(content)
    || (hasImages && agentId === "resume" && !isResumeEditIntent(content) && !isReferenceResumeSaveIntent(content)
      ? "resume_diagnosis" : null);
  const nonSemanticInput = isNonSemanticInput(content);
  const negatedWriteTarget = detectNegatedWriteIntent(content);
  const envelopeAuditPrefix = (input.envelopeAudit || []).join("|");

  if (readApplicationOfferFollowup(content)) {
    return buildRouteDecision({ taskType: "offer_evaluation", auditSummary: "application_offer_followup" });
  }

  if (/\bexport_file\b/i.test(content) && /导出文件|导出/.test(content)) {
    return buildRouteDecision({ taskType: "file_export", auditSummary: "intent:file_export_tool" });
  }

  if (/\b(?:preview_offer_decision|record_offer_decision)\b/i.test(content)
    || /(?:记录|保存).{0,8}(?:选择|决定)|(?:决定|选定|选择).{0,4}[AB](?:\s*v\d+)?/i.test(content)) {
    return buildRouteDecision({ taskType: "offer_evaluation", auditSummary: "intent:offer_decision" });
  }

  if (/\b(?:compare_offers_deep|generate_offer_hr_question_list|generate_offer_negotiation_strategy)\b/i.test(content)
    && !/\bofferReportId\s*=/i.test(content)) {
    return buildRouteDecision({ taskType: "offer_evaluation", auditSummary: "intent:offer_assist_tool" });
  }

  if (/\bofferId\s*[=:：]?\s*\d+/i.test(content)
    && (/\b(?:preview_offer_correction|apply_offer_correction)\b/i.test(content)
      || /\bA-(?:CORRECTION|NEGOTIATION)-v\d+/i.test(content))) {
    return buildRouteDecision({ taskType: "offer_evaluation", auditSummary: "intent:offer_correction" });
  }

  if (negatedWriteTarget && !input.envelopeTask
    && !(isGuidedSessionActive(activeTask) && !isExplicitGuidedTaskCancel(content)
      && (!requestedTaskType || requestedTaskType === activeTask.taskType))) {
    if (requestsPendingRejectionCandidate(content)) return buildRouteDecision({ taskType: "general_chat", auditSummary: "intent:rejection_pending:no_canonical_write" });
    const positiveRequest = independentRequestText(content);
    const independentTask = inferRequestedTaskFromText(positiveRequest);
    if (independentTask && !isResumeProposalIntent(content) && independentTask !== "resume_edit" && independentTask !== "profile_update" && independentTask !== "reference_resume_save") {
      return buildRouteDecision({ taskType: independentTask, imageDecision, auditSummary: `intent:${independentTask}:negated_write:${negatedWriteTarget}` });
    }
    if (negatedWriteTarget === "resume" && isReferenceResumeSaveIntent(content)) {
      return buildRouteDecision({ taskType: "reference_resume_save", imageDecision,
        auditSummary: "intent:reference_resume_save:no_canonical_resume_write" });
    }
    if (isSelfPositioningIntent(content)) {
      return buildRouteDecision({
        taskType: "career_positioning_guidance",
        imageDecision,
        auditSummary: `intent:self_positioning:write_forbidden:${negatedWriteTarget}`,
      });
    }
    if (negatedWriteTarget === "resume" && isResumeProposalIntent(content)) {
      return buildRouteDecision({
        taskType: "resume_edit",
        imageDecision,
        resumeEditMode: isDraftOnlyResumeIntent(content) ? "draft_only" : "propose",
        auditSummary: "intent:resume_edit:proposal_only",
      });
    }
    // LF-19: "先不应用" scopes a base-draft revision to the draft; it is not a
    // request to read the resume or a ban on persisting a new draft version.
    if (negatedWriteTarget === "resume" && isBaseResumeDraftRevisionRequest(content)) {
      return buildRouteDecision({
        taskType: "resume_edit",
        imageDecision,
        resumeEditMode: "draft_only",
        auditSummary: "intent:resume_edit:base_draft_revision:no_formal_write",
      });
    }
    return buildRouteDecision({
      taskType: negatedWriteTarget === "resume"
        ? requestedTaskType === "resume_diagnosis" ? "resume_diagnosis" : "resume_query"
        : "general_chat",
      imageDecision,
      requiresClarification: imageDecision?.route === "retry_image" || imageDecision?.route === "clarify_intent",
      clarificationQuestion: imageDecision?.retryHint || imageDecision?.clarificationQuestion,
      blockedReason: imageDecision?.route === "retry_image" ? imageDecision.reason : undefined,
      auditSummary: `intent:negated_write:${negatedWriteTarget}`,
    });
  }

  if (isGuidedSessionActive(activeTask)) {
    if (nonSemanticInput && !requestedTaskType) {
      return buildRouteDecision({
        taskType: activeTask.taskType,
        imageDecision,
        requiresClarification: true,
        clarificationQuestion: nonSemanticClarificationQuestion(content, taskLabelZh(activeTask.taskType)),
        blockedReason: `non-semantic input cannot continue active guided task ${activeTask.taskType}`,
        auditSummary: `guided:${activeTask.taskType}:non_semantic_input`,
      });
    }
    if (fromImageClarification && fromImageClarification !== activeTask.taskType) {
      return buildRouteDecision({
        taskType: fromImageClarification,
        imageDecision,
        auditSummary: `guided:image_clarification:confirmed:${activeTask.documentType || fromImageClarification}`,
      });
    }
    const switchDecision = getGuidedSwitchDecision({
      content,
      activeTask,
      requestedTaskType,
    });
    if (switchDecision.shouldAskConfirmation) {
      return buildRouteDecision({
        taskType: activeTask.taskType,
        imageDecision,
        requiresClarification: true,
        clarificationQuestion: switchDecision.clarificationQuestion,
        blockedReason: switchDecision.reason,
        auditSummary: `guided:${activeTask.taskType}:switch_confirmation:${switchDecision.requestedTaskType}`,
      });
    }
    // An explicit stop/exit word belongs to the active task: the worker must run its finish
    // path (e.g. interview recap) instead of falling back to general_chat and 409ing the input.
    if (isExplicitGuidedTaskCancel(content) && !switchDecision.requestedTaskType) {
      return buildRouteDecision({
        taskType: activeTask.taskType,
        imageDecision,
        auditSummary: `guided:${activeTask.taskType}:cancel_requested`,
      });
    }
    if (switchDecision.requestedTaskType && switchDecision.requestedTaskType !== activeTask.taskType) {
      if (isConfirmedGuidedTaskSwitch(content) && !isLegalTaskTransition(activeTask.taskType, switchDecision.requestedTaskType)) {
        return buildRouteDecision({
          taskType: activeTask.taskType,
          imageDecision,
          requiresClarification: true,
          clarificationQuestion: `当前「${taskLabelZh(activeTask.taskType)}」不能直接切换到「${taskLabelZh(switchDecision.requestedTaskType)}」。请先完成当前任务，或选择一个合法的下一步。`,
          blockedReason: `illegal task transition ${activeTask.taskType} -> ${switchDecision.requestedTaskType}`,
          auditSummary: `guided:${activeTask.taskType}:illegal_switch:${switchDecision.requestedTaskType}`,
        });
      }
      return buildRouteDecision({
        taskType: switchDecision.requestedTaskType,
        imageDecision,
        auditSummary: `guided:${activeTask.taskType}:confirmed_switch:${switchDecision.requestedTaskType}`,
      });
    }
    if (
      !isExplicitGuidedTaskCancel(content) &&
      (isAmbiguousGuidedFollowUp(content) || !switchDecision.requestedTaskType || switchDecision.requestedTaskType === activeTask.taskType)
    ) {
      return buildRouteDecision({
        taskType: activeTask.taskType,
        imageDecision,
        auditSummary: `guided:${activeTask.taskType}:locked`,
      });
    }
  }

  // EXEC-002/003: no fallthrough from an active guided task to a client agent hint.
  if (isGuidedSessionActive(activeTask)) {
    return buildRouteDecision({
      taskType: activeTask.taskType,
      imageDecision,
      auditSummary: `guided:${activeTask.taskType}:locked_default`,
    });
  }

  if (imageDecision?.route === "clarify_intent" || imageDecision?.route === "retry_image") {
    const imageTaskType = imageDecision.documentType === "resume"
      ? (requestedTaskType || (isResumeDiagnosisIntent(content) ? "resume_diagnosis" : "resume_query"))
      : taskTypeFromImageDocumentType(imageDecision.documentType) || requestedTaskType;
    return buildRouteDecision({
      taskType: imageTaskType,
      imageDecision,
      requiresClarification: true,
      clarificationQuestion: imageDecision.clarificationQuestion || imageDecision.retryHint,
      blockedReason: imageDecision.reason,
      auditSummary: `image:${imageDecision.route}:${imageDecision.documentType}`,
    });
  }
  if (fromImage) {
    return buildRouteDecision({
      taskType: fromImage,
      imageDecision,
      auditSummary: `image:${imageDecision?.route || "document"}:${fromImage}`,
    });
  }

  const documentType = imageIntake?.documentType || preferredDocumentType;

  if (input.envelopeTask && input.envelopeTask !== "resume_edit" && isResumeProposalIntent(content)) {
    return buildRouteDecision({
      taskType: "resume_edit",
      imageDecision,
      resumeEditMode: isDraftOnlyResumeIntent(content) ? "draft_only" : "propose",
      auditSummary: `intent:resume_edit:proposal_only:envelope_override:${input.envelopeTask}`,
    });
  }

  // M2: a resolved IntentEnvelope overrides the whole regex intent chain —
  // primary task comes from the structured LLM call (or its audited fallback),
  // while session locks and image layers above have already had their say.
  if (input.envelopeTask) {
    return buildRouteDecision({
      taskType: input.envelopeTask,
      imageDecision,
      resumeEditMode: input.envelopeTask === "resume_edit" && isDraftOnlyResumeIntent(content) ? "draft_only" : undefined,
      auditSummary: `envelope:${input.envelopeTask}${envelopeAuditPrefix ? `|${envelopeAuditPrefix}` : ""}`,
    });
  }

  if (isSelfPositioningIntent(content)) {
    return buildRouteDecision({
      taskType: "career_positioning_guidance",
      auditSummary: "intent:self_positioning",
    });
  }

  if (agentId === "offer" && isSavedOfferReportAssistIntent(content)) {
    return buildRouteDecision({
      taskType: "general_chat",
      auditSummary: "agent:offer:saved_report_assist",
    });
  }

  if (nonSemanticInput && (agentId === "evaluate" || documentType === "jd")) {
    return buildRouteDecision({
      taskType: "jd_evaluation",
      requiresClarification: true,
      clarificationQuestion: nonSemanticClarificationQuestion(content, "JD 评估"),
      blockedReason: "non-semantic input cannot start JD evaluation",
      auditSummary: "agent:evaluate:non_semantic_input",
    });
  }
  if (nonSemanticInput && (agentId === "offer" || documentType === "offer")) {
    return buildRouteDecision({
      taskType: "offer_evaluation",
      requiresClarification: true,
      clarificationQuestion: nonSemanticClarificationQuestion(content, "Offer 评估"),
      blockedReason: "non-semantic input cannot start Offer evaluation",
      auditSummary: "agent:offer:non_semantic_input",
    });
  }

  const jobDiscoveryIntent = getJobDiscoveryIntent(content);
  if (jobDiscoveryIntent.intent) {
    return buildRouteDecision({
      taskType: "job_search",
      requiresClarification: jobDiscoveryIntent.requiresClarification,
      clarificationQuestion: jobDiscoveryIntent.clarificationQuestion,
      blockedReason: jobDiscoveryIntent.requiresClarification ? "job discovery criteria missing and no profile defaults available" : undefined,
      auditSummary: jobDiscoveryIntent.changeBatch
        ? "intent:job_search:next_batch"
        : jobDiscoveryIntent.requiresClarification
          ? "intent:job_search:needs_criteria"
          : "intent:job_search",
    });
  }

  // A revision of a named saved base draft stays draft-only even when the
  // envelope already resolved resume_edit; the envelope must not widen it to a
  // formal proposal.
  if (requestedTaskType === "resume_edit" && isBaseResumeDraftRevisionRequest(content)) {
    return buildRouteDecision({
      taskType: "resume_edit",
      imageDecision,
      resumeEditMode: "draft_only",
      auditSummary: "intent:resume_edit:base_draft_revision",
    });
  }

  if (requestedTaskType) {
    return buildRouteDecision({
      taskType: requestedTaskType,
      auditSummary: `intent:${requestedTaskType}`,
    });
  }

  if (agentId === "evaluate" || documentType === "jd") return buildRouteDecision({ taskType: "jd_evaluation", auditSummary: "agent:evaluate" });
  if (agentId === "offer" || documentType === "offer") return buildRouteDecision({ taskType: "offer_evaluation", auditSummary: "agent:offer" });
  if (!activeTask && agentId === "interview") return buildRouteDecision({ taskType: "interview_coaching", auditSummary: "agent:interview" });
  if (isReferenceResumeSaveIntent(content)) return buildRouteDecision({ taskType: "reference_resume_save", auditSummary: "intent:reference_resume_save" });
  if (agentId === "profile") {
    const profileWrite = isProfileWriteIntent(content);
    const rememberRequest = requestsExplicitMemoryRemember(content);
    return buildRouteDecision({
      taskType: profileWrite || rememberRequest ? "profile_update" : null,
      auditSummary: profileWrite ? "intent:profile_write" : rememberRequest ? "intent:remember_request" : "agent:profile:chat",
    });
  }
  if (agentId === "resume" || documentType === "resume") {
    const taskType = /\b(pdf|download|export|markdown|md|导出|下载)\b/i.test(content)
      ? "file_export"
      : isResumeEditIntent(content)
        ? "resume_edit"
        : isResumeDiagnosisIntent(content)
          ? "resume_diagnosis"
          : "resume_query";
    return buildRouteDecision({
      taskType,
      auditSummary: taskType === "resume_edit" ? "agent:resume:edit" : "agent:resume:read_only",
    });
  }
  return buildRouteDecision({ taskType: "general_chat", auditSummary: "general:durable_chat" });
}

function taskTypeFromImageDecision(
  imageDecision: ImageIntakeRoutingDecision | undefined,
  content: string,
): AgentTaskType | null {
  if (!imageDecision) return null;
  if (imageDecision.route === "evaluate_jd") return "jd_evaluation";
  if (imageDecision.route === "evaluate_offer") return "offer_evaluation";
  if (imageDecision.route === "resume_diagnosis") return "resume_diagnosis";
  if (imageDecision.route === "resume_preview") {
    return isReferenceResumeSaveIntent(content)
      ? "reference_resume_save"
      : isResumeEditIntent(content)
        ? "resume_edit"
        : isResumeDiagnosisIntent(content)
          ? "resume_diagnosis"
          : "resume_query";
  }
  return null;
}

function taskTypeFromImageDocumentType(documentType: ImageDocumentType | undefined): AgentTaskType | null {
  if (documentType === "jd") return "jd_evaluation";
  if (documentType === "offer") return "offer_evaluation";
  if (documentType === "resume") return "resume_query";
  return null;
}

function buildRouteDecision(input: {
  taskType: AgentTaskType | null;
  imageDecision?: ImageIntakeRoutingDecision;
  resumeEditMode?: "draft_only" | "propose" | "apply";
  requiresClarification?: boolean;
  clarificationQuestion?: string;
  blockedReason?: string;
  auditSummary: string;
}): AgentTaskRouteDecision {
  const contractPolicy = input.taskType ? getTaskContractPolicy(input.taskType) : null;
  return {
    taskType: input.taskType,
    contractPolicy,
    allowedTools: input.taskType ? listToolNamesForTask(input.taskType) : [],
    memoryTask: mapAgentTaskToMemoryTask(input.taskType),
    requiresClarification: input.requiresClarification || false,
    clarificationQuestion: input.clarificationQuestion,
  blockedReason: input.blockedReason,
    resumeEditMode: input.resumeEditMode,
    imageDecision: input.imageDecision,
    auditSummary: input.auditSummary,
  };
}

export function mapAgentTaskToMemoryTask(taskType: AgentTaskType | null): AgentMemoryTask | "general_chat" | null {
  if (!taskType) return null;
  const map: Record<AgentTaskType, AgentMemoryTask | "general_chat"> = {
    general_chat: "general_chat",
    career_positioning_guidance: "profile_growth",
    resume_query: "general_chat",
    resume_diagnosis: "general_chat",
    resume_edit: "resume_optimization",
    jd_evaluation: "jd_evaluation",
    offer_evaluation: "offer_evaluation",
    interview_coaching: "interview_coaching",
    profile_update: "profile_growth",
    reference_resume_save: "reference_resume_save",
    file_export: "general_chat",
    job_search: "general_chat",
    job_digest: "general_chat",
  };
  return map[taskType];
}
