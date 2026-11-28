/**
 * Server-side Agent ReAct Loop
 *
 * Runs inside /api/agent/run. Directly calls DeepSeek API (API key on server)
 * and executes tools via registry.execute() (no fetch proxy).
 *
 * Quality-gated loop logic ported from client-runner.ts.
 */
import type { LoopConfig, LoopState, SSEEvent, AgentPhase, ResultQuality } from "./types";
import { createHash } from "node:crypto";
import { DEFAULT_LOOP_CONFIG } from "./types";
import { isGarbledText } from "./text-quality";
import { executeTool, formatToolResult, getTool, registry } from "@/lib/agent/tools";
import { getAgentById } from "@/lib/agent/registry";
import type { ToolExecutionContext, ToolResult, ErrorCategory } from "@/lib/agent/tools/types";
import type { AgentDefinition } from "@/lib/agent/registry/types";
import { enforceToolPolicy, inferCompanyFromMessages, isToolAllowedInMode } from "./tool-policy";
import { isRestrictedContextReadScope } from "@/lib/agent/context-read-scope";
import { ModelGatewayError, getDefaultModelChain, parseToolCallStream, streamChat, type GatewayMessage } from "@/lib/ai/model-gateway";
import type { InterviewSessionState } from "@/types";
import type { InterviewRebindAction, InterviewRebindResolution } from "@/lib/agent/interview-rebind-policy";
import { inferCompletedCriteriaFromToolResult, type AgentTaskContract } from "@/lib/agent/task-contract";
import { createTaskProgramStopGuard } from "@/lib/agent/task-program";
import { enforceToolGovernance } from "@/lib/agent/tool-governance";
import { executeGovernedRuntimeTool } from "@/lib/agent/runtime/governed-tool-runtime";
import { extractDsmlToolCalls } from "@/lib/agent/loop/dsml-tool-calls";
import { AssistantOutputError, projectAssistantText } from "@/lib/agent/assistant-text-projection";
import { registerInternalFailureNotice } from "@/lib/agent/run-recovery-message";
import { compactConversation, contextInputBudgetTokens, estimateConversationTokens, estimateTextTokens } from "@/lib/agent/runtime/context-budget";
import { isBaseResumeDiagnosisRequest, isBaseResumeDraftApplyRequest, isBaseResumeDraftRevisionRequest } from "@/lib/agent/guided-session-state";
import type { RunAttachmentMaterial } from "@/lib/agent/runtime/run-attachment-material";
import { ResearchDelegationService, type ResearchDelegationContract } from "@/lib/agent/runtime/research-delegation";
import { getDurableAgentRuntime } from "@/lib/agent/runtime/runtime-factory";
import { withAgentCaptureContext } from "@/lib/server/agent-capture-scope";
import { formatOfferReportModelContext } from "@/lib/agent/offer-report-model-context";
import { requestedReminderCount } from "@/lib/agent/task-operation";

/* ── Context cap (per-tool) ── */
const DEFAULT_TOOL_CTX_CAP = 800;
function getLLMContext(result: ToolResult, toolName: string): string {
  let text = result.llmSummary ?? "";
  if (toolName === "read_offer_report" && result.success) {
    text = formatOfferReportModelContext(text, result.rawData ?? result.data);
  }
  if (!text) {
    const toolDef = getTool(toolName);
    if (toolDef?.formatResult) text = toolDef.formatResult(result);
  }
  const toolDef = getTool(toolName);
  const max = toolDef?.toolCtxCap ?? DEFAULT_TOOL_CTX_CAP;
  if (text.length <= max) return text;
  return text.slice(0, max) + "\n<!-- 结果已截断，完整数据仅展示在 UI 中 -->";
}

/* ── Quality check ── */

const GARBLED_RECOVERY_HINT =
  "内容编码异常（乱码），无法自动解析。请直接告知用户文档可能存在编码问题，" +
  "并引导用户：1) 直接粘贴简历文本内容 2) 将文档另存为 UTF-8 编码的 .txt 文件后重新上传 3) 发送截图";

function checkResultQuality(formatted: string): ResultQuality {
  const trimmed = formatted.trim();
  if (!trimmed || trimmed === "未找到相关结果" || trimmed === "搜索失败: 未找到相关结果") {
    return "empty";
  }
  // Detect obviously irrelevant Wikipedia results (e.g., TV dramas for company queries)
  const garbagePatterns = [
    /被惡魔附身/,
    /理想之城/,
    /電視劇/,
    /动漫/,
    /游戏/,
    /小说/,
    /連載/,
  ];
  if (garbagePatterns.some((p) => p.test(trimmed))) {
    return "irrelevant";
  }
  // Must be AFTER empty/irrelevant checks — garbled text is non-empty and non-entertainment
  if (isGarbledText(trimmed)) {
    return "garbled";
  }
  return "good";
}

/* ── Error category dispatch (modeled after OpenAI Assistants + LangChain) ── */

const ERROR_CATEGORY_ACTIONS: Record<ErrorCategory, { autoRetry: boolean; degradeToUser: boolean }> = {
  ok:              { autoRetry: false, degradeToUser: false },
  transient:       { autoRetry: true,  degradeToUser: false },
  permanent:       { autoRetry: false, degradeToUser: true  },
  need_user_input: { autoRetry: false, degradeToUser: true  },
  policy_denied:   { autoRetry: false, degradeToUser: false },
};

function resolveErrorCategory(result: ToolResult): ErrorCategory {
  if (result.errorCategory) return result.errorCategory;
  return result.success ? "ok" : "permanent";
}

function inferDecodeTextFromMessages(messages: DeepSeekMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    const text = msg.content?.trim();
    if (!text || text.startsWith("<!--")) continue;
    return text.length > 4000 ? text.slice(0, 4000) : text;
  }
  return null;
}

function latestUserText(messages: DeepSeekMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    const text = msg.content?.trim();
    if (text && !text.startsWith("<!--")) return text;
  }
  return "";
}

export function inferJdIdFromMessages(messages: DeepSeekMessage[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== "user") continue;
    const content = message.content.trim();
    if (!content || content.startsWith("<!--") || content.startsWith("[TOOL_")) continue;
    const match = content.match(/\bjd\s*(?:id|_id)\s*[=:：]?\s*(\d+)/i);
    const jdId = Number(match?.[1]);
    return Number.isInteger(jdId) && jdId > 0 ? jdId : undefined;
  }
  return undefined;
}

function inferJobDiscoveryParams(text: string): Record<string, unknown> {
  const location = text.match(/北京|上海|深圳|广州|杭州|成都|南京|苏州|武汉|远程/i)?.[0];
  const countMatch = text.match(/(\d{1,3})\s*(?:个|条|份|家|职位|岗位)/i);
  const titleMatch = text.match(/(?:AI|AIGC|Agent|大模型|数据|增长|商业|用户|平台|B端|C端)?\s*(?:产品|运营|开发|测试|算法|销售|市场|设计)?\s*(?:经理|负责人|工程师)/i);
  return {
    query: text,
    ...(titleMatch?.[0]?.trim() ? { titleKeywords: [titleMatch[0].trim()] } : { query: text }),
    ...(location ? { location } : {}),
    ...(countMatch ? { maxResults: Number(countMatch[1]) } : {}),
    confirmed: false,
  };
}

export function buildRequiredOfferComparisonToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "offer_evaluation" || !/compare_offers_deep|深度比较/i.test(input.userText)) return null;
  if (input.successfulTools.has("compare_offers_deep")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("compare_offers_deep")) return null;
  const ids = input.userText.match(/\bofferIds\s*[=:：]\s*\[?\s*(\d+)\s*[,，]\s*(\d+)/i);
  if (!ids) return null;
  return { id: `forced-compare-offers-${Date.now()}`, name: "compare_offers_deep", arguments: JSON.stringify({ offerIds: [Number(ids[1]), Number(ids[2])] }) };
}

function extractOfferReportId(text: string): number | null {
  const match = text.match(/\bofferReportId\s*[=:：]\s*(\d+)/i)
    || text.match(/(?:Offer|录用|谈薪)\s*报告\s*#?\s*(\d+)/i);
  const value = Number(match?.[1]);
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function buildRequiredOfferHRQuestionListToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  const savedReportReadOnly = input.contract?.taskType === "general_chat"
    && input.contract.routing?.contractPolicy === "read_only";
  if (input.contract?.taskType !== "offer_evaluation" && !savedReportReadOnly) return null;
  if (!/generate_offer_hr_question_list/i.test(input.userText)) return null;
  if (input.successfulTools.has("generate_offer_hr_question_list")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("generate_offer_hr_question_list")) return null;
  const reportId = extractOfferReportId(input.userText);
  if (!reportId) return null;
  return { id: `forced-offer-hr-questions-${Date.now()}`, name: "generate_offer_hr_question_list", arguments: JSON.stringify({ offerReportId: Number(reportId) }) };
}

export function buildRequiredOfferNegotiationStrategyToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  const savedReportReadOnly = input.contract?.taskType === "general_chat"
    && input.contract.routing?.contractPolicy === "read_only";
  if (input.contract?.taskType !== "offer_evaluation" && !savedReportReadOnly) return null;
  if (!/generate_offer_negotiation_strategy/i.test(input.userText)) return null;
  if (input.successfulTools.has("generate_offer_negotiation_strategy")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("generate_offer_negotiation_strategy")) return null;
  const reportId = extractOfferReportId(input.userText);
  if (!reportId) return null;
  return { id: `forced-offer-negotiation-${Date.now()}`, name: "generate_offer_negotiation_strategy", arguments: JSON.stringify({ offerReportId: Number(reportId) }) };
}

export function buildRequiredOfferResearchToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "offer_evaluation") return null;
  if (!/(?:delegate_research|委托|委派)/i.test(input.userText) || !/(?:必须|授权|required)/i.test(input.userText)) return null;
  if (input.successfulTools.has("delegate_research")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("delegate_research")) return null;
  const goal = input.userText.split(/[。！？；;\n]/).map((segment) => segment.trim())
    .find((segment) => /(?:委托|委派|专家)/i.test(segment) && segment.length >= 4 && segment.length <= 500)
    || input.userText.slice(0, 500);
  return {
    id: `forced-offer-research-${Date.now()}`,
    name: "delegate_research",
    arguments: JSON.stringify({ goal, target_agent_id: "evaluate", dependency: "required" }),
  };
}

export function buildRequiredInterviewResearchToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  completedResearchAgents?: ReadonlySet<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "interview_coaching") return null;
  if (!/(?:备战|准备)/i.test(input.userText) || !/(?:委派|委托|delegate_research|专家)/i.test(input.userText)
    || !/(?:研究|核对|分析|调研)/i.test(input.userText) || /[?？]|什么是|什么意思|如何|怎么/i.test(input.userText)) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("delegate_research")) return null;
  const targets = [
    { id: "evaluate", pattern: /岗位(?:评估)?专家|evaluate/i },
    { id: "resume", pattern: /简历专家|resume/i },
  ].filter((target) => target.pattern.test(input.userText));
  const target = targets.find((entry) => !input.completedResearchAgents?.has(entry.id));
  if (!target) return null;
  const goal = input.userText.split(/[。！？；;\n]/).map((segment) => segment.trim())
    .find((segment) => target.pattern.test(segment) && /(?:研究|核对|分析|调研)/i.test(segment)
      && segment.length >= 4 && segment.length <= 500)
    || input.userText.slice(0, 500);
  return {
    id: `forced-interview-research-${target.id}-${Date.now()}`,
    name: "delegate_research",
    arguments: JSON.stringify({ goal, target_agent_id: target.id, dependency: "required" }),
  };
}

export function buildRequiredResumeResearchToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  completedResearchAgents?: ReadonlySet<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "resume_edit" || input.contract.resumeEditMode !== "draft_only") return null;
  if (!/(?:基础稿|草稿)/i.test(input.userText) || !/(?:委派|委托|delegate_research|岗位(?:评估)?专家)/i.test(input.userText)
    || !/(?:研究|核对|分析|调研|解释)/i.test(input.userText) || /[?？]|什么是|什么意思|如何|怎么/i.test(input.userText)) return null;
  if (input.completedResearchAgents?.has("evaluate")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("delegate_research")) return null;
  const goal = input.userText.split(/[。！？；;\n]/).map((segment) => segment.trim())
    .find((segment) => /(?:委派|委托|delegate_research|岗位(?:评估)?专家)/i.test(segment)
      && /(?:研究|核对|分析|调研|解释)/i.test(segment) && segment.length >= 4 && segment.length <= 500)
    || input.userText.slice(0, 500);
  return {
    id: `forced-resume-research-evaluate-${Date.now()}`,
    name: "delegate_research",
    arguments: JSON.stringify({ goal, target_agent_id: "evaluate", dependency: "required" }),
  };
}

export function buildRequiredOfferEvaluationToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "offer_evaluation" || input.contract.operation !== "execute") return null;
  if (!/(?:完整评估|重新评估|重跑报告|生成单 Offer 报告|生成独立单 Offer 报告|保存并生成.{0,12}报告)/i.test(input.userText)) return null;
  if (/apply_offer_correction|preview_offer_correction/i.test(input.userText)) return null;
  if (input.successfulTools.has("evaluate_offer")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("evaluate_offer")) return null;
  const offerId = input.userText.match(/\bofferId\s*[=:：]?\s*(\d+)/i)?.[1];
  const applicationId = input.userText.match(/\bapplicationId\s*[=:：]?\s*(\d+)/i)?.[1];
  const sourceLabel = input.userText.match(/\b[AB]-OFFER-v\d+\b/i)?.[0];
  if (!offerId && !(applicationId && sourceLabel)) return null;
  return {
    id: `forced-evaluate-offer-${Date.now()}`,
    name: "evaluate_offer",
    arguments: JSON.stringify({
      ...(offerId ? { offerId: Number(offerId) } : { offerText: input.userText }),
      ...(applicationId ? { applicationId: Number(applicationId) } : {}),
      ...(sourceLabel ? { sourceLabel } : {}),
    }),
  };
}

export function buildRequiredOfferCorrectionApplyToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "offer_evaluation") return null;
  if (!/\bapply_offer_correction\b/i.test(input.userText)) return null;
  if (input.successfulTools.has("apply_offer_correction")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("apply_offer_correction")) return null;
  const offerId = input.userText.match(/\bofferId\s*[=:：]?\s*(\d+)/i)?.[1];
  const sourceLabel = input.userText.match(/A-[A-Z-]+-v\d+/i)?.[0];
  const previewHash = input.userText.match(/\bpreviewHash\s*[=:：]\s*([a-f0-9]{64})\b/i)?.[1];
  const sourceText = input.userText.match(/sourceText[^“]{0,40}“([^”]+)”/)?.[1];
  if (!offerId || !sourceLabel || !previewHash || !sourceText) return null;
  return {
    id: `forced-apply-offer-correction-${Date.now()}`,
    name: "apply_offer_correction",
    arguments: JSON.stringify({ offerId: Number(offerId), sourceLabel, sourceText, previewHash, confirmed: true }),
  };
}

export function buildRequiredOfferCorrectionPreviewToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "offer_evaluation") return null;
  if (!/preview_offer_correction|预览/i.test(input.userText) || /apply_offer_correction|确认应用|应用这次/i.test(input.userText)) return null;
  if (input.successfulTools.has("preview_offer_correction")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("preview_offer_correction")) return null;
  const offerId = input.userText.match(/\bofferId\s*[=:：]?\s*(\d+)/i)?.[1];
  const sourceLabel = input.userText.match(/A-[A-Z-]+-v\d+/i)?.[0];
  if (!offerId || !sourceLabel) return null;
  return {
    id: `forced-preview-offer-correction-${Date.now()}`,
    name: "preview_offer_correction",
    arguments: JSON.stringify({ offerId: Number(offerId), sourceLabel, sourceText: input.userText }),
  };
}

export function buildRequiredOfferReportToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "offer_evaluation") return null;
  if (!["query", "explain"].includes(input.contract.operation || "")) return null;
  if (input.successfulTools.has("read_offer_report")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("read_offer_report")) return null;
  const reportId = extractOfferReportId(input.userText);
  if (!reportId || !Number.isInteger(Number(reportId)) || Number(reportId) <= 0) return null;
  return {
    id: `forced-read-offer-report-${Date.now()}`,
    name: "read_offer_report",
    arguments: JSON.stringify({ offerReportId: Number(reportId) }),
  };
}

export function buildRequiredJobDiscoveryToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "job_search") return null;
  if (input.successfulTools.has("scan_portals")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("scan_portals")) return null;
  return {
    id: `forced-job-discovery-confirmation-${Date.now()}`,
    name: "scan_portals",
    arguments: JSON.stringify(inferJobDiscoveryParams(input.userText)),
  };
}

function resolveLoopChain() {
  return getDefaultModelChain();
}

