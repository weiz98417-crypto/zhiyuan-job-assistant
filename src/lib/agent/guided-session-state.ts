import type { AgentTaskType } from "@/lib/agent/task-contract";
import { inferJDResumeMatchingDirective } from "@/lib/agent/jd-resume-scope-intent";
import { isCareerPositioningConfirmation, isCareerPositioningReset, isProfileFieldReadbackRequest } from "@/lib/agent/career-positioning-result";
import {
  hasProfileWriteIntent,
  hasReferenceResumeSaveIntent,
  hasResumeSectionWorkIntent,
  hasResumeWriteIntent,
} from "@/lib/agent/write-intent";

export type GuidedSessionStatus =
  | "active"
  | "waiting_user"
  | "waiting_tool"
  | "completed"
  | "cancelled"
  | "failed";

export interface GuidedSessionState {
  taskId: string;
  taskType: AgentTaskType;
  agentId: string;
  status: GuidedSessionStatus;
  phase?: string;
  expectedInput?: string;
  allowedNextIntents?: AgentTaskType[];
  allowedTools?: string[];
  startedAt: string;
  lastUpdatedAt: string;
  exitConditions?: string[];
  summary?: string;
  source?: "agent_state" | "interview_state" | "reference_resume_save" | "image_clarification" | "career_positioning";
  documentType?: string;
  imageRoute?: string;
  imageQuality?: string;
  imageConfidence?: number;
  sourceText?: string;
  sourceTextLength?: number;
}

type AgentStateLike = {
  serverGuidedSession?: unknown;
  guidedSession?: unknown;
  referenceResumeSave?: unknown;
};

type InterviewStateLike = {
  sessionId?: number;
  status?: "active" | "paused" | "completed" | "abandoned";
  currentQuestionId?: string;
  planSnapshot?: {
    snapshotId: string;
    createdAt: string;
    jdSnapshot?: {
      company?: string;
      role?: string;
    };
  };
};

const ACTIVE_STATUSES = new Set<GuidedSessionStatus>(["active", "waiting_user", "waiting_tool"]);

export const GUIDED_TASK_TYPES = new Set<AgentTaskType>([
  "career_positioning_guidance",
  "interview_coaching",
  "reference_resume_save",
  "jd_evaluation",
  "offer_evaluation",
  "resume_edit",
  "resume_diagnosis",
]);

const TASK_AGENT_ID: Record<AgentTaskType, string> = {
  general_chat: "general",
  career_positioning_guidance: "profile",
  resume_query: "resume",
  resume_diagnosis: "resume",
  resume_edit: "resume",
  jd_evaluation: "evaluate",
  offer_evaluation: "offer",
  interview_coaching: "interview",
  profile_update: "profile",
  reference_resume_save: "resume",
  file_export: "general",
  job_search: "general",
  job_digest: "general",
};

const TASK_LABEL_ZH: Record<AgentTaskType, string> = {
  general_chat: "普通对话",
  career_positioning_guidance: "自我定位",
  resume_query: "简历查询",
  resume_diagnosis: "简历诊断",
  resume_edit: "简历修改",
  jd_evaluation: "JD 评估",
  offer_evaluation: "Offer 评估",
  interview_coaching: "模拟面试",
  profile_update: "画像更新",
  reference_resume_save: "优秀简历沉淀",
  file_export: "文件导出",
  job_search: "岗位发现",
  job_digest: "岗位精选",
};

export function taskAgentId(taskType: AgentTaskType): string {
  return TASK_AGENT_ID[taskType] || "general";
}

export function taskLabelZh(taskType: string | null | undefined): string {
  if (!taskType) return "未识别任务";
  return TASK_LABEL_ZH[taskType as AgentTaskType] || taskType;
}

export function isGuidedTaskType(taskType: AgentTaskType | null | undefined): taskType is AgentTaskType {
  return Boolean(taskType && GUIDED_TASK_TYPES.has(taskType));
}

export function isGuidedSessionActive(session: GuidedSessionState | null | undefined): session is GuidedSessionState {
  return Boolean(session && ACTIVE_STATUSES.has(session.status));
}

export function readGuidedSession(agentState: AgentStateLike | undefined): GuidedSessionState | null {
  const serverSession = agentState?.serverGuidedSession as Partial<GuidedSessionState> | undefined;
  const clientSession = agentState?.guidedSession as Partial<GuidedSessionState> | undefined;
  const raw = serverSession && ACTIVE_STATUSES.has(serverSession.status as GuidedSessionStatus)
    ? serverSession
    : clientSession && clientSession.taskType !== "career_positioning_guidance" ? clientSession : serverSession ?? clientSession;
  if (!raw || typeof raw !== "object") return null;
  const session = raw as Partial<GuidedSessionState>;
  if (!session.taskType || !session.agentId || !session.status) return null;
  return {
    taskId: session.taskId || createGuidedTaskId(session.taskType),
    taskType: session.taskType,
    agentId: session.agentId,
    status: session.status,
    phase: session.phase,
    expectedInput: session.expectedInput,
    allowedNextIntents: session.allowedNextIntents,
    allowedTools: session.allowedTools,
    startedAt: session.startedAt || new Date().toISOString(),
    lastUpdatedAt: session.lastUpdatedAt || new Date().toISOString(),
    exitConditions: session.exitConditions,
    summary: session.summary,
    source: session.source || "agent_state",
    documentType: session.documentType,
    imageRoute: session.imageRoute,
    imageQuality: session.imageQuality,
    imageConfidence: session.imageConfidence,
    sourceText: session.sourceText,
    sourceTextLength: session.sourceTextLength,
  };
}

