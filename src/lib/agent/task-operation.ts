import type { AgentTaskType, ResumeEditMode } from "@/lib/agent/task-contract";
import type { IntentConstraints } from "@/lib/agent/intent-constraints";
import { requestsPendingRejectionCandidate, requestsExplicitMemoryRemember } from "@/lib/agent/pending-memory-intent";
import type { ImageIntakeResult } from "@/lib/agent/image-intake";
import { routeImageIntake } from "@/lib/agent/image-intake-router";

export type TaskOperation = "query" | "explain" | "prepare" | "draft" | "request" | "approve" | "execute";
export type TaskPhase = "respond" | "clarify" | "draft" | "await_approval" | "execute";
export type TaskWriteDomain = "resume" | "resume_proposal" | "profile" | "reference_resume" | "report" | "file" | "job_search" | "interview_session" | "memory_candidate" | "application";

export interface TaskOperationPlan {
  operation: TaskOperation;
  phase: TaskPhase;
  writeScope: TaskWriteDomain[];
}

const TASK_WRITE_DOMAINS: Record<AgentTaskType, TaskWriteDomain[]> = {
  general_chat: [], career_positioning_guidance: [], resume_query: [], resume_diagnosis: [],
  resume_edit: ["resume_proposal", "resume"], jd_evaluation: ["report"], offer_evaluation: ["report"],
  interview_coaching: ["interview_session"], profile_update: ["profile"],
  reference_resume_save: ["reference_resume"], file_export: ["file"], job_search: ["job_search"], job_digest: [],
};

export function isTaskContinuation(text: string): boolean {
  return /^(?:继续|接着|下一步|然后呢|继续吧|continue|go on)[。.!！\s]*$/i.test(text.trim());
}

export function arithmeticResponse(text: string): string | null {
  const match = /^(?:请|帮我|只|仅|算|计算|更正为|改为|那|再算|一下|\s)*(\d+(?:\.\d+)?)\s*(?:×|\*|乘以?)\s*(\d+(?:\.\d+)?)(?:[\s，,。.?？]*(?:是多少|等于多少|等于|=|元|不保存任何数据|不保存|仅本会话|仅会话|不要保存|只回答|谢谢))*[。.!！?？\s]*$/.exec(text.trim());
  if (!match) return null;
  const product = Number(match[1]) * Number(match[2]);
  if (!Number.isFinite(product) || Math.abs(product) > Number.MAX_SAFE_INTEGER) return null;
  return `${match[1]} × ${match[2]} = ${Number(product.toPrecision(15))}`;
}