interface DeepSeekMessage {
  role: string;
  content: string;
  images?: string[];
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

const RESUME_DIAGNOSIS_DIRECTIVE = `
当前任务是只读简历诊断。优先分析本轮用户上传的简历截图或粘贴的简历原文，不要读取已保存的另一份简历，也不要调用修改、保存或导入工具。
没有 JD 时，直接评估简历内容、结构、ATS 可读性、成果证据缺口，并给出对应的具体改进建议。有用户提供的 JD 时，才额外分析岗位匹配。
评估本身不修改或保存简历。若截图文字无法辨认，不猜测内容；请用户在当前对话粘贴简历文字或重传清晰截图，收到文字后继续诊断。`;
const BASE_DRAFT_DIAGNOSIS_DIRECTIVE = `
当前任务是对用户已保存基础简历草稿的只读诊断。必须调用 read_base_resume_draft 读取草稿（默认最新一份），不要要求用户重新粘贴或上传；报告中写明 artifactId 与 baseVersion，并逐条引用板块原句。
只诊断结构、叙事、顺序、重复信息、缺项和通用 ATS 风险；没有 JD 时禁止给出任何岗位匹配率、匹配分或定向评分。只读，不调用任何写入工具，不修改正式简历。`;
const BASE_DRAFT_DIAGNOSIS_TOOLS = new Set(["read_base_resume_draft"]);
const RESUME_IMAGE_RETRY_MESSAGE = "这张简历截图暂时无法读清。请在当前对话粘贴简历文字，或重传清晰截图，我会继续评估。";

function isUnreadableResumeImageResponse(text: string): boolean {
  return /无法(?:识别|辨认|读取|读清|看清)|(?:看|读)不清|未能识别|图片.{0,12}无法.{0,12}(?:读取|识别|评估)/i.test(text);
}

function modelMessages(messages: DeepSeekMessage[], includeLatestImages: boolean): GatewayMessage[] {
  const latestUserIndex = includeLatestImages
    ? messages.findLastIndex((message) => message.role === "user" && !message.content.trim().startsWith("<!--"))
    : -1;
  return messages.map(({ images, ...message }, index) => {
    if (message.role === "tool") {
      return { role: "user", content: `已完成的工具记录，仅供参考：\n${message.content}` };
    }
    const imageUrls = index === latestUserIndex
      ? (images || []).filter((image) => image.startsWith("data:image/")).slice(0, 5)
      : [];
    if (imageUrls.length === 0) return message;
    return {
      ...message,
      content: [
        { type: "text" as const, text: message.content || "请评估这张简历截图。" },
        ...imageUrls.map((url) => ({ type: "image_url" as const, image_url: { url } })),
      ],
    };
  });
}

interface NativeToolCall {
  id: string;
  name: string;
  arguments: string;
}

/* ── Forced tool call builders (ported from the deleted client-runner) ──
 * Enforced product rule: a resume_edit run must produce a confirmable draft
 * before it may end. The remaining first-iteration forced calls from the
 * legacy loop land here as Task Program stages in M3. */

function inferResumeOptimizationSection(text: string): string {
  if (/个人概述|个人总结|简介|summary/i.test(text)) return "summary";
  if (/项目经验|项目经历|项目|projects?/i.test(text)) return "projects";
  if (/技能|技术栈|skills?/i.test(text)) return "skills";
  if (/教育背景|教育经历|学历|education/i.test(text)) return "education";
  return "experience";
}

export function buildRequiredResumeDraftToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "resume_edit") return null;
  const instruction = input.contract.target.trim() || input.userText.trim();
  if (!input.successfulTools.has("read_file")) return null;
  if ([
    "optimize_resume_section",
    "create_resume_edit_proposal",
    "apply_resume_edit_proposal",
    "save_resume_section",
  ].some((toolName) => input.successfulTools.has(toolName))) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("optimize_resume_section")) return null;

  return {
    id: `forced-optimize-resume-section-${Date.now()}`,
    name: "optimize_resume_section",
    arguments: JSON.stringify({
      section: inferResumeOptimizationSection(instruction),
      instruction,
      operation: "full",
      effort: 3,
    }),
  };
}

export function normalizeReadFileParams(input: {
  taskType?: AgentTaskContract["taskType"] | null;
  userText: string;
  params: Record<string, unknown>;
}): Record<string, unknown> {
  if (input.params.path && String(input.params.path).trim()) return input.params;
  if (input.params.file && String(input.params.file).trim()) {
    return { ...input.params, path: String(input.params.file).trim() };
  }
  const resumeTask = input.taskType === "resume_edit" || input.taskType === "resume_query";
  if (!resumeTask) return input.params;
  const mentionsCurrentResume = /我的简历|当前简历|这份简历|履历|\bresume\b|\bcv\b/i.test(input.userText);
  const mentionsReferenceResume = /参考简历|优秀简历|标杆简历|样例简历|reference\s+resume/i.test(input.userText);
  if (mentionsReferenceResume && !mentionsCurrentResume) return input.params;
  return { ...input.params, path: "我的简历" };
}

export interface ModelUsageReport {
  modelUsed: string;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens?: number;
  latencyMs: number;
}

async function callLLM(
  messages: DeepSeekMessage[],
  systemPrompt: string,
  tools?: Array<{ type: string; function: object }>,
  modelPreference?: string,
  includeLatestImages = false,
  signal?: AbortSignal,
  onUsage?: (report: ModelUsageReport) => void,
): Promise<{ text: string; toolCalls: NativeToolCall[] }> {
  const startedAt = Date.now();
  const result = await streamChat({
    messages: modelMessages(messages, includeLatestImages),
    systemPrompt,
    tools,
    stream: true,
    signal,
    preferredModel: modelPreference,
    chain: resolveLoopChain(),
  });
  const parsed = await parseToolCallStream(result.response, signal);
  if (onUsage && parsed.usage) {
    onUsage({
      modelUsed: result.modelUsed,
      promptTokens: parsed.usage.promptTokens,
      completionTokens: parsed.usage.completionTokens,
      ...(parsed.usage.reasoningTokens !== undefined ? { reasoningTokens: parsed.usage.reasoningTokens } : {}),
      latencyMs: Date.now() - startedAt,
    });
  }
  // finish_reason=length is partial content, not an error: keep the generated text.
  const dsml = extractDsmlToolCalls(parsed.text);
  const projection = projectAssistantText(parsed.text);
  if (projection.blockedSensitiveValue) throw new AssistantOutputError(registerInternalFailureNotice("模型回复包含敏感凭据，已阻止展示，请重试。"));
  if (dsml.invalid) throw new AssistantOutputError(registerInternalFailureNotice("模型返回的工具调用协议不完整，未执行操作，请重试。"));
  if (parsed.toolCalls.length === 0 && dsml.toolCalls.length === 0 && !projection.text.trim()) {
    throw new AssistantOutputError(registerInternalFailureNotice("模型未返回可展示的答案或有效工具调用，请重试。"));
  }
  return {
    text: dsml.text,
    toolCalls: parsed.toolCalls.length > 0 ? parsed.toolCalls : dsml.toolCalls,
  };
}

/* ── Agent Loop ── */

function estimateTokens(messages: { role: string; content: string }[]): number {
  return estimateConversationTokens(messages);
}

// Ticket 14 Q3: user-safe terminal copy for exhausted loop budgets. These are
// needs_input guidance (persistable), deliberately distinct from the internal
// failure prefixes so the transcript projection keeps them.
const LOOP_FAILURE_SAFE_REPLY = "这次任务暂时没能完成。请补充更具体的信息或换个方式描述需求，我会继续帮你处理。";
const LOOP_DENIAL_SAFE_REPLY = "当前操作超出了已授权的范围。请告诉我你希望如何继续，或补充必要的授权信息。";
export function resolvePastedJDEvaluationText(content: string): string {
  const text = content.trim();
  if (text.length < 50 || /^https?:\/\/\S+$/i.test(text)) return "";
  return text;
}