export function implicitInterviewGuidedSession(
  interviewState: InterviewStateLike | undefined,
): GuidedSessionState | null {
  if (!interviewState?.planSnapshot || interviewState.status === "completed" || interviewState.status === "abandoned") {
    return null;
  }
  const now = new Date().toISOString();
  return {
    taskId: `interview-${interviewState.sessionId || interviewState.planSnapshot.snapshotId}`,
    taskType: "interview_coaching",
    agentId: "interview",
    status: interviewState.status === "paused" ? "waiting_user" : "active",
    phase: interviewState.currentQuestionId ? "answering_question" : "asking_question",
    expectedInput: interviewState.currentQuestionId ? "回答当前面试题、要求追问，或要求下一题" : "等待下一道面试题",
    startedAt: interviewState.planSnapshot.createdAt,
    lastUpdatedAt: now,
    exitConditions: ["用户明确结束/暂停面试", "面试复盘完成"],
    summary: `${interviewState.planSnapshot.jdSnapshot?.company || "未知公司"} ${interviewState.planSnapshot.jdSnapshot?.role || "未知岗位"} 模拟面试`,
    source: "interview_state",
  };
}

export function resolveActiveGuidedSession(input: {
  agentState?: AgentStateLike;
  interviewState?: InterviewStateLike;
}): GuidedSessionState | null {
  const explicit = readGuidedSession(input.agentState);
  if (isGuidedSessionActive(explicit)) return explicit;
  const interview = implicitInterviewGuidedSession(input.interviewState);
  if (isGuidedSessionActive(interview)) return interview;
  const referenceResumeSave = implicitReferenceResumeSaveGuidedSession(input.agentState);
  if (isGuidedSessionActive(referenceResumeSave)) return referenceResumeSave;
  return null;
}

function implicitReferenceResumeSaveGuidedSession(agentState: AgentStateLike | undefined): GuidedSessionState | null {
  const raw = agentState?.referenceResumeSave;
  if (!raw || typeof raw !== "object") return null;
  const pending = (raw as { pending?: unknown }).pending;
  if (!pending || typeof pending !== "object") return null;
  const now = new Date().toISOString();
  return {
    taskId: "reference-resume-save-pending",
    taskType: "reference_resume_save",
    agentId: "resume",
    status: "waiting_user",
    phase: "role_category_confirmation",
    expectedInput: "确认优秀简历要保存到哪个岗位类别，例如 AI产品经理、AI运营、AI售前",
    startedAt: now,
    lastUpdatedAt: now,
    exitConditions: ["用户确认岗位类别并保存成功", "用户取消保存", "用户确认切换任务"],
    summary: "等待确认优秀简历岗位类别",
    source: "reference_resume_save",
  };
}

export function startOrContinueGuidedSession(input: {
  existing?: GuidedSessionState | null;
  taskType: AgentTaskType;
  agentId?: string;
  phase?: string;
  expectedInput?: string;
  allowedTools?: string[];
  summary?: string;
  documentType?: string;
  imageRoute?: string;
  imageQuality?: string;
  imageConfidence?: number;
  sourceText?: string;
  now?: string;
  source?: GuidedSessionState["source"];
}): GuidedSessionState {
  const now = input.now || new Date().toISOString();
  const sameTask = input.existing?.taskType === input.taskType;
  return {
    taskId: sameTask && input.existing ? input.existing.taskId : createGuidedTaskId(input.taskType),
    taskType: input.taskType,
    agentId: input.agentId || input.existing?.agentId || taskAgentId(input.taskType),
    status: "waiting_user",
    phase: input.phase || input.existing?.phase || defaultGuidedPhase(input.taskType),
    expectedInput: input.expectedInput || input.existing?.expectedInput || defaultExpectedInput(input.taskType),
    allowedNextIntents: input.existing?.allowedNextIntents,
    allowedTools: input.allowedTools || input.existing?.allowedTools,
    startedAt: sameTask && input.existing ? input.existing.startedAt : now,
    lastUpdatedAt: now,
    exitConditions: input.existing?.exitConditions || defaultExitConditions(input.taskType),
    summary: input.summary || input.existing?.summary || taskLabelZh(input.taskType),
    source: input.source || input.existing?.source || "agent_state",
    documentType: input.documentType || input.existing?.documentType,
    imageRoute: input.imageRoute || input.existing?.imageRoute,
    imageQuality: input.imageQuality || input.existing?.imageQuality,
    imageConfidence: input.imageConfidence ?? input.existing?.imageConfidence,
    sourceText: input.sourceText || input.existing?.sourceText,
    sourceTextLength: input.sourceText?.length ?? input.existing?.sourceTextLength,
  };
}