export function resolveTaskOperation(
  taskType: AgentTaskType,
  text: string,
  constraints: IntentConstraints,
  resumeEditMode?: ResumeEditMode,
): TaskOperationPlan {
  text = text.split(/(?:\bJD|\bOffer|岗位描述|简历原文|拒信原文)\s*[：:]/i)[0];
  if (requestsPendingRejectionCandidate(text) && constraints.writePolicy !== "forbidden") return { operation: "request", phase: "await_approval", writeScope: ["memory_candidate"] };
  // Ticket 22 F23: an explicit "请记住 X" routes to the memory-candidate channel (remember_fact),
  // not mine_profile mining; grant only memory_candidate scope.
  if (requestsExplicitMemoryRemember(text) && constraints.writePolicy !== "forbidden") return { operation: "request", phase: "await_approval", writeScope: ["memory_candidate"] };
  if (constraints.writePolicy === "allowed" && !/不要|不更新|只解释|如何|怎么/.test(text)
    && (
      /(?:投递|申请).{0,20}(?:状态更新|更新为|改为|标记为|设为|记为|改成|加入追踪)/.test(text)
      || /(?:加入|添加).{0,12}(?:投递|追踪)/.test(text)
      || /(?:标记|设|记|改).{0,8}(?:为|成).{0,8}(?:已投递|已回复|面试|offer|已拒绝|放弃)/i.test(text)
      || /(?:加|设置|创建|添加).{0,12}(?:跟进提醒|提醒)/.test(text)
    )) {
    return { operation: "execute", phase: "execute", writeScope: ["application"] };
  }
  if (/^(?:确认|批准|同意).{0,12}(?:应用|写入|执行)/.test(text) && constraints.writePolicy === "allowed") {
    return { operation: "approve", phase: "execute", writeScope: [...TASK_WRITE_DOMAINS[taskType]] };
  }
  const explicitWrite = constraints.writePolicy === "allowed" && text.split(/[，,。；;\n]/).some((clause) => (
    !/(?:不要|禁止|不允许|不保存|不用|不应用|别|do not|don't)/i.test(clause)
    && (!/解释|为什么|如何|怎么|功能|explain/i.test(clause)
      || /(?:并|然后|接着|同时)(?:且)?(?:请|帮我)?\s*(?:保存|写入|应用|导出|下载|创建扫描)/i.test(clause))
    && /(?:保存|写入|应用|导出|下载|创建扫描).{0,20}(?:报告|文件|PDF|画像|参考简历|简历|扫描)|(?:报告|文件|画像|简历).{0,12}(?:保存|写入|应用|导出)/i.test(clause)
  ));
  if (explicitWrite && TASK_WRITE_DOMAINS[taskType].length > 0) return { operation: "execute", phase: "execute", writeScope: [...TASK_WRITE_DOMAINS[taskType]] };
  if (taskType === "offer_evaluation" && /对比|比较|选哪个|哪份更|哪一个更/.test(text)) {
    return { operation: "query", phase: "respond", writeScope: [] };
  }
  const arithmetic = arithmeticResponse(text) !== null;
  const explanation = /解释|什么意思|为什么|怎么(?:用|操作|理解)|如何(?:使用|操作)|说明一下|explain|what does/i.test(text);
  const correction = /(?:改口|更正|纠正|说错|不是.{0,20}而是|改为|改成).{0,40}(?:仅本会话|仅会话|不保存|不要记|不写)|(?:仅本会话|仅会话).{0,40}(?:改为|改成|更正|纠正)/.test(text);
  const readOnly = constraints.writePolicy === "forbidden" || /只读|仅(?:分析|查看|查询|提取)|只(?:分析|查看|查询|提取)|read.only/i.test(text);
  if (arithmetic || explanation || correction) return { operation: "explain", phase: "respond", writeScope: [] };
  if (taskType === "resume_edit" && resumeEditMode === "draft_only") return { operation: "draft", phase: "draft", writeScope: [] };
  if (/先.{0,8}(?:准备|梳理)|准备一下|如何准备|prepare/i.test(text)) return { operation: "prepare", phase: "respond", writeScope: [] };
  if (readOnly) return { operation: "query", phase: "respond", writeScope: [] };
  if (taskType === "resume_edit" && resumeEditMode !== "apply") return { operation: "request", phase: "await_approval", writeScope: ["resume_proposal", "resume"] };
  if (/草稿|起草|draft/i.test(text)) return { operation: "draft", phase: "draft", writeScope: [] };
  const writeScope = [...TASK_WRITE_DOMAINS[taskType]];
  return { operation: writeScope.length ? "execute" : "query", phase: writeScope.length ? "execute" : "respond", writeScope };
}

export function isConversationalOperation(plan: TaskOperationPlan): boolean {
  return plan.writeScope.length === 0 && ["query", "explain", "prepare", "draft"].includes(plan.operation);
}

export function operationNeedsSource(taskType: AgentTaskType, operation: TaskOperation, target = ""): boolean {
  if (operation === "explain") return /(?:这个|这份|该|刚才|上一个|之前|this|that).{0,12}(?:JD|Offer|报告|简历)|(?:报告|report)\s*\d/i.test(target);
  return operation !== "prepare"
    && ["jd_evaluation", "offer_evaluation", "resume_query", "reference_resume_save", "file_export"].includes(taskType);
}

export function hasOperationSource(taskType: AgentTaskType, text: string): boolean {
  if (taskType === "jd_evaluation") return /(?:岗位职责|任职要求|工作职责|负责|要求)[：:\s\S]{12,}|\bJD\s*[：:][\s\S]{20,}/i.test(text);
  if (taskType === "offer_evaluation") return /(?:月薪|年薪|薪资|试用期|公积金|录用条件)\s*[：:]?\s*\d/i.test(text);
  if (["resume_query", "reference_resume_save"].includes(taskType)) return /(?:工作经历|项目经历|教育经历|experience|education)[\s\S]{12,}/i.test(text);
  return false;
}

export function operationAttachmentSource(taskType: AgentTaskType, intake: ImageIntakeResult): boolean {
  const expected = taskType === "jd_evaluation" ? "jd" : taskType === "offer_evaluation" ? "offer"
    : ["resume_query", "reference_resume_save"].includes(taskType) ? "resume" : null;
  if (expected === null || intake.documentType !== expected || !intake.extractedText.trim()) return false;
  const decision = routeImageIntake(expected === "resume" ? "诊断简历" : `分析${expected === "jd" ? "JD" : "Offer"}`, intake);
  return ["evaluate_jd", "evaluate_offer", "resume_diagnosis"].includes(decision.route);
}

export function operationSourceTool(taskType: AgentTaskType, name: string, payload: unknown): boolean {
  const tools: Partial<Record<AgentTaskType, string[]>> = {
    jd_evaluation: ["fetch_jd_content", "get_report_detail", "get_recent_jd_context", "analyze_jd_risks", "evaluate_jd"],
    offer_evaluation: ["read_offer_report", "compare_offers_deep"],
    resume_query: ["read_file"], reference_resume_save: ["get_reference_detail"],
    file_export: ["get_report_detail", "read_file"],
  };
  if (!tools[taskType]?.includes(name) || !payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const data = payload as Record<string, unknown>;
  if (name === "analyze_jd_risks" || name === "evaluate_jd") return false;
  if ([data.text, data.body, data.content, data.jdText, data.resumeText, data.raw_text, data.summary, data.report_markdown]
    .some((value) => typeof value === "string" && value.trim().length >= 20)) return true;
  return [data.sections, data.modules, data.blocks, data.sections_json, data.modules_json, data.blocks_json].some((value) => {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return false; }
    }
    return value && typeof value === "object" && Object.values(value).some((entry) => {
      const content = typeof entry === "string" ? entry : entry && typeof entry === "object" ? (entry as Record<string, unknown>).content : null;
      return typeof content === "string" && content.trim().length >= 20;
    });
  });
}