export async function* agentLoopServer(opts: {
  agent?: AgentDefinition;
  systemPrompt: string;
  messages: { role: string; content: string; images?: string[] }[];
  config?: LoopConfig;
  tools?: Array<{ type: string; function: object }>;
  signal?: AbortSignal;
  interviewState?: InterviewSessionState;
  interviewRebindAction?: InterviewRebindAction;
  interviewRebindResolution?: InterviewRebindResolution;
  taskContract?: AgentTaskContract | null;
  executionContext?: ToolExecutionContext;
  frozenToolCall?: { name: string; args: Record<string, unknown> };
  attachmentMaterial?: RunAttachmentMaterial | null;
  /** Spec 18: receives one report per model call (metadata only, no content). */
  onModelUsage?: (report: ModelUsageReport) => void;
}): AsyncGenerator<SSEEvent> {
  const { systemPrompt, messages, config = DEFAULT_LOOP_CONFIG, signal, interviewState, interviewRebindAction, taskContract, executionContext, onModelUsage } = opts;
  const maxIterations = config.maxIterations + (taskContract?.taskType === "resume_edit" && taskContract.resumeEditMode === "draft_only" ? 1 : 0);
  const maxContextTokens = contextInputBudgetTokens();
  const contextReadScope = executionContext?.contextReadScope || taskContract?.routing?.contextReadScope;
  if (
    taskContract?.taskType === "interview_coaching"
    && !isRestrictedContextReadScope(contextReadScope)
    && executionContext?.conversationId
    && !opts.frozenToolCall
  ) {
    const content = messages.findLast((message) => message.role === "user")?.content || "";
    const { continueDurableInterviewForAgent } = await import("@/lib/server/interview-analysis-service");
    const result = await withAgentCaptureContext(executionContext, () => continueDurableInterviewForAgent(executionContext.principal, {
      conversationId: executionContext.conversationId!, content,
      requestKey: executionContext.requestId || `${executionContext.runId}:interview-turn:${createHash("sha256").update(content).digest("hex")}`,
      materialAction: interviewRebindAction,
      materialResolution: opts.interviewRebindResolution,
    }, { signal }));
    if (result) {
      const text = result.message || [
        result.previousFeedback ? `反馈：${result.previousFeedback}` : "",
        result.summary || result.question || "",
      ].filter(Boolean).join("\n\n");
      if (result.evidence) yield { type: "interview_state_updated", ...result.evidence };
      yield { type: "text", content: text };
      yield { type: "done" };
      return;
    }
  }
  // M4: agent identity is mutable — transfer_to_agent hands responsibility to
  // another specialist mid-run (handoff swaps prompt context and tool table).
  let agent = opts.agent;
  let tools = opts.tools;
  let modelPreference = agent?.model;
  const contractToolAllowlist = taskContract?.routing?.allowedTools;
  let toolWhitelist = Array.isArray(contractToolAllowlist)
    ? [...contractToolAllowlist]
    : agent?.toolNames?.length ? agent.toolNames : undefined;
  // Least privilege: intersect the contract governance list with the caller's explicit
  // authorization so a handoff cannot widen the caller's grant (ticket 15).
  if (toolWhitelist && Array.isArray(executionContext?.allowlist) && executionContext!.allowlist.length > 0) {
    const callerAllowlist = executionContext!.allowlist;
    toolWhitelist = toolWhitelist.filter((name) => callerAllowlist.includes(name)
      || name === "transfer_to_agent" || name === "delegate_research");
  }
  const resumeDiagnosis = taskContract?.taskType === "resume_diagnosis";
  // LF-18: diagnosing a saved base draft needs exactly one read tool; every other
  // diagnosis turn keeps the tool-free pasted-text/screenshot path.
  const baseDraftDiagnosis = resumeDiagnosis && Boolean(taskContract?.target) && isBaseResumeDiagnosisRequest(String(taskContract?.target));
  const jdWithoutResume = taskContract?.taskType === "jd_evaluation" && taskContract.routing?.jdMatchResume === false;
  const blockedResumeTools = new Set(["read_file", "get_profile"]);
  let activeSystemPrompt = baseDraftDiagnosis
    ? `${systemPrompt}\n${BASE_DRAFT_DIAGNOSIS_DIRECTIVE}`
    : resumeDiagnosis
      ? `${systemPrompt}\n${RESUME_DIAGNOSIS_DIRECTIVE}`
      : jdWithoutResume
        ? `${systemPrompt}\n本轮 JD 分析按用户要求不匹配简历；不要读取简历、画像或长期个人记忆，也不要引用旧报告里的简历匹配结论。只分析当前 JD 本身。`
        : systemPrompt;
  if (resumeDiagnosis && !baseDraftDiagnosis) {
    tools = [];
  } else if (baseDraftDiagnosis) {
    tools = tools?.filter((tool) => BASE_DRAFT_DIAGNOSIS_TOOLS.has(String((tool.function as { name?: unknown }).name || "")));
    toolWhitelist = toolWhitelist?.filter((name) => BASE_DRAFT_DIAGNOSIS_TOOLS.has(name));
  } else if (taskContract?.taskType === "jd_evaluation") {
    tools = tools?.filter((tool) => !blockedResumeTools.has(String((tool.function as { name?: unknown }).name || "")));
    toolWhitelist = toolWhitelist?.filter((name) => !blockedResumeTools.has(name));
  }
  const latestUserMessage = messages.findLast((message) => message.role === "user" && !message.content.trim().startsWith("<!--"));
  const boundJD = taskContract?.taskType === "jd_evaluation" && opts.attachmentMaterial?.intake.documentType === "jd"
    ? opts.attachmentMaterial : null;
  const currentJDText = boundJD?.intake.extractedText.trim()
    || (taskContract?.taskType === "jd_evaluation" ? resolvePastedJDEvaluationText(latestUserMessage?.content || "") : "");
  const currentJDImages = taskContract?.taskType === "jd_evaluation"
    ? (boundJD?.images || latestUserMessage?.images || []).filter((image) => image.startsWith("data:image/")).slice(0, 5)
    : [];
  const prioritizeCurrentJDInput = (currentJDImages.length > 0 || currentJDText.length >= 50)
    && !messages.some((message) => message.content.includes("[VERIFIED_TOOL_FACT tool=evaluate_jd_full]"));
  const state: LoopState = {
    iteration: 0,
    consecutiveFailures: 0,
    contextSize: estimateConversationTokens(messages) + estimateTextTokens(activeSystemPrompt),
    phase: "understanding",
  };

  let ctx: DeepSeekMessage[] = messages.map((message) => ({
    role: message.role,
    content: message.content,
    images: message.images ? [...message.images] : undefined,
  }));
  if (resumeDiagnosis && opts.attachmentMaterial?.intake.documentType === "resume") {
    const latestUser = ctx.findLast((message) => message.role === "user" && !message.content.trim().startsWith("<!--"));
    if (latestUser) latestUser.images = [...opts.attachmentMaterial.images];
  }
  let autoRetryCount = 0;
  let policyDenialCount = 0;
  let forceTextOnly = false; // Set after degradeToUser: next LLM response is text-only, no tools
  const MAX_AUTO_RETRY = 2;
  const MAX_POLICY_DENIALS = 3;
  const intermediateSteps: { tool: string; params: string; category: ErrorCategory; summary: string }[] = [];
  const successfulTools = new Set<string>();
  const successfulResearchAgents = new Set<string>();
  const requiredReminderCount = requestedReminderCount(String(taskContract?.target || ""));
  let successfulReminderCount = 0;
  let lastSuccessSummary = "";
  const completedProgramCriteria = new Set<string>();
  let stopGuardNudged = false;
  let baseRevisionNudged = false;
  let baseApplyNudged = false;
  let frozenToolCall = opts.frozenToolCall;
  const positioningConfirmation = Boolean(executionContext?.workerId && opts.frozenToolCall?.name === "mine_profile"
    && opts.frozenToolCall.args.action === "complete");
  const latestUserHasImages = Boolean([...ctx].reverse().find((item) => item.role === "user")?.images?.length);

  while (state.iteration < maxIterations) {
    if (signal?.aborted) {
      yield { type: "done" };
      return;
    }
    state.iteration++;

    if (state.contextSize > maxContextTokens) {
      // Ticket 13 Q4: pin-aware, whole-turn compaction replaces the blind
      // slice(-15) so the contract, latest user turn and tool pair survive.
      ctx = compactConversation(ctx, { budgetTokens: maxContextTokens, calibration: 1 }).messages;
      state.contextSize = estimateConversationTokens(ctx);
    }

    const phase: AgentPhase = state.iteration === 1 ? "understanding" : "reflecting";
    if (state.phase !== "responding") {
      // 0.11.0-B: close the previous step and open the next one so the UI can
      // show honest progress (phase transitions + criteria counters).
      if (state.iteration > 1) {
        yield { type: "step.finished", step: state.phase, criteriaDone: completedProgramCriteria.size, criteriaTotal: taskContract?.successCriteria.length ?? 0 };
      }
      yield { type: "step.started", step: phase, criteriaDone: completedProgramCriteria.size, criteriaTotal: taskContract?.successCriteria.length ?? 0 };
    }
    state.phase = phase;
    yield { type: "phase", phase };

    // Call DeepSeek
    let thinkText: string;
    let toolCalls: NativeToolCall[];
    try {
      if (frozenToolCall) {
        thinkText = "";
        toolCalls = [{
          id: `approved-gate-${state.iteration}`,
          name: frozenToolCall.name,
          arguments: JSON.stringify(frozenToolCall.args),
        }];
        frozenToolCall = undefined;
      } else if (state.iteration === 1 && prioritizeCurrentJDInput) {
        thinkText = "";
        toolCalls = [{
          id: currentJDImages.length > 0 ? "current-jd-image" : "current-jd-text",
          name: "evaluate_jd_full",
          arguments: JSON.stringify(currentJDText ? { jd_text: currentJDText } : { images: currentJDImages }),
        }];
      } else {
        const resp = await callLLM(
          ctx,
          activeSystemPrompt,
          tools,
          modelPreference,
          resumeDiagnosis || currentJDImages.length > 0,
          signal,
          onModelUsage,
        );
        thinkText = resp.text;
        toolCalls = resp.toolCalls;
      }
    } catch (err) {
      if (signal?.aborted) {
        yield { type: "done" };
        return;
      }
      const message = err instanceof Error ? err.message : "未知错误";
      if (resumeDiagnosis && latestUserHasImages && /\b400\b/.test(message) && /invalid image|image.*(format|decode|invalid|unsupported)|图片.*(格式|无法解析|无效)/i.test(message)) {
        yield { type: "phase", phase: "responding" };
        yield { type: "text", content: RESUME_IMAGE_RETRY_MESSAGE };
        yield { type: "run_directive", directive: "wait_user", reason: "等待用户补充可读的简历文字或截图" };
        yield { type: "done" };
        return;
      }
      if (err instanceof AssistantOutputError || executionContext?.workerId && Number.isFinite(executionContext.fencingToken)) {
        yield { type: "error", message };
        yield { type: "done" };
        return;
      }
      yield { type: "phase", phase: "responding" };
      yield { type: "text", content: `AI 请求失败: ${message}` };
      yield { type: "done" };
      return;
    }

    // ── forceTextOnly guard: after permanent error, respond with text only, no tools ──
    if (forceTextOnly) {
      state.phase = "responding";
      yield { type: "phase", phase: "responding" };
      const responseText = thinkText.trim();
      if (responseText) {
        yield { type: "text", content: responseText };
      } else {
        yield { type: "text", content: "抱歉，操作未能完成。请换个方式提问或稍后重试。" };
      }
      ctx.push({ role: "assistant", content: thinkText });
      break;
    }

    if (toolCalls.length === 0) {
      if (requiredReminderCount > successfulReminderCount && toolWhitelist?.includes("create_reminder")) {
        ctx.push({ role: "user", content: `<!-- system:application-reminders-required -->本轮明确要求登记 ${requiredReminderCount} 个提醒，目前仅成功登记 ${successfulReminderCount} 个。请继续调用 create_reminder，逐个提交精确申请 ID、未来时间和提醒内容；全部读回成功前不要结束，也不要在文本中声称提醒已创建。` });
        state.contextSize = estimateTokens(ctx);
        continue;
      }
      const requiredComparisonCall = buildRequiredOfferComparisonToolCall({ contract: taskContract, userText: latestUserText(ctx), successfulTools, allowedTools: toolWhitelist });
      if (requiredComparisonCall) {
        toolCalls = [requiredComparisonCall];
        ctx.push({ role: "user", content: "<!-- system:offer-comparison-required -->当前是已授权 Offer 深度比较。模型没有发起比较，请先调用 compare_offers_deep；只读，不重评、不改状态。" });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredHRQuestionsCall = buildRequiredOfferHRQuestionListToolCall({ contract: taskContract, userText: latestUserText(ctx), successfulTools, allowedTools: toolWhitelist });
      if (requiredHRQuestionsCall) {
        toolCalls = [requiredHRQuestionsCall];
        ctx.push({ role: "user", content: "<!-- system:offer-hr-questions-required -->当前是已保存报告的 HR 核实清单。模型没有发起清单生成，请先调用 generate_offer_hr_question_list；不得声称已联系 HR。" });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredNegotiationCall = buildRequiredOfferNegotiationStrategyToolCall({ contract: taskContract, userText: latestUserText(ctx), successfulTools, allowedTools: toolWhitelist });
      if (requiredNegotiationCall) {
        toolCalls = [requiredNegotiationCall];
        ctx.push({ role: "user", content: "<!-- system:offer-negotiation-required -->当前是已保存报告的谈判策略。模型没有发起策略生成，请先调用 generate_offer_negotiation_strategy；不得把请求写成已确认条款或已发信。" });
        state.contextSize = estimateTokens(ctx);
      }
    }

    const requiredResumeResearchCall = buildRequiredResumeResearchToolCall({
      contract: taskContract,
      userText: latestUserText(ctx),
      completedResearchAgents: successfulResearchAgents,
      allowedTools: toolWhitelist,
    });
    if (requiredResumeResearchCall) {
      const resumeUserText = latestUserText(ctx);
      const applicationId = resumeUserText.match(/(?:APP-[A-Z]|applicationId|申请)\s*(?:id)?\s*[=:#]?\s*(\d+)/i)?.[1];
      if (applicationId && !successfulTools.has("get_application_context") && toolWhitelist?.includes("get_application_context")) {
        toolCalls = [{
          id: `forced-resume-context-${Date.now()}`,
          name: "get_application_context",
          arguments: JSON.stringify({ id: Number(applicationId) }),
        }];
        ctx.push({
          role: "user",
          content: "<!-- system:resume-context-required -->定向草稿前先锁定用户指定申请/JD/报告；不得猜最近岗位或串到其他申请。",
        });
      } else {
        toolCalls = [requiredResumeResearchCall];
        ctx.push({
          role: "user",
          content: "<!-- system:resume-research-required -->当前定向草稿已授权必需岗位评估研究。先调用 delegate_research(dependency=required)，再把真实 findings、来源和限制写入草稿修改理由。",
        });
      }
      state.contextSize = estimateTokens(ctx);
    }

    const requiredInterviewResearchCall = buildRequiredInterviewResearchToolCall({
      contract: taskContract,
      userText: latestUserText(ctx),
      completedResearchAgents: successfulResearchAgents,
      allowedTools: toolWhitelist,
    });
    if (requiredInterviewResearchCall) {
      const interviewUserText = latestUserText(ctx);
      const targetAgentId = String((JSON.parse(requiredInterviewResearchCall.arguments) as { target_agent_id?: string }).target_agent_id || "");
      const applicationId = interviewUserText.match(/(?:APP-[A-Z]|applicationId|申请)\s*(?:id)?\s*[=:#]?\s*(\d+)/i)?.[1];
      if (applicationId && !successfulTools.has("get_application_context") && toolWhitelist?.includes("get_application_context")) {
        toolCalls = [{
          id: `forced-interview-context-${Date.now()}`,
          name: "get_application_context",
          arguments: JSON.stringify({ id: Number(applicationId) }),
        }];
        ctx.push({
          role: "user",
          content: "<!-- system:interview-context-required -->专家研究前先锁定用户指定的申请/JD/投递快照；不得猜最近岗位或串到其他申请。",
        });
      } else if (targetAgentId === "resume" && !successfulTools.has("read_file") && !successfulTools.has("get_profile")
        && toolWhitelist?.includes("read_file")) {
        toolCalls = [{
          id: `forced-interview-resume-source-${Date.now()}`,
          name: "read_file",
          arguments: JSON.stringify({ path: "我的简历" }),
        }];
        ctx.push({
          role: "user",
          content: "<!-- system:interview-resume-source-required -->委派简历专家前先读取当前真实简历；不得猜测文件路径或使用未绑定材料。",
        });
      } else if (toolCalls.length === 0 || targetAgentId === "evaluate" || successfulTools.has("read_file") || successfulTools.has("get_profile")) {
        toolCalls = [requiredInterviewResearchCall];
        ctx.push({
          role: "user",
          content: "<!-- system:interview-research-required -->当前面试备战已授权必需专家研究。模型没有发起委派，请先调用 delegate_research(dependency=required)；每个指定专家都必须真实完成，不能用一个委派冒充多个专家。",
        });
      }
      state.contextSize = estimateTokens(ctx);
    }

    if (toolCalls.length === 0) {
      const requiredOfferResearchCall = buildRequiredOfferResearchToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredOfferResearchCall) {
        toolCalls = [requiredOfferResearchCall];
        ctx.push({
          role: "user",
          content: "<!-- system:offer-research-required -->当前 Offer 决策已授权必需专家研究。模型没有发起委派，请先调用 delegate_research(dependency=required)，再把真实 findings 纳入后续评估与回答。",
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredOfferEvaluationCall = buildRequiredOfferEvaluationToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredOfferEvaluationCall) {
        toolCalls = [requiredOfferEvaluationCall];
        ctx.push({
          role: "user",
          content: "<!-- system:offer-evaluation-required -->当前是完整 Offer 评估。模型没有发起评估，请先调用 evaluate_offer 生成并读回单份报告；不要只输出文字结论。",
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredCorrectionApplyCall = buildRequiredOfferCorrectionApplyToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredCorrectionApplyCall) {
        toolCalls = [requiredCorrectionApplyCall];
        ctx.push({
          role: "user",
          content: "<!-- system:offer-correction-apply-required -->当前是已确认的 Offer 更正。模型没有发起写入，请先调用 apply_offer_correction，并等待真实读回结果；不得仅凭用户确认文本声称已应用。",
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredCorrectionPreviewCall = buildRequiredOfferCorrectionPreviewToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredCorrectionPreviewCall) {
        toolCalls = [requiredCorrectionPreviewCall];
        ctx.push({
          role: "user",
          content: "<!-- system:offer-correction-preview-required -->当前是 Offer 更正的只读预览。模型没有发起预览，请先调用 preview_offer_correction，再解释返回的新旧字段、版本、来源 hash 与现金影响；不得调用写入工具。",
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredOfferReportCall = buildRequiredOfferReportToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredOfferReportCall) {
        toolCalls = [requiredOfferReportCall];
        ctx.push({
          role: "user",
          content: "<!-- system:offer-report-read-required -->当前是已保存 Offer 报告的只读解释。模型没有发起读取，请先调用 read_offer_report 读取指定报告，再基于完整工具结果回答；不要重新评估或要求用户重贴原文。",
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredJobDiscoveryCall = buildRequiredJobDiscoveryToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredJobDiscoveryCall) {
        toolCalls = [requiredJobDiscoveryCall];
        ctx.push({
          role: "user",
          content: "<!-- system:job-discovery-confirmation-required -->当前是岗位发现任务。模型没有发起确认卡，请先调用 scan_portals(confirmed=false) 展示条件确认卡；不要创建扫描任务，也不要声称已经开始扫描。",
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredDraftCall = buildRequiredResumeDraftToolCall({
        contract: taskContract,
        userText: latestUserText(ctx),
        successfulTools,
        allowedTools: toolWhitelist,
      });
      // LF-19: a base-draft revision must persist a new draft version; a text-only
      // diff is not a completed task. One nudge, then the normal stop path.
      const needsBaseDraftRevision = taskContract?.taskType === "resume_edit"
        && (taskContract.resumeEditMode === "draft_only" || taskContract.routing?.resumeEditMode === "draft_only")
        && Boolean(taskContract.target)
        && isBaseResumeDraftRevisionRequest(String(taskContract.target))
        && successfulTools.has("read_base_resume_draft")
        && !successfulTools.has("revise_base_resume_draft");
      if (needsBaseDraftRevision && !baseRevisionNudged) {
        baseRevisionNudged = true;
        ctx.push({
          role: "user",
          content: "<!-- system:base-draft-revision-required -->当前是基础草稿局部修订任务：请调用 revise_base_resume_draft，提交 sectionId、findText（草稿中的原句，逐字一致且在板块中唯一）与 replaceText（修订后的句子），生成新草稿版本后再结束。不要只输出文字 diff，也不要把修改写进正式简历。",
        });
        state.contextSize = estimateTokens(ctx);
        continue;
      }
      // LF-20: applying the approved base draft must persist the formal CV version
      // through the gated tool; a text-only confirmation is not a completed task.
      const needsBaseDraftApply = taskContract?.taskType === "resume_edit"
        && (taskContract.resumeEditMode === "apply" || taskContract.routing?.resumeEditMode === "apply")
        && Boolean(taskContract.target)
        && isBaseResumeDraftApplyRequest(String(taskContract.target))
        && successfulTools.has("read_base_resume_draft")
        && !successfulTools.has("apply_base_resume_draft");
      if (needsBaseDraftApply && !baseApplyNudged) {
        baseApplyNudged = true;
        ctx.push({
          role: "user",
          content: "<!-- system:base-draft-apply-required -->当前是把基础草稿保存为正式简历的批准轮：请调用 apply_base_resume_draft(artifactId, baseVersion) 应用用户当前看到的版本；该调用会进入用户确认门，批准后才会写入正式简历。不要只输出文字确认。",
        });
        state.contextSize = estimateTokens(ctx);
        continue;
      }
      // M3 stop-guard (ADR-0019): a deterministic Program may not end while any
      // success criterion is unmet. One nudge, then an explicit incomplete
      // response — the model never gets to claim success past this gate.
      const stopGuard = taskContract ? createTaskProgramStopGuard(taskContract) : null;
      const missingCriteria = stopGuard
        ? stopGuard.missingCriteria(completedProgramCriteria)
        : [];
      if (stopGuard && missingCriteria.length > 0 && !requiredDraftCall && !stopGuardNudged) {
        stopGuardNudged = true;
        ctx.push({ role: "user", content: stopGuard.nudgeMessage(missingCriteria) });
        state.contextSize = estimateTokens(ctx);
        continue;
      }
      if (stopGuard && missingCriteria.length > 0 && !requiredDraftCall) {
        state.phase = "responding";
        yield { type: "phase", phase: "responding" };
        yield { type: "text", content: stopGuard.incompleteResponse(missingCriteria) };
        ctx.push({ role: "assistant", content: stopGuard.incompleteResponse(missingCriteria) });
        break;
      }

      // Enforced product rule: a resume_edit run must produce a confirmable
      // draft before it may end.
      if (requiredDraftCall) {
        toolCalls = [requiredDraftCall];
        ctx.push({
          role: "user",
          content: "<!-- system:resume-draft-required -->当前是简历优化任务。已读取简历但尚未生成可确认草稿，请先生成优化方案，再等待用户选择；不要直接结束任务。",
        });
        state.contextSize = estimateTokens(ctx);
      } else {
        state.phase = "responding";
        yield { type: "phase", phase: "responding" };

        const responseText = thinkText.trim();
        if (resumeDiagnosis && latestUserHasImages && isUnreadableResumeImageResponse(responseText)) {
          yield { type: "text", content: RESUME_IMAGE_RETRY_MESSAGE };
          yield { type: "run_directive", directive: "wait_user", reason: "等待用户补充可读的简历文字或截图" };
          break;
        }
        if (responseText) {
          yield { type: "text", content: responseText };
        } else if (resumeDiagnosis) {
          yield { type: "error", message: "Resume diagnosis model returned an empty response" };
          yield { type: "done" };
          return;
        } else {
          yield { type: "text", content: "操作完成。" };
        }

        ctx.push({ role: "assistant", content: thinkText });
        break;
      }
    }

    // Execute tool calls
    for (const tc of toolCalls) {
      let params: Record<string, unknown>;
      try {
        params = JSON.parse(tc.arguments);
      } catch (parseError) {
        // Ticket 14 Q1: never silently drop a malformed call; feed the validation
        // error plus the parameter schema back so the model can correct it.
        const schema = getTool(tc.name)?.parameters || {};
        const reason = parseError instanceof Error ? parseError.message : "参数解析失败";
        const message = `工具 ${tc.name} 的参数不是合法 JSON：${reason}。请按参数 schema 重新生成调用。`;
        yield { type: "tool_error", name: tc.name, error: message, recoverable: true, category: "transient" };
        ctx.push({ role: "user", content: `<!-- tool:${tc.name} result -->${message}\n参数 schema：${JSON.stringify(schema)}` });
        state.consecutiveFailures++;
        state.contextSize = estimateTokens(ctx);
        continue;
      }
      if (tc.name === "read_file") {
        params = normalizeReadFileParams({
          taskType: taskContract?.taskType,
          userText: latestUserText(ctx),
          params,
        });
      }
      if (taskContract?.taskType === "jd_evaluation" && blockedResumeTools.has(tc.name)) {
        yield { type: "tool_error", name: tc.name, error: "JD 评估由专用工具统一处理简历匹配", recoverable: true, category: "policy_denied" };
        ctx.push({ role: "user", content: "请调用 JD 评估工具继续；简历匹配由该工具按当前 JD 的用户偏好处理。" });
        policyDenialCount++;
        continue;
      }
      injectLatestImagesForImageTool(tc.name, params, ctx);
      if (tc.name === "evaluate_jd_full") {
        const matchResume = taskContract?.routing?.jdMatchResume;
        if (taskContract?.taskType === "jd_evaluation") {
          if (typeof matchResume === "boolean") params.match_resume = matchResume;
          else delete params.match_resume;
        }
        if (matchResume === false) delete params.cv_text;
        if (currentJDImages.length > 0 && state.iteration === 1) {
          if (currentJDText) {
            params.jd_text = currentJDText;
            delete params.images;
          } else {
            params.images = currentJDImages;
            delete params.jd_text;
          }
          delete params.jd_url;
        }
        if (boundJD) {
          delete params.jd_id;
          delete params.target_company;
          const company = boundJD.intake.structured?.company;
          if (typeof company === "string" && company.trim()) params.target_company = company.trim();
        }
        const sourceJdId = boundJD ? undefined : inferJdIdFromMessages(ctx);
        if (sourceJdId && !Number.isInteger(Number(params.jd_id))) params.jd_id = sourceJdId;
      }
      if (tc.name === "evaluate_jd_full" && !boundJD && typeof params.target_company !== "string") {
        const inferredCompany = inferCompanyFromMessages(ctx);
        if (inferredCompany) params.target_company = inferredCompany;
      }
      if (tc.name === "decode_black_market_terms") {
        const hasDecodeText = [params.text, params.phrase, params.jd_text]
          .some((value) => typeof value === "string" && value.trim());
        if (!hasDecodeText) {
          const inferredText = inferDecodeTextFromMessages(ctx);
          if (inferredText) params.text = inferredText;
        }
      }

      const paramsKey = JSON.stringify(params);
      let subagentMeta: ResearchDelegationContract | null = null;
      let collaborationDenial: ToolResult | undefined;
      let toolResult: ToolResult;
      let formatted: string;
      let durableRunDirective: "continue" | "recover" | "wait_user" = "continue";

      {
        state.phase = "executing";
        yield { type: "phase", phase: "executing" };
        yield { type: "tool_call", name: tc.name, params, toolCallId: tc.id };

        if (tc.name === "delegate_research" && executionContext?.workerId) {
          try {
            subagentMeta = await new ResearchDelegationService(getDurableAgentRuntime()).prepare(params, {
              ...executionContext, allowlist: toolWhitelist || executionContext.allowlist,
            });
          } catch (error) {
            collaborationDenial = { success: false, data: null, error: error instanceof Error ? error.message : "研究授权校验失败",
              errorCategory: "policy_denied", recoverable: false };
          }
        }
        if (subagentMeta) {
          yield {
            type: "subagent.started",
            delegationId: subagentMeta.delegationId,
            agentId: subagentMeta.targetAgentId,
            goal: subagentMeta.purpose,
            dependency: subagentMeta.dependency,
            sourceArtifactIds: subagentMeta.sourceArtifactIds,
            constraints: subagentMeta.constraints,
          };
        }

        const durableExecution = Boolean(
          executionContext?.workerId
          && Number.isFinite(executionContext.fencingToken),
        );
        if (durableExecution) {
          const modeDenial: ToolResult | undefined = !isToolAllowedInMode(tc.name, toolWhitelist, contextReadScope, params)
            ? {
                success: false,
                data: null,
                error: `工具 ${tc.name} 不在当前 Agent 模式下可用`,
                errorCategory: "policy_denied",
                recoverable: true,
              }
            : undefined;
          const policyDenial = modeDenial || collaborationDenial
            || enforceToolPolicy({ toolName: tc.name, params, messages: ctx, toolWhitelist, interviewState, interviewRebindAction, contextReadScope })
            || enforceToolGovernance({ toolName: tc.name, params, taskContract, agentId: agent?.id })
            || undefined;
          const outcome = await executeGovernedRuntimeTool({
            principal: executionContext!.principal,
            runId: executionContext!.runId,
            conversationId: executionContext!.conversationId,
            workerId: executionContext!.workerId!,
            fencingToken: executionContext!.fencingToken!,
            toolName: tc.name,
            args: params,
            allowlist: toolWhitelist || executionContext!.allowlist,
            requestId: subagentMeta?.delegationId || executionContext!.requestId,
            captureRequestId: executionContext!.captureRequestId || executionContext!.requestId,
            policyDenial,
            signal: executionContext!.signal || signal,
            taskContract: taskContract || undefined,
            contextReadScope,
          });
          durableRunDirective = outcome.runDirective;
          toolResult = outcome.attempt.result || {
            success: false,
            data: null,
            error: outcome.observation?.userSafeSummary || "工具执行未返回结果",
            errorCategory: "transient",
            recoverable: true,
          };
          formatted = formatToolResult(toolResult, tc.name);
          if (subagentMeta && !toolResult.success) durableRunDirective = subagentMeta.dependency === "required" ? "wait_user" : "continue";
          if (durableRunDirective !== "continue") {
            yield {
              type: "run_directive",
              directive: durableRunDirective,
              reason: toolResult.error || outcome.observation?.userSafeSummary,
            };
          }
          // M1 gap closure: emit the JD persistence completion card for the
          // browser observer. Legacy synthesized this while draining the tool
          // stream; the durable path already verified read-back server-side.
          if (
            tc.name === "evaluate_jd_full"
            && toolResult.success
            && toolResult.data
            && typeof toolResult.data === "object"
            && Number((toolResult.data as Record<string, unknown>).reportNum) > 0
            && (toolResult.data as Record<string, unknown>).reportReadBackVerified === true
            && (toolResult.data as Record<string, unknown>).jdReadBackVerified === true
          ) {
            const d = toolResult.data as Record<string, unknown>;
            yield {
              type: "persist_done",
              reportNum: Number(d.reportNum || 0),
              company: typeof d.company === "string" ? d.company : "",
              role: typeof d.role === "string" ? d.role : "",
              score: Number(d.overallScore || 0),
              readBackVerified: true,
            };
          }
        } else {
        if (!isToolAllowedInMode(tc.name, toolWhitelist, contextReadScope, params)) {
          const errMsg = `工具 ${tc.name} 不在当前 Agent 模式下可用`;
          yield { type: "tool_result", name: tc.name, result: errMsg, success: false };
          ctx.push({ role: "user", content: `<!-- tool:${tc.name} result -->${errMsg}` });
          state.consecutiveFailures++;
          continue;
        }

        const policyResult = enforceToolPolicy({ toolName: tc.name, params, messages: ctx, toolWhitelist, interviewState, interviewRebindAction, contextReadScope });
        if (policyResult) {
          toolResult = policyResult;
          formatted = formatToolResult(toolResult, tc.name);
          yield { type: "tool_result", name: tc.name, result: formatted, success: false };
          yield { type: "tool_error", name: tc.name, error: toolResult.error || "工具调用被策略拦截", recoverable: true };
          ctx.push({ role: "user", content: `[TOOL_DENIED tool=${tc.name}] ${toolResult.llmSummary || toolResult.error || "工具调用被策略拦截"}\n请改用尚未尝试且被允许的安全路径；如果缺少批准，只询问一个精确问题。` });
          policyDenialCount++;
          continue;
        }

        const governanceResult = enforceToolGovernance({
          toolName: tc.name,
          params,
          taskContract,
          agentId: agent?.id,
        });
        if (governanceResult) {
          toolResult = governanceResult;
          formatted = formatToolResult(toolResult, tc.name);
          yield { type: "tool_result", name: tc.name, result: formatted, success: false, data: toolResult.data, uiPayload: toolResult.uiPayload, verifiedAction: toolResult.verifiedAction };
          yield { type: "tool_error", name: tc.name, error: toolResult.error || "工具调用被治理策略阻止", recoverable: true };
          ctx.push({ role: "user", content: `[TOOL_DENIED tool=${tc.name}] ${toolResult.llmSummary || toolResult.error || "工具调用被治理策略阻止"}\n请改用尚未尝试且被允许的安全路径；如果缺少批准，只询问一个精确问题。` });
          policyDenialCount++;
          continue;
        }

        try {
          toolResult = await executeTool(tc.name, params, executionContext
            ? { ...executionContext, allowlist: toolWhitelist || executionContext.allowlist }
            : undefined);
        } catch (execErr) {
          toolResult = { success: false, data: null, error: execErr instanceof Error ? execErr.message : "Tool execution error", errorCategory: "transient" as const };
        }
        formatted = formatToolResult(toolResult, tc.name);
        }
      }

      // M3 loop protocol: outcome-driven wait_user (falls back to the legacy
      // name check for tools that have not declared an outcome).
      const outcomeMeta = getTool(tc.name)?.outcome;
      const waitsForUser = outcomeMeta?.waitsForUser
        ? outcomeMeta.waitsForUser(toolResult) === true
        : shouldWaitForUserAfterToolResult(tc.name, toolResult.data);
      if (subagentMeta) {
        const delegationId = subagentMeta.delegationId;
        if (toolResult.success) {
          const d = (toolResult.data && typeof toolResult.data === "object" ? toolResult.data : {}) as Record<string, unknown>;
          yield {
            type: "subagent.finished",
            delegationId,
            agentId: subagentMeta.targetAgentId,
            findings: typeof d.findings === "string" ? d.findings : "",
            keyPoints: Array.isArray(d.keyPoints) ? d.keyPoints : [],
          };
        } else {
          yield {
            type: "subagent.error",
            delegationId,
            agentId: subagentMeta.targetAgentId,
            reason: toolResult.error || "委派子任务失败",
          };
        }
      }
      if (
        toolResult.success
        && waitsForUser
      ) {
        durableRunDirective = "wait_user";
        yield {
          type: "run_directive",
          directive: "wait_user",
          reason: "等待用户回答当前问题",
        };
      }

      yield {
        type: "tool_result",
        name: tc.name,
        toolCallId: tc.id,
        binding: toolResult.binding,
        result: formatted,
        success: toolResult.success,
        data: toolResult.data,
        uiPayload: toolResult.uiPayload,
        verifiedAction: toolResult.verifiedAction,
      };
      if (positioningConfirmation && tc.name === "mine_profile") {
        const data = toolResult.data && typeof toolResult.data === "object" ? toolResult.data as Record<string, unknown> : {};
        const verified = toolResult.success && data.done === true && data.readBackVerified === true;
        if (verified) {
          yield { type: "text", content: typeof data.summary === "string" ? data.summary : "定位已依据用户原始陈述保存，并完成读回核对。" };
        } else {
          yield { type: "text", content: toolResult.error || "定位保存尚未通过核对，请检查来源或确认后继续。" };
          yield { type: "run_directive", directive: "wait_user", reason: "定位确认未完成" };
        }
        yield { type: "done" };
        return;
      }

      // ── Self-healing: yield error info so LLM can adapt ──
      if (!toolResult.success) {
        yield {
          type: "tool_error",
          name: tc.name,
          error: toolResult.error || "未知错误",
          recoverable: toolResult.recoverable !== false,
          category: resolveErrorCategory(toolResult),
        };
      }

      if (durableRunDirective === "wait_user") {
        if (outcomeMeta?.terminal && outcomeMeta.terminalResponse && tc.name !== "apply_resume_edit_proposal") {
          // Terminal tools that pause for user input still owe the user their question.
          const waitText = outcomeMeta.terminalResponse(toolResult);
          if (waitText) yield { type: "text", content: waitText };
        }
        if (tc.name === "apply_resume_edit_proposal" && !toolResult.success && toolResult.uiPayload?.type !== "run_gate") {
          yield { type: "text", content: toolResult.error || "提案尚未通过核对，请重新审阅后再确认。" };
        }
        if (subagentMeta && !toolResult.success) yield { type: "text", content: toolResult.error || "必需研究尚未完成，等待恢复。" };
        yield { type: "done" };
        return;
      }

      state.phase = "verifying";
      yield { type: "phase", phase: "verifying" };

      const quality = checkResultQuality(formatted);
      yield { type: "result_quality", quality };

      const category = resolveErrorCategory(toolResult);
      if (toolResult.success) {
        state.consecutiveFailures = 0;
        successfulTools.add(tc.name);
        if (tc.name === "create_reminder") {
          const reminderPayload = toolResult.data && typeof toolResult.data === "object"
            ? toolResult.data as Record<string, unknown>
            : {};
          if (reminderPayload.allRequestedRemindersPersisted === true) successfulReminderCount = requiredReminderCount;
          else if (reminderPayload.replayed !== true) successfulReminderCount += 1;
        }
        lastSuccessSummary = toolResult.llmSummary || formatted;
        if (tc.name === "delegate_research" && toolResult.data && typeof toolResult.data === "object") {
          const targetAgentId = (toolResult.data as Record<string, unknown>).targetAgentId;
          if (typeof targetAgentId === "string") successfulResearchAgents.add(targetAgentId);
        }
        if (taskContract) {
          for (const criterion of inferCompletedCriteriaFromToolResult(taskContract, {
            toolName: tc.name,
            toolSuccess: true,
            data: toolResult.data,
            uiPayload: toolResult.uiPayload,
            verifiedAction: toolResult.verifiedAction,
            readBackVerified: toolResult.uiPayload?.readBackVerified === true,
          })) {
            completedProgramCriteria.add(criterion);
          }
        }
      } else if (category !== "policy_denied") {
        state.consecutiveFailures++;
      } else {
        policyDenialCount++;
      }

      // M3 loop protocol: declared-terminal tools end the run with their own
      // response instead of looping back through the model.
      if (toolResult.success && outcomeMeta?.terminal) {
        state.phase = "responding";
        yield { type: "phase", phase: "responding" };
        const response = outcomeMeta.terminalResponse?.(toolResult)
          || toolResult.llmSummary
          || formatted
          || "操作完成。";
        yield { type: "text", content: response };
        ctx.push({ role: "assistant", content: response });
        yield { type: "done" };
        return;
      }

      // M4: governed handoff — a successful transfer_to_agent swaps the
      // responsible agent (prompt soul + tool table) within the same run.
      const handoff = (toolResult.success
        && toolResult.data
        && typeof toolResult.data === "object"
        && (toolResult.data as Record<string, unknown>).handoff) as
        | { agentId: string; goal: string; allowedTools: string[]; sourceRefs: unknown[]; sourceArtifactIds: string[];
          constraints: Record<string, unknown>; progress: Record<string, unknown>; findings: unknown[] }
        | undefined;
      if (handoff) {
        const nextAgent = getAgentById(handoff.agentId);
        if (nextAgent) {
          agent = nextAgent;
          modelPreference = agent.model;
          activeSystemPrompt = `${await agent.buildSystemPrompt({ careerDNA: "", agentKnowledge: "", currentMessages: [] })}\n当前主责身份：${agent.name}（${agent.id}）。当前目标和 Program 以原 Run Contract 为准，禁止用专家默认任务替换。\n${JSON.stringify(taskContract)}\n原任务系统约束必须保留：\n${systemPrompt}`;
          const nextAgentToolNames = agent.toolNames?.length ? agent.toolNames : agent.tools.map((t) => t.name);
          const nextToolNames = nextAgentToolNames.filter((name) => handoff.allowedTools.includes(name)
            && executionContext?.allowlist.includes(name)
            && (contractToolAllowlist === undefined || contractToolAllowlist.includes(name)));
          toolWhitelist = nextToolNames;
          tools = registry.toOpenAITools(nextToolNames, executionContext?.workerId !== undefined)
            .filter((t) => nextToolNames.includes(t.function.name));
          yield { type: "agent_switch", agentId: agent.id, agentName: agent.name };
          ctx.push({
            role: "user",
            content: `<!-- system:handoff -->主责已交接给 ${agent.name}。必须继续同一目标和 Program，保留原系统约束；不得以专家默认任务扩展目标或工具。交接上下文：${JSON.stringify(handoff)}`,
          });
          state.contextSize = estimateTokens(ctx);
          continue;
        }
      }

      // ── Error category dispatch ──
      const action = ERROR_CATEGORY_ACTIONS[category];

      if (action.degradeToUser) {
        const errorObs = `[TOOL_ERROR tool=${tc.name} category=${category}] ${toolResult.error || "操作失败"}\n\n请基于此错误告知用户发生了什么，并给出具体的下一步建议。`;
        ctx.push({ role: "user", content: errorObs });
        forceTextOnly = true;
        state.contextSize = estimateTokens(ctx);
        state.consecutiveFailures++;
        intermediateSteps.push({ tool: tc.name, params: paramsKey, category, summary: (toolResult.error || "操作失败").slice(0, 100) });
        continue; // DO NOT cache degraded results
      }

      if (action.autoRetry) {
        autoRetryCount++;
      } else {
        autoRetryCount = 0;
      }

      intermediateSteps.push({
        tool: tc.name, params: paramsKey, category,
        summary: toolResult.success ? (formatted.slice(0, 100)) : (toolResult.error || "失败").slice(0, 100),
      });

      const categoryHints: Record<ErrorCategory, string> = {
        ok:              "",
        transient:       "\n<!-- ⚠️ 搜索未找到理想结果，请换参数重试。 -->",
        permanent:       "",
        need_user_input: "",
        policy_denied:   "\n<!-- 当前动作不被允许，请改用安全能力继续原任务。 -->",
      };
      const hint = categoryHints[category]
        || (quality === "empty" ? "\n<!-- ⚠️ 搜索结果为空，请在下一轮换不同关键词重新搜索。不要直接回复用户。 -->"
            : quality === "irrelevant" ? "\n<!-- ⚠️ 搜索结果不相关（可能是同名文化作品等），请换更精确的关键词重新搜索。不要直接回复用户。 -->"
            : "");

      if (outcomeMeta?.suppressLlmContext) {
        const d = (toolResult.data as { filename?: string }) || {};
        ctx.push({ role: "user", content: `<!-- tool:${tc.name} result -->已生成可下载文件: ${d.filename || "download"}，请通过下载卡片获取。` });
      } else {
        const llmText = getLLMContext(toolResult, tc.name);
        const followup = outcomeMeta?.followup
          || "【请基于以上工具结果简洁回答。不要扩写成长报告；缺关键信息时只问缺的那一项。】";
        ctx.push({
          role: "user",
          content: `<!-- tool:${tc.name} result -->\n${llmText}${hint}\n\n${subagentMeta ? "这是受约束的研究发现，不属于已验证的用户个人事实；保留来源和限制，不写入用户画像。\n" : ""}${followup}`,
        });
        if (subagentMeta && toolResult.success) yield { type: "subagent.consumed", delegationId: subagentMeta.delegationId,
          agentId: subagentMeta.targetAgentId, sourceArtifactIds: subagentMeta.sourceArtifactIds };
      }
      state.contextSize = estimateTokens(ctx);
    }

    if (policyDenialCount >= MAX_POLICY_DENIALS) {
      intermediateSteps.push({ tool: "loop_guard", params: "", category: "policy_denied",
        summary: `策略拒绝 ${policyDenialCount} 次，安全收口并请求授权` });
      state.phase = "responding";
      yield { type: "phase", phase: "responding" };
      yield { type: "text", content: LOOP_DENIAL_SAFE_REPLY };
      yield { type: "done" };
      return;
    }

    if (state.consecutiveFailures >= 2) {
      intermediateSteps.push({ tool: "loop_guard", params: "", category: "permanent",
        summary: `工具连续失败 ${state.consecutiveFailures} 次，安全收口` });
      state.phase = "responding";
      yield { type: "phase", phase: "responding" };
      yield { type: "text", content: LOOP_FAILURE_SAFE_REPLY };
      yield { type: "done" };
      return;
    }

    if (autoRetryCount > MAX_AUTO_RETRY) {
      intermediateSteps.push({ tool: "loop_guard", params: "", category: "permanent",
        summary: `工具自动重试达到上限（${autoRetryCount} 次），安全收口` });
      state.phase = "responding";
      yield { type: "phase", phase: "responding" };
      yield { type: "text", content: LOOP_FAILURE_SAFE_REPLY };
      yield { type: "done" };
      return;
    }
  }

  if (state.iteration >= maxIterations && state.phase !== "responding") {
    intermediateSteps.push({ tool: "loop_guard", params: "", category: "permanent",
      summary: `达到处理上限（${state.iteration}/${maxIterations}），安全收口` });
    state.phase = "responding";
    yield { type: "phase", phase: "responding" };
    const contractComplete = Boolean(taskContract?.successCriteria.length
      && taskContract.successCriteria.every((criterion) => completedProgramCriteria.has(criterion)));
    yield { type: "text", content: contractComplete
      ? lastSuccessSummary || "任务已完成并通过读回。"
      : LOOP_FAILURE_SAFE_REPLY };
  }

  yield { type: "done" };
}

function injectLatestImagesForImageTool(
  toolName: string,
  params: Record<string, unknown>,
  messages: DeepSeekMessage[],
): void {
  const tool = getTool(toolName);
  if (!tool?.parameters?.images || (Array.isArray(params.images) && params.images.length > 0)) return;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user" || !message.images?.length) continue;
    const images = message.images
      .filter((image) => typeof image === "string" && image.startsWith("data:image/"))
      .slice(0, 5);
    if (images.length > 0) params.images = images;
    return;
  }
}

function isWaitingProfileResult(value: unknown): boolean {
  const data = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return data.done !== true && typeof data.prompt === "string" && data.prompt.trim().length > 0;
}

function hasGeneratedInterviewQuestion(value: unknown): boolean {
  const data = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Array.isArray(data.questions) && data.questions.length > 0;
}

export function shouldWaitForUserAfterToolResult(toolName: string, value: unknown): boolean {
  return (toolName === "mine_profile" && isWaitingProfileResult(value))
    || (toolName === "generate_interview_questions" && hasGeneratedInterviewQuestion(value));
}