export function finishGuidedSession(
  session: GuidedSessionState | null | undefined,
  status: Extract<GuidedSessionStatus, "completed" | "cancelled" | "failed">,
  summary?: string,
): GuidedSessionState | undefined {
  if (!session) return undefined;
  return {
    ...session,
    status,
    lastUpdatedAt: new Date().toISOString(),
    summary: summary || session.summary,
  };
}

export function buildGuidedSessionRuntimeDirective(input: {
  activeTask?: GuidedSessionState | null;
  requiresSwitchConfirmation?: boolean;
  clarificationQuestion?: string;
}): string {
  const activeTask = input.activeTask;
  if (!activeTask) return "";
  const sourceExcerpt = activeTask.sourceText?.trim()
    ? `\n- 已识别材料全文：\n${activeTask.sourceText.slice(0, 50000)}`
    : "";
  const switchLine = input.requiresSwitchConfirmation
    ? `\n- 用户这轮疑似要切换任务。你必须先问一个确认问题，不要调用新任务工具。确认问题：${input.clarificationQuestion || "你要暂停当前任务并切换吗？"}`
    : "";
  return `\n\n## 当前引导任务锁
- 任务：${taskLabelZh(activeTask.taskType)} (${activeTask.taskType})
- 负责 agent：${activeTask.agentId}
- 阶段：${activeTask.phase || "未记录"}
- 期待用户输入：${activeTask.expectedInput || "继续当前引导"}
- 规则：这轮必须继续当前任务，除非用户明确确认取消或切换；短回复、编号回答、“继续/下一题/不知道/那你给”都视为当前任务的输入。${sourceExcerpt}${switchLine}`;
}

export function isExplicitGuidedTaskCancel(content: string): boolean {
  const text = content.trim();
  return /(?:取消|结束|退出|停止|暂停|先不做).{0,8}(?:当前(?:任务|定位|面试|引导)?|这个(?:任务|定位|面试|引导)?|自我定位|职业定位|面试|引导|任务)|^(?:取消|结束|退出|停止|暂停|先不做|不做了)[。.!！\s]*$/.test(text);
}

export function isConfirmedGuidedTaskSwitch(content: string): boolean {
  const text = content.trim();
  return /(确认|确定|是的|对).{0,8}(切换|换到|改做|暂停当前|先做)|(切换|换到|改做).{0,8}(吧|确认|确定|offer|Offer|JD|jd|简历|面试|自我定位)/.test(text);
}

export function hasResumeQueryIntent(content: string): boolean {
  const text = content.trim();
  if (!text || hasResumeWriteIntent(text) || hasReferenceResumeSaveIntent(text)) return false;
  const resumeSubject = "(?:简历|履历|\\bresume\\b|\\bcv\\b)";
  const readAction = "(?:读取|读一下|打开|展示|看一下|看看|查看|查询|给我看)";
  const resumeQuestion = "(?:是什么|写了什么|长什么样|有哪些|在哪(?:里)?|如何查看|怎么查看)";
  const query = new RegExp(`${readAction}.{0,16}${resumeSubject}|${resumeSubject}.{0,16}(?:${readAction}|${resumeQuestion})`, "i");
  const negative = new RegExp(`(?:不要|不用|无需|不需要|不必|别|禁止|不想|不打算|不|没|没有|尚未|还未|未).{0,12}(?:${readAction}|${resumeSubject})`, "i");
  return text.split(/[，,。；;！？!?\n]|但是|但|不过|而是|然后/).some((clause) => {
    const request = clause.replace(/能不能|可不可以|是否可以|能否/g, "请");
    return !negative.test(request) && query.test(request);
  });
}

export function isBaseResumeDraftRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (/(?:不要|不用|无需|先别).{0,6}(?:生成|创建|做|写).{0,6}(?:简历|cv)/.test(text)) return false;
  // LF-18/LF-19/LF-20: "基础简历草稿" alone also appears in diagnosis, revision,
  // and apply phrasing; those win unless the user explicitly asks for a new draft.
  if (isBaseResumeDraftApplyRequest(text)) return false;
  if (isBaseResumeDraftRevisionRequest(text)) return false;
  if (isBaseResumeDiagnosisRequest(text)) return false;
  return /(?:生成|创建|做|给|写).{0,12}(?:第一份|零起点|从零开始)(?:通用|基础)?(?:简历|cv).{0,6}(?:草稿|初稿)|(?:生成|创建|做|给|写).{0,12}(?:通用|基础)(?:简历|cv).{0,6}(?:草稿|初稿)|(?:第一份|零起点|从零开始|通用|基础)(?:简历|cv).{0,6}(?:草稿|初稿)/i.test(text);
}

export function isJDPasteSaveRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (/(?:帮我|给我|请|想要|想|要).{0,6}(?:找|搜|搜索|推荐|发现|扫描).{0,8}(?:岗位|职位)/.test(text)) return false;
  const mentionsJD = /(?:JD|jd|职位描述|岗位描述|岗位职责|任职要求)/.test(text);
  const saveVerb = /(?:获取|保存|收录|录入|导入).{0,10}(?:JD|jd|职位描述|岗位描述)/.test(text)
    || /(?:JD|jd).{0,10}(?:保存|收录|录入|导入)/.test(text);
  const pastedBody = text.length > 200 && /(?:岗位职责|任职要求|工作职责|职责：|要求：)/.test(text);
  return mentionsJD && (saveVerb || pastedBody);
}

export function isJobDiscoveryCriteriaEditRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (!/(?:岗位|职位|扫描|条件)/.test(text)) return false;
  const fieldChange = /(?:城市|地点|薪资|月薪|年薪|全职|兼职|数量|排除|关键词|方向).{0,12}(?:改成|改为|换成|调整为|变成)|(?:改成|改为|换成|调整为|变成).{0,12}(?:城市|地点|薪资|月薪|年薪|全职|数量|排除|关键词)/.test(text);
  const showFirst = /(?:先|只|暂|暂时).{0,8}(?:展示|给我|整理).{0,8}(?:新|条件|卡片|确认)|确认后再|不开始扫描|先不扫描|先确认/.test(text);
  return fieldChange && showFirst;
}

export function isScanStatusQueryRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (/(?:开始|发起|执行|确认).{0,6}扫描|(?:帮我|给我|请|想要|想|要).{0,6}(?:找|搜|搜索).{0,8}(?:岗位|职位)/.test(text)) return false;
  return /(?:扫描|岗位发现).{0,10}(?:进展|状态|进度|哪些来源|来源完成|完成情况|跑完|结束了吗)/.test(text)
    || /(?:此次|本次|这次|刚才|刚刚).{0,12}(?:找到|搜到|结果|岗位)/.test(text)
    || /(?:原始来源|去重依据|零结果|来源失败)/.test(text);
}

export function isBaseResumeDraftApplyRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  const mentionsDraft = /draft_artifact_base_cv_[a-z0-9]+|(?:基础|通用)(?:简历|cv)(?:草稿|初稿|稿)?|基础(?:稿|草稿|初稿)|草稿/i.test(text);
  if (!mentionsDraft) return false;
  const positiveApproval = /(?:只|仅|就|现在)?\s*(?:批准|同意|采用).{0,10}(?:这一版|这版|当前版|当前展示|刚展示|最新版|当前草稿|这份草稿|base-v\d|draft_artifact)|(?:应用|保存|写入|落地).{0,12}(?:正式简历|正式\s*cv|正式\s*CV)/i.test(text);
  const negatedApplyOnly = /(?:先|暂|暂时|别|不要|不用|先别|不(?!批准|同意)).{0,8}(?:应用|保存|写入)/i.test(text)
    && !/(?:只|仅|就)\s*(?:批准|应用|保存)/i.test(text);
  return positiveApproval && !negatedApplyOnly;
}

export function isBaseResumeDraftRevisionRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  // A read-only review of a named draft ("展开 diff / 不修改 / 不要写入") asks for
  // an explanation turn, not a new draft version.
  const withoutNegations = text.replace(/(?:不要修改|不修改|不要写入|不写入|不改|不要应用|先不应用)/g, "");
  const readOnlyReview = /(?:只读|仅审阅|只审阅)/.test(text)
    || (/(?:不要修改|不修改|不要写入|不写入|不改)/.test(text)
      && !/(?:修改|改写|更新|生成|修订|补写|改成|应用)/.test(withoutNegations));
  if (readOnlyReview) return false;
  // A revision must point at an existing base draft (explicit artifact id, 基础稿,
  // or "这份/当前草稿"); a generic "简历优化草稿" request stays the optimize path.
  const anchoredDraft = /draft_artifact_base_cv_[a-z0-9]+|(?:基础|通用)(?:简历|cv)(?:草稿|初稿|稿)?|基础(?:稿|草稿|初稿)/i.test(text);
  const mentionsDraft = anchoredDraft || /(?:这份|该|当前|刚才的|上面的)\s*草稿/i.test(text);
  if (!mentionsDraft) return false;
  const namesSection = /(?:个人概述|summary|教育(?:背景|经历)?|education|工作经历|experience|项目(?:经验|经历)?|projects?|技能|skills?|段落|板块)/i.test(text);
  const revisionAction = /(?:改|修改|调整|补充|纠正|修正|替换|润色|重写|优化|换成|改为|改成|措辞|diff|差异|对比)/i.test(text);
  const asksForNewDraft = /(?:生成|创建|做|写|整理出?)(?:一|这|那|份|个|第一份|一份)?[^。；;\n]{0,12}(?:草稿|初稿)/i.test(text);
  // A message that names the saved base draft/artifact and specific sections is a
  // revision even when it says "生成一份草稿"; only the generic draft request is
  // kept out of this path.
  return namesSection && revisionAction && (!asksForNewDraft || anchoredDraft);
}

export function isBaseResumeDiagnosisRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  // A JD evaluation turn may mention the formal CV version ("basecv_...");
  // it is not a diagnosis of a saved base draft.
  if (/(?:评估|分析).{0,12}(?:JD|jd|职位描述|岗位描述)/.test(text)) return false;
  if (isBaseResumeDraftRevisionRequest(text)) return false;
  // A read-only full diff of a saved draft is a review question, not a diagnosis.
  if (/(?:只读|不修改|不要修改|不写入|不要写入)/.test(text) && /diff|改前|改后|差异|对比/i.test(text)) return false;
  if (/(?:不要|不用|无需|先别|别).{0,8}(?:诊断|检查|评估|审阅|分析).{0,10}(?:简历|cv|草稿|基础稿)/i.test(text)) return false;
  const mentionsBaseDraft = /(?:基础|通用)(?:简历|cv)(?:草稿|初稿|稿)?|(?:第一份|零起点)?base\s*(?:cv|resume)|基础(?:稿|草稿|初稿)/i.test(text);
  const diagnosisAction = /(?:诊断|检查|评估|审阅|体检|结构|叙事|缺项|ATS|解析性|可解析|排版)/i.test(text);
  // Asking for a new draft ("生成/给…草稿") stays a draft request even when the
  // sentence also mentions reviewing the existing base draft.
  const asksForNewDraft = /(?:生成|创建|做|写|整理出?|给(?:我)?)(?:一|这|那|份|个|第一份|一份)?[^。；;\n]{0,12}(?:草稿|初稿)/i.test(text);
  return mentionsBaseDraft && diagnosisAction && !asksForNewDraft && !hasResumeWriteIntent(text);
}

export function isZeroStartResumeRequest(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (/^(?:不要|不用|无需|先别).{0,8}(?:建|做|写|生成|创建)/.test(text)) return false;
  return /(?:第一份|零起点|从零开始|没有旧\s*(?:cv|简历)|没有(?:目标)?\s*jd).{0,24}(?:简历|cv)/i.test(text)
    || /(?:整理|生成|创建|做|采集|收集|开始).{0,12}(?:第一份|基础|通用|零起点)?(?:简历|cv)/i.test(text);
}

export function isResumeIntakeAnswer(content: string): boolean {
  return /(?:手机号|邮箱|现居|居住城市|求职意向|毕业|学历|工作经历|项目|技能|工单|周报|访谈|SQL|Excel|Python|React|Power Query)/i.test(content)
    && !/(?:读取|查看|评估|诊断|优化|修改|改写|生成|导出|下载).{0,12}(?:简历|cv)/i.test(content)
    && !/(?:修改|改写|优化|调整|删除|替换|改成|改为).{0,12}(?:简历|技能|项目|工作经历|板块)|(?:简历|技能|项目|工作经历|板块).{0,12}(?:修改|改写|优化|调整|删除|替换|改成|改为)/.test(content);
}

export function isATSCheckRequest(content: string): boolean {
  const text = content.trim();
  return /check_ats_compatibility|\bATS\b/i.test(text)
    && /检查|兼容|风险|覆盖|筛/.test(text)
    && /只读|不修改|不要修改|不改|不写入|不要写入/.test(text);
}

export function isInterviewSessionStartRequest(content: string): boolean {
  const text = content.trim();
  if (/(?:不要|别|禁止|取消|停止).{0,8}(?:开始|启动|进入).{0,12}(?:模拟|面试)/i.test(text)) return false;
  return /(?:开始|启动|进入).{0,30}(?:模拟面试|完整模拟)/i.test(text)
    || /(?:模拟面试|完整模拟).{0,12}(?:开始|启动)/i.test(text);
}

export function isExternalInterviewFeedbackRequest(content: string): boolean {
  const text = content.trim();
  return /(?:外部合成|合成外部|HR-\d+).{0,24}(?:面试)?反馈|外部(?:面试)?反馈原文/i.test(text)
    && /(?:APP-[AB]|申请|首轮|复面)/i.test(text)
    && !isInterviewSessionStartRequest(text);
}

export function inferRequestedTaskFromText(content: string): AgentTaskType | null {
  const text = content.trim();
  if (!text) return null;
  // "不用匹配 JD" excludes the JD from this request; it must not make a
  // resume diagnosis look like a JD evaluation.
  const jdScopeText = text.replace(/(?:不用|无需|不需要|不必|别|不(?:要)?)\s*(?:去)?\s*(?:匹配|评估|分析|对照|结合|看|用|管)?\s*(?:JD|jd)/g, " ");
  // A read-only ATS check is a resume read that must reach check_ats_compatibility,
  // not a diagnosis contract that hides the tool.
  if (isATSCheckRequest(text)) return "resume_query";
  // A read-only full diff review of a saved draft is a resume read, not a
  // diagnosis or a new revision.
  if (/(?:只读|不修改|不要修改|不写入|不要写入)/.test(text) && /diff|改前|改后/i.test(text)
    && /基础稿|draft_artifact_base_cv_|basecv_/i.test(text)) return "resume_query";
  // LF-14 read-back: "读回画像里的目标/底线/技能" is a profile read, not a
  // profile write or a resume query.
  if (isProfileFieldReadbackRequest(text)) return "career_positioning_guidance";
  // LF-17 base draft generation is a write-to-draft task; LF-15 collection stays read-only.
  // LF-18 diagnoses the saved base draft read-only, even when the text mentions "没有JD".
  // Gap analysis over a saved report is advisory chat grounded in that report.
  if (/(?:报告编号|报告\s*#?\d+|JD\s*ID|JD-[AB])/i.test(text) && /(?:差距|补强|缺口|缺项|放弃条件)/.test(text)) return "general_chat";
  // LF-29: pasting a full JD for saving is a jd_evaluation intake turn, not a
  // discovery search (the word "岗位" alone must not trigger job_search).
  if (isJDPasteSaveRequest(text)) return "jd_evaluation";
  // An explicit "评估/分析 JD" request outranks resume diagnosis even when it
  // also mentions the CV version.
  if (/(?:评估|分析).{0,12}(?:JD|jd|职位描述|岗位描述)/.test(jdScopeText)) return "jd_evaluation";
  // LF-27: editing discovery criteria (e.g. only the city) stays job_search and
  // must re-show a fresh confirmation card before any scan.
  if (isJobDiscoveryCriteriaEditRequest(text)) return "job_search";
  // LF-19 locally revises the base draft without applying it; LF-20 applies an
  // explicitly approved version to the formal CV.
  if (isBaseResumeDraftApplyRequest(text)) return "resume_edit";
  if (isBaseResumeDraftRevisionRequest(text)) return "resume_edit";
  if (isBaseResumeDraftRequest(text)) return "resume_edit";
  if (isBaseResumeDiagnosisRequest(text)) return "resume_diagnosis";
  if (isZeroStartResumeRequest(text)) return "resume_query";
  if (inferJDResumeMatchingDirective(text) !== undefined
    && /(?:\bjd\b|job description|匹配|对照|结合|比较|不是我求职|不是我应聘|我不求职)/i.test(text)
    && !/(?:评估|分析|诊断).{0,8}(?:简历|履历|CV|resume)/i.test(text)) {
    return "jd_evaluation";
  }
  const resumeMentionIndex = text.search(/简历|履历|\bcv\b|\bresume\b/i);
  const jdMentionIndex = text.search(/\bjd\b|职位|岗位|招聘|job description/i);
  const resumeDiagnosisIntent = resumeMentionIndex >= 0
    && (jdMentionIndex < 0 || resumeMentionIndex < jdMentionIndex)
    && /(评估|分析|诊断|评价|测评|检查|审阅|看看|看下|看一下|给.*建议|提.*建议)/i.test(text)
    && !hasResumeWriteIntent(text);
  if (
    (/(换一批|再来一批|下一批|岗位发现|职位搜索|找岗位|找职位|搜岗位|搜职位|搜索岗位|搜索职位|扫一批\s*JD|扫描\s*JD)/i.test(text)
      || /(找|搜|搜索|推荐|发现|扫描|扫).{0,16}(岗位|职位|工作|JD|jd|招聘|机会)/i.test(text))
    && !/(评估|分析|看看|看下|评价|打分|匹配).{0,16}(JD|jd|职位|岗位|招聘|这个)/i.test(text)
  ) return "job_search";
  if (/(评估|分析|看看|看下).{0,16}(offer|录用|薪资|合同|待遇)|\boffer\b/i.test(text)) return "offer_evaluation";
  if (resumeDiagnosisIntent) return "resume_diagnosis";
  const mentionsAnalysisRole = /(?:数据|运营|商业|用户|财务|业务)分析(?:岗位|方向|专员|师)/.test(text);
  if (/(评估|分析|看看|看下).{0,16}(JD|jd|职位|岗位|招聘|job description)|\bjd\b/i.test(jdScopeText)
    && !mentionsAnalysisRole) return "jd_evaluation";
  if (isExternalInterviewFeedbackRequest(text)) return "general_chat";
  if (/(模拟|练习|准备|继续).{0,10}(面试)/.test(text)) return "interview_coaching";
  if (/(导出|下载).{0,16}(报告|PDF|文件|简历|履历|resume|cv)|(报告|PDF|文件|简历|履历|resume|cv).{0,16}(导出|下载)/i.test(text)) return "file_export";
  if (hasReferenceResumeSaveIntent(text)) {
    return "reference_resume_save";
  }
  if (hasProfileWriteIntent(text)) {
    return "profile_update";
  }
  if (hasResumeSectionWorkIntent(text)) return "resume_edit";
  if (hasResumeQueryIntent(text)) return "resume_query";
  if (hasResumeWriteIntent(text)) return "resume_edit";
  if (/(自我定位|职业方向|方向探索|找方向|迷茫)/.test(text)) return "career_positioning_guidance";
  return null;
}

export function isAmbiguousGuidedFollowUp(content: string): boolean {
  const text = content.trim();
  if (!text) return true;
  if (text.length <= 24 && /^(好|好的|可以|继续|下一题|不知道|我不知道|那你给|你给|嗯|对|不对|是|不是|1|2|3|4|5|[A-Da-d])[。.!！\s]*$/.test(text)) {
    return true;
  }
  return text.length <= 80 && /^(\d+[\.\、])/.test(text);
}

export function inferTaskFromImageClarificationReply(
  content: string,
  activeTask?: GuidedSessionState | null,
): AgentTaskType | null {
  if (!isGuidedSessionActive(activeTask)) return null;
  if (activeTask.source !== "image_clarification" && activeTask.imageRoute !== "clarify_intent") return null;
  const text = content.trim();
  if (!text) return null;
  const wantsEvaluation = /(评估|分析|看看|看下|评价|测评|匹配|投不投|要不要投|算分)/i.test(text);
  const wantsResumeSave = /(保存|导入|写入|同步|存到).{0,12}(简历|画像|优秀简历|参考简历)?/i.test(text);
  if (!wantsEvaluation && !wantsResumeSave) return null;

  if (activeTask.documentType === "jd") return "jd_evaluation";
  if (activeTask.documentType === "offer") return "offer_evaluation";
  if (activeTask.documentType === "resume") {
    return wantsResumeSave ? "resume_edit" : "resume_diagnosis";
  }
  return null;
}

const GUIDED_SWITCH_REQUEST_PATTERNS: Partial<Record<AgentTaskType, RegExp>> = {
  job_search: /(?:帮我|请|想要|我想|我要|开始|先|直接|给我|改为|改成).{0,10}(?:找|搜|搜索|扫描|推荐|发现|换一批|再来一批).{0,12}(?:岗位|职位|工作|JD|jd|招聘)|^(?:找|搜|搜索|扫描|推荐|发现|换一批|再来一批).{0,12}(?:岗位|职位|JD|jd|招聘)/i,
  jd_evaluation: /(?:帮我|请|想要|我想|我要|现在|先|直接|改为|改成).{0,10}(?:评估|分析|看看|看下|评价|打分|审阅).{0,12}(?:JD|jd|职位|岗位|招聘|job description)|^(?:评估|分析|看看|看下|评价|打分|审阅).{0,12}(?:JD|jd|职位|岗位|招聘|job description)/i,
  offer_evaluation: /(?:帮我|请|想要|我想|我要|现在|先|直接|改为|改成).{0,10}(?:评估|分析|看看|看下|比较|评价|判断).{0,12}(?:offer|录用|薪资|合同|待遇)|\boffer\b.{0,10}(?:评估|分析|比较|看看)/i,
  resume_diagnosis: /(?:帮我|请|想要|我想|我要|现在|先|直接|改为|改成).{0,10}(?:评估|分析|诊断|评价|测评|检查|审阅).{0,12}(?:简历|履历|resume|cv|基础稿|基础草稿|基础简历草稿)|(?:简历|履历|resume|cv|基础稿|基础草稿).{0,10}(?:评估|诊断|分析|打分|检查)/i,
  resume_query: /(?:读取|读一下|打开|展示|看一下|看看|查看|查询|给我看).{0,12}(?:简历|履历|resume|cv)|(?:简历|履历|resume|cv).{0,12}(?:是什么|写了什么|长什么样|有哪些|在哪里|如何查看|怎么查看)|(?:第一份|零起点|从零开始|没有旧\s*(?:cv|简历)).{0,24}(?:简历|cv)/i,
  resume_edit: /(?:帮我|请|想要|我想|我要|现在|先|直接|改为|改成).{0,10}(?:优化|修改|改写|润色|重写|生成|创建|做).{0,16}(?:简历|履历|工作经历|项目经验|技能|个人概述|教育背景|提案|草稿)|^(?:优化|修改|改写|润色|重写|生成|创建|做).{0,16}(?:简历|履历|工作经历|项目经验|技能|个人概述|教育背景|提案|草稿)|(?:第一份|零起点|从零开始|没有旧\s*(?:cv|简历)).{0,24}(?:简历|cv)/i,
  profile_update: /(?:帮我|请|想要|我想|我要|现在|先|直接|改为|改成).{0,10}(?:更新|保存|写入|记录|提取|完善).{0,12}(?:画像|profile)/i,
  interview_coaching: /(?:开始|继续|进入|进行|帮我|请|改为|改成).{0,10}(?:模拟面试|模拟|面试练习|练习面试)|(?:模拟|练习|准备).{0,8}(?:面试)/i,
  career_positioning_guidance: /(?:开始|继续|进行|做|帮我|请|改为|改成).{0,10}(?:自我定位|职业定位|定位引导|方向探索|职业方向)/i,
  file_export: /(?:帮我|请|现在|先|直接|改为|改成).{0,8}(?:导出|下载|生成).{0,16}(?:报告|PDF|文件|简历|履历)|^(?:导出|下载).{0,16}(?:报告|PDF|文件|简历|履历)/i,
  reference_resume_save: /(?:保存|沉淀|加入|存到).{0,16}(?:参考|优秀|标杆|样例|范例).{0,8}(?:简历|履历)/i,
};

/** A keyword mention inside an answer is not a switch request; require imperative task phrasing. */
export function isGuidedTaskSwitchRequest(content: string, requestedTaskType: AgentTaskType | null): boolean {
  if (!requestedTaskType) return false;
  if (isConfirmedGuidedTaskSwitch(content)) return true;
  const pattern = GUIDED_SWITCH_REQUEST_PATTERNS[requestedTaskType];
  return pattern ? pattern.test(content.trim()) : false;
}

export function getGuidedSwitchDecision(input: {
  content: string;
  activeTask?: GuidedSessionState | null;
  requestedTaskType?: AgentTaskType | null;
}): {
  shouldAskConfirmation: boolean;
  requestedTaskType: AgentTaskType | null;
  clarificationQuestion?: string;
  reason?: string;
} {
  const activeTask = input.activeTask;
  if (!isGuidedSessionActive(activeTask)) {
    return { shouldAskConfirmation: false, requestedTaskType: input.requestedTaskType || null };
  }
  const requestedTaskType = input.requestedTaskType || inferRequestedTaskFromText(input.content);
  if (!requestedTaskType || requestedTaskType === activeTask.taskType || isAmbiguousGuidedFollowUp(input.content)) {
    return { shouldAskConfirmation: false, requestedTaskType };
  }
  // The documented positioning acceptance phrase contains 「画像更新」 but confirms the current
  // artifact — it must never be read as a switch request to profile_update.
  if (activeTask.taskType === "career_positioning_guidance"
    && (isCareerPositioningConfirmation(input.content) || isCareerPositioningReset(input.content))) {
    return { shouldAskConfirmation: false, requestedTaskType: null };
  }
  if (isConfirmedGuidedTaskSwitch(input.content)) {
    return { shouldAskConfirmation: false, requestedTaskType };
  }
  if (!isGuidedTaskSwitchRequest(input.content, requestedTaskType)) {
    return { shouldAskConfirmation: false, requestedTaskType: null };
  }
  return {
    shouldAskConfirmation: true,
    requestedTaskType,
    clarificationQuestion: `你现在还在「${taskLabelZh(activeTask.taskType)}」流程中。要暂停它并切换到「${taskLabelZh(requestedTaskType)}」吗？请回复“确认切换到${taskLabelZh(requestedTaskType)}”或“继续${taskLabelZh(activeTask.taskType)}”。`,
    reason: `active guided task ${activeTask.taskType} requires switch confirmation before ${requestedTaskType}`,
  };
}

function createGuidedTaskId(taskType: AgentTaskType): string {
  return `${taskType}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function defaultGuidedPhase(taskType: AgentTaskType): string {
  if (taskType === "career_positioning_guidance") return "career_direction_discovery";
  if (taskType === "interview_coaching") return "one_question_loop";
  if (taskType === "reference_resume_save") return "role_category_confirmation";
  if (taskType === "resume_edit") return "resume_optimization";
  if (taskType === "job_search") return "job_discovery_confirmation";
  return "active";
}

function defaultExpectedInput(taskType: AgentTaskType): string {
  if (taskType === "career_positioning_guidance") return "回答当前自我定位问题，或明确取消/切换任务";
  if (taskType === "interview_coaching") return "回答当前面试题、要求示范回答，或进入下一题";
  if (taskType === "reference_resume_save") return "确认优秀简历要保存到哪个岗位类别";
  if (taskType === "resume_edit") return "选择优化方案、确认创建修改提案，或说明要继续调整的地方";
  if (taskType === "job_search") return "确认岗位发现条件，或补充岗位关键词、城市和数量上限";
  return "继续当前任务";
}

function defaultExitConditions(taskType: AgentTaskType): string[] {
  if (taskType === "career_positioning_guidance") return ["用户确认定位卡并交接画像更新", "用户明确取消", "用户确认切换任务"];
  if (taskType === "interview_coaching") return ["用户要求结束面试", "面试复盘完成", "用户确认切换任务"];
  if (taskType === "reference_resume_save") return ["优秀简历保存并读回校验完成", "用户取消保存", "用户确认切换任务"];
  if (taskType === "resume_edit") return ["修改提案应用并读回校验完成", "用户取消修改", "用户确认切换任务"];
  if (taskType === "job_search") return ["岗位发现条件已确认", "scan 创建并读回校验完成", "用户取消岗位发现"];
  return ["任务完成", "用户取消", "用户确认切换任务"];
}
