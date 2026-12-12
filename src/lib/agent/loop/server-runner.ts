/**
 * Server-side Agent ReAct Loop
 *
 * Runs inside /api/agent/run. Directly calls DeepSeek API (API key on server)
 * and executes tools via registry.execute() (no fetch proxy).
 *
 * Quality-gated loop logic ported from client-runner.ts.
 */
import type { LoopConfig, LoopState, SSEEvent, AgentPhase, ResultQuality, ModelRecoveryPolicy } from "./types";
import { createHash } from "node:crypto";
import { DEFAULT_LOOP_CONFIG } from "./types";
import { isGarbledText } from "./text-quality";
import { executeTool, formatToolResult, getTool, registry } from "@/lib/agent/tools";
import { getAgentById } from "@/lib/agent/registry";
import type { ToolExecutionContext, ToolResult, ErrorCategory } from "@/lib/agent/tools/types";
import type { AgentDefinition } from "@/lib/agent/registry/types";
import { enforceToolPolicy, inferCompanyFromMessages, isToolAllowedInMode } from "./tool-policy";
import { isRestrictedContextReadScope } from "@/lib/agent/context-read-scope";
import { isZeroStartResumeRequest } from "@/lib/agent/resume-intent";
import { ModelGatewayError, getDefaultModelChain, parseToolCallStream, streamChat, type GatewayMessage } from "@/lib/ai/model-gateway";
import type { InterviewSessionState } from "@/types";
import type { InterviewRebindAction, InterviewRebindResolution } from "@/lib/agent/interview-rebind-policy";
import { inferCompletedCriteriaFromToolResult, type AgentTaskContract } from "@/lib/agent/task-contract";
import { createTaskProgramStopGuard } from "@/lib/agent/task-program";
import { enforceToolGovernance } from "@/lib/agent/tool-governance";
import { executeGovernedRuntimeTool } from "@/lib/agent/runtime/governed-tool-runtime";
import { extractDsmlToolCalls } from "@/lib/agent/loop/dsml-tool-calls";
import { AssistantOutputError, projectAssistantText } from "@/lib/agent/assistant-text-projection";
import type { RunAttachmentMaterial } from "@/lib/agent/runtime/run-attachment-material";
import { ResearchDelegationService, type ResearchDelegationContract } from "@/lib/agent/runtime/research-delegation";
import { getDurableAgentRuntime } from "@/lib/agent/runtime/runtime-factory";
import { withAgentCaptureContext } from "@/lib/server/agent-capture-scope";
import { formatToolLimitSummary } from "@/lib/agent/loop/tool-limit-summary";
import { getToolDisplay } from "@/lib/agent/tool-display-names";
import { shouldBypassInterviewShortcut } from "@/lib/agent/command-priority";

/* ── Context cap (per-tool) ── */
const DEFAULT_TOOL_CTX_CAP = 800;
function getLLMContext(result: ToolResult, toolName: string): string {
  let text = result.llmSummary ?? "";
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

export function buildRequiredWriteCommandToolCall(input: {
  contract?: AgentTaskContract | null;
  attemptedTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  const toolName = input.contract?.routing?.commandTool;
  if (!toolName) return null;
  // One deterministic attempt per run: a failed write must report to the user,
  // not loop the same call forever.
  if (input.attemptedTools.has(toolName)) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes(toolName)) return null;
  return {
    id: `forced-write-command-${Date.now()}`,
    name: toolName,
    arguments: JSON.stringify(input.contract?.routing?.commandArgs || {}),
  };
}

export function isCompletedRequiredWriteCommand(input: {
  callId?: string;
  contract?: AgentTaskContract | null;
  success: boolean;
}): boolean {
  // N-40：服务端冻结的写命令成功回执后，模型仍会重复调用同一工具，最后被
  // 工具次数汇总覆盖答复。写成功即本轮完成，不再让模型继续编排同一动作。
  return input.success
    && Boolean(input.callId?.startsWith("forced-write-command-"))
    && Boolean(input.contract?.routing?.command || input.contract?.routing?.commandTool);
}

export function buildRequiredResumeReadToolCall(input: {
  contract?: AgentTaskContract | null;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  // A resume_query run is about the saved resume. If the model never read it,
  // force one read of the active version instead of asking the user to re-paste.
  if (input.contract?.taskType !== "resume_query") return null;
  if (input.successfulTools.has("read_file")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("read_file")) return null;
  return {
    id: `forced-resume-read-${Date.now()}`,
    name: "read_file",
    arguments: JSON.stringify({ path: "我的简历", projection: "structured" }),
  };
}

export function buildRequiredJobDiscoveryToolCall(input: {
  contract?: AgentTaskContract | null;
  userText: string;
  successfulTools: Set<string>;
  allowedTools?: string[];
}): NativeToolCall | null {
  if (input.contract?.taskType !== "job_search") return null;
  if (input.successfulTools.has("scan_portals") || input.successfulTools.has("get_scan_status")) return null;
  if (Array.isArray(input.allowedTools) && !input.allowedTools.includes("scan_portals")) return null;
  return {
    id: `forced-job-discovery-confirmation-${Date.now()}`,
    name: "scan_portals",
    arguments: JSON.stringify(inferJobDiscoveryParams(input.userText)),
  };
}

function resolveLoopChain(modelPreference?: string, modelRecovery?: ModelRecoveryPolicy) {
  const chain = getDefaultModelChain();
  const preferredProvider = chain.find((candidate) => candidate.model === modelPreference)?.provider;
  const eligible = modelRecovery?.switchProvider && preferredProvider
    ? chain.filter((candidate) => candidate.provider !== preferredProvider)
    : chain;
  if (modelPreference && !modelRecovery?.switchProvider) {
    return [...eligible].sort((a) => (a.model === modelPreference ? -1 : 1));
  }
  return eligible;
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

export { isZeroStartResumeRequest };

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
  // 零起点没有可优化的正文：强制 optimize 会被服务端拒绝，正确动作是先逐段采集。
  if (isZeroStartResumeRequest(instruction) || isZeroStartResumeRequest(input.userText)) return null;
  if (!input.successfulTools.has("read_file")) return null;
  if ([
    "create_resume_draft",
    "commit_resume_draft",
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
  latencyMs: number;
}

async function callLLM(
  messages: DeepSeekMessage[],
  systemPrompt: string,
  tools?: Array<{ type: string; function: object }>,
  modelPreference?: string,
  modelRecovery?: ModelRecoveryPolicy,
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
    preferredModel: modelPreference && !modelRecovery?.switchProvider ? modelPreference : undefined,
    chain: resolveLoopChain(modelPreference, modelRecovery),
  });
  const parsed = await parseToolCallStream(result.response, signal);
  if (onUsage && parsed.usage) {
    onUsage({
      modelUsed: result.modelUsed,
      promptTokens: parsed.usage.promptTokens,
      completionTokens: parsed.usage.completionTokens,
      latencyMs: Date.now() - startedAt,
    });
  }
  const dsml = extractDsmlToolCalls(parsed.text);
  const projection = projectAssistantText(parsed.text);
  if (projection.blockedSensitiveValue) throw new AssistantOutputError("模型回复包含敏感凭据，已阻止展示，请重试。");
  if (dsml.invalid) throw new AssistantOutputError("模型返回的工具调用协议不完整，未执行操作，请重试。");
  if (parsed.toolCalls.length === 0 && dsml.toolCalls.length === 0 && !projection.text.trim()) {
    throw new AssistantOutputError("模型未返回可展示的答案或有效工具调用，请重试。");
  }
  return {
    text: dsml.text,
    toolCalls: parsed.toolCalls.length > 0 ? parsed.toolCalls : dsml.toolCalls,
  };
}

/* ── Agent Loop ── */

const MAX_CONTEXT_TOKENS = 64000;

function estimateTokens(messages: { role: string; content: string }[]): number {
  // CJK-aware: Chinese chars ≈ 1.5-2 tokens, English chars ≈ 0.25 tokens.
  // Replacing CJK with "aa" brings chars-to-token ratio to ~1:1 for mixed text.
  return messages.reduce((sum, m) => sum + m.content.replace(/[\u4e00-\u9fff]/g, 'aa').length, 0);
}

/**
 * 面试每一轮都需要独立的幂等键。Run 被新输入续跑时 executionContext.requestId
 * 仍指向最初那一轮；用它会把上一轮的 checkpoint 当成“同一请求”重放，回答就永远
 * 进不了面试状态机（N-34）。优先使用本次真正消费的最新输入 requestId。
 */
export function interviewTurnRequestKey(input: {
  latestInputRequestId?: string;
  runRequestId?: string;
  runId: string;
  content: string;
}): string {
  const latest = input.latestInputRequestId?.trim();
  if (latest) return latest;
  const runRequest = input.runRequestId?.trim();
  if (runRequest) return runRequest;
  return `${input.runId}:interview-turn:${createHash("sha256").update(input.content).digest("hex")}`;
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
  /**
   * The request id of the newest user input consumed by this execution. A Run can be
   * resumed with a later turn (e.g. answering a waiting question); turn-keyed work must
   * use that input id, not the Run's original requestId, or the previous turn's
   * checkpoint is replayed instead of processing the new answer (N-34).
   */
  latestInputRequestId?: string;
  taskContract?: AgentTaskContract | null;
  executionContext?: ToolExecutionContext;
  modelRecovery?: ModelRecoveryPolicy;
  frozenToolCall?: { name: string; args: Record<string, unknown>; approvalId?: string; approvalScopeHash?: string };
  attachmentMaterial?: RunAttachmentMaterial | null;
  /** Spec 18: receives one report per model call (metadata only, no content). */
  onModelUsage?: (report: ModelUsageReport) => void;
}): AsyncGenerator<SSEEvent> {
  const { systemPrompt, messages, config = DEFAULT_LOOP_CONFIG, signal, interviewState, interviewRebindAction, taskContract, modelRecovery, onModelUsage } = opts;
  let executionContext = opts.executionContext;
  const contextReadScope = executionContext?.contextReadScope || taskContract?.routing?.contextReadScope;
  // F2-08：写前确认凭据要与“本轮用户原话”绑定，服务端自行判定是否明确确认。
  const latestUserInput = [...messages].reverse().find((message) => message.role === "user")?.content || "";
  if (executionContext && executionContext.latestUserInput === undefined) {
    executionContext = { ...executionContext, latestUserInput };
  }
  if (
    taskContract?.taskType === "interview_coaching"
    && !isRestrictedContextReadScope(contextReadScope)
    && executionContext?.conversationId
    && !opts.frozenToolCall
  ) {
    const content = messages.findLast((message) => message.role === "user")?.content || "";
    // N-36：会话里存在 active 面试时，明确的跨领域命令（提交简历、登记投递、
    // 最终决定、找岗位）不能被确定性面试轮当成“回答”。契约通常已由 envelope
    // 改路由；这里再兜一层，至少不把命令写进面试状态。
    const preempted = shouldBypassInterviewShortcut(content);
    if (!preempted) {
      const { continueDurableInterviewForAgent } = await import("@/lib/server/interview-analysis-service");
      const result = await withAgentCaptureContext(executionContext, () => continueDurableInterviewForAgent(executionContext.principal, {
        conversationId: executionContext.conversationId!, content,
        requestKey: interviewTurnRequestKey({
          latestInputRequestId: opts.latestInputRequestId,
          runRequestId: executionContext.requestId,
          runId: executionContext.runId,
          content,
        }),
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
  const resumeDiagnosis = taskContract?.taskType === "resume_diagnosis";
  const jdWithoutResume = taskContract?.taskType === "jd_evaluation" && taskContract.routing?.jdMatchResume === false;
  const blockedResumeTools = new Set(["read_file", "get_profile"]);
  let activeSystemPrompt = resumeDiagnosis
    ? `${systemPrompt}\n${RESUME_DIAGNOSIS_DIRECTIVE}`
    : jdWithoutResume
      ? `${systemPrompt}\n本轮 JD 分析按用户要求不匹配简历；不要读取简历、画像或长期个人记忆，也不要引用旧报告里的简历匹配结论。只分析当前 JD 本身。`
      : systemPrompt;
  if (resumeDiagnosis) {
    tools = [];
  } else if (taskContract?.taskType === "jd_evaluation") {
    tools = tools?.filter((tool) => !blockedResumeTools.has(String((tool.function as { name?: unknown }).name || "")));
    toolWhitelist = toolWhitelist?.filter((name) => !blockedResumeTools.has(name));
  }
  const latestUserMessage = messages.findLast((message) => message.role === "user" && !message.content.trim().startsWith("<!--"));
  const boundJD = taskContract?.taskType === "jd_evaluation" && opts.attachmentMaterial?.intake.documentType === "jd"
    ? opts.attachmentMaterial : null;
  const currentJDText = boundJD?.intake.extractedText.trim() || "";
  const currentJDImages = taskContract?.taskType === "jd_evaluation"
    ? (boundJD?.images || latestUserMessage?.images || []).filter((image) => image.startsWith("data:image/")).slice(0, 5)
    : [];
  const prioritizeCurrentJDImage = currentJDImages.length > 0
    && !messages.some((message) => message.content.includes("[VERIFIED_TOOL_FACT tool=evaluate_jd_full]"));
  const state: LoopState = {
    iteration: 0,
    consecutiveFailures: 0,
    contextSize: estimateTokens(messages) + activeSystemPrompt.replace(/[\u4e00-\u9fff]/g, 'aa').length,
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
  let forceTextOnly = false; // Set after degradeToUser: next LLM response is text-only, no tools
  const MAX_AUTO_RETRY = 2;
  const intermediateSteps: { tool: string; params: string; category: ErrorCategory; summary: string }[] = [];
  const successfulTools = new Set<string>();
  const attemptedTools = new Set<string>();
  const completedProgramCriteria = new Set<string>();
  let stopGuardNudged = false;
  let frozenToolCall = opts.frozenToolCall;
  const frozenApprovalScopeHash = opts.frozenToolCall?.approvalScopeHash;
  const positioningConfirmation = Boolean(executionContext?.workerId && (
    opts.frozenToolCall?.name === "save_profile"
    || opts.frozenToolCall?.name === "save_profile_constraints"
    || (opts.frozenToolCall?.name === "mine_profile" && opts.frozenToolCall.args.action === "complete")
  ));
  const latestUserHasImages = Boolean([...ctx].reverse().find((item) => item.role === "user")?.images?.length);

  while (state.iteration < config.maxIterations) {
    if (signal?.aborted) {
      yield { type: "done" };
      return;
    }
    state.iteration++;

    if (state.contextSize > MAX_CONTEXT_TOKENS) {
      ctx = ctx.slice(-15);
      state.contextSize = estimateTokens(ctx);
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
      } else if (state.iteration === 1 && prioritizeCurrentJDImage) {
        thinkText = "";
        toolCalls = [{
          id: "current-jd-image",
          name: "evaluate_jd_full",
          arguments: JSON.stringify(currentJDText ? { jd_text: currentJDText } : { images: currentJDImages }),
        }];
      } else if (state.iteration === 1
        && buildRequiredWriteCommandToolCall({ contract: taskContract, attemptedTools, allowedTools: toolWhitelist })) {
        // An explicit write command runs deterministically before the model gets a
        // turn: the user's sentence is the command, not a suggestion to the model.
        thinkText = "";
        const commandCall = buildRequiredWriteCommandToolCall({ contract: taskContract, attemptedTools, allowedTools: toolWhitelist })!;
        toolCalls = [commandCall];
        ctx.push({
          role: "user",
          content: `<!-- system:write-command-required -->用户已明确要求执行写操作。直接调用 ${commandCall.name}，参数由服务端按原文确定，不得改写；完成后用一句话说明写入与读回结果。`,
        });
      } else {
        const resp = await callLLM(
          ctx,
          activeSystemPrompt,
          tools,
          modelPreference,
          modelRecovery,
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
      const requiredWriteCommandCall = buildRequiredWriteCommandToolCall({
        contract: taskContract,
        attemptedTools,
        allowedTools: toolWhitelist,
      });
      if (requiredWriteCommandCall) {
        toolCalls = [requiredWriteCommandCall];
        ctx.push({
          role: "user",
          content: `<!-- system:write-command-required -->用户已明确要求执行写操作。必须调用 ${requiredWriteCommandCall.name}，参数已由服务端按用户原文确定，不得改写；完成后用一句话说明写入与读回结果。`,
        });
        state.contextSize = estimateTokens(ctx);
      }
    }

    if (toolCalls.length === 0) {
      const requiredResumeReadCall = buildRequiredResumeReadToolCall({
        contract: taskContract,
        successfulTools,
        allowedTools: toolWhitelist,
      });
      if (requiredResumeReadCall) {
        toolCalls = [requiredResumeReadCall];
        ctx.push({
          role: "user",
          content: "<!-- system:resume-query-read-required -->当前是简历查询任务。请先调用 read_file(path='我的简历') 读取用户已保存的当前简历版本，再基于读到的内容回答；不要要求用户重新粘贴。",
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
      // M3 stop-guard (ADR-0019): a deterministic Program may not end while any
      // success criterion is unmet. One nudge, then an explicit incomplete
      // response — the model never gets to claim success past this gate.
      // 用户明确要求“只分析/不要保存”时，用户指令高于程序的交付门槛：
      // 不能因为没保存定位版本就把模型已经给出的分析替换成“任务未完成”。
      const readOnlyTurn = taskContract?.routing?.intentConstraints?.writePolicy === "forbidden"
        || taskContract?.routing?.intentConstraints?.noProfileWrite === true;
      const stopGuard = taskContract && !readOnlyTurn ? createTaskProgramStopGuard(taskContract) : null;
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
      try { params = JSON.parse(tc.arguments); } catch { continue; }
      // A command's args come from the user's own sentence; the model may not
      // widen or rewrite them (the server-owned values always win).
      const commandArgs = taskContract?.routing?.commandTool === tc.name
        ? taskContract.routing.commandArgs
        : undefined;
      if (commandArgs && typeof commandArgs === "object") {
        params = { ...params, ...commandArgs };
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
            latestUserInput: executionContext!.latestUserInput,
            // 审批后续跑必须复用同一 attempt 身份：Gate 的 scopeHash 绑定的是原 attempt 的
            // idempotencyKey/attemptId；改成 `:gate:` 新 key 会让写入授权重算出另一个 scope，
            // 已批准的操作在恢复后又被判“审批已失效”（fix11）。
            requestId: subagentMeta?.delegationId || executionContext!.requestId,
            captureRequestId: executionContext!.captureRequestId || executionContext!.requestId,
            approvedGateScopeHash: frozenApprovalScopeHash,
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
          attemptedTools.add(tc.name);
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
          attemptedTools.add(tc.name);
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
        attemptedTools.add(tc.name);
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
        const waitResponse = outcomeMeta?.waitResponse?.(toolResult);
        if (waitResponse && waitResponse.trim()) {
          yield { type: "text", content: waitResponse };
        }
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
      if (positioningConfirmation && (tc.name === "mine_profile" || tc.name === "save_profile" || tc.name === "save_profile_constraints")) {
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
      }

      // N-40：确定性写命令已经成功，直接交付回执，避免模型重复调用同一工具。
      if (isCompletedRequiredWriteCommand({ callId: tc.id, contract: taskContract, success: toolResult.success })) {
        state.phase = "responding";
        yield { type: "phase", phase: "responding" };
        // 用工具的用户向回执，而不是写给模型的 llmSummary（其中含“不要重复调用”等指令）。
        const response = formatted || toolResult.llmSummary || "操作完成。";
        yield { type: "text", content: response };
        ctx.push({ role: "assistant", content: response });
        yield { type: "done" };
        return;
      }

      // M3 loop protocol: declared-terminal tools end the run with their own
      // response instead of looping back through the model.
      // Exception: save_jd inside a jd_evaluation run is step 1 of save-then-evaluate,
      // so do not short-circuit before evaluate_jd_full runs.
      const allowTerminalExit = (Boolean(outcomeMeta?.terminal) || outcomeMeta?.endRunWhen?.(toolResult) === true)
        && !(tc.name === "save_jd" && taskContract?.taskType === "jd_evaluation");
      if (toolResult.success && allowTerminalExit) {
        state.phase = "responding";
        yield { type: "phase", phase: "responding" };
        const response = outcomeMeta?.terminalResponse?.(toolResult)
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
        // F2-06：need_user_input 的错误本身就是给用户的确认问题。直接交付这条消息
        // 并结束本轮，避免模型在“写得成功”的契约压力下重复调用同一工具，
        // 最后退化成“工具连续失败/处理未完成”这类通用失败答复。
        if (category === "need_user_input" && toolResult.error) {
          state.phase = "responding";
          yield { type: "phase", phase: "responding" };
          yield { type: "text", content: toolResult.error };
          yield { type: "done" };
          return;
        }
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

    if (state.consecutiveFailures >= 2) {
      yield { type: "phase", phase: "responding" };
      yield { type: "text", content: `工具连续失败 ${state.consecutiveFailures} 次，请检查配置或稍后重试。` };
      yield { type: "done" };
      return;
    }

    if (autoRetryCount > MAX_AUTO_RETRY) {
      yield { type: "phase", phase: "responding" };
      yield { type: "text", content: `搜索暂不可用（已尝试 ${autoRetryCount} 次），以下是我基于已有知识的分析：` };
      try {
        const forceResp = await callLLM(
          ctx,
          activeSystemPrompt,
          tools,
          modelPreference,
          modelRecovery,
          resumeDiagnosis || currentJDImages.length > 0,
          signal,
          onModelUsage,
        );
        const clean = forceResp.text.trim();
        if (clean) yield { type: "text", content: clean };
      } catch { /* ignore */ }
      yield { type: "done" };
      return;
    }
  }

  if (state.iteration >= config.maxIterations && state.phase !== "responding") {
    state.phase = "responding";
    yield { type: "phase", phase: "responding" };
    if (intermediateSteps.length > 0) {
      const succeeded = intermediateSteps.filter((step) => step.category === "ok").length;
      yield {
        type: "text",
        content: succeeded > 0
          ? formatToolLimitSummary(intermediateSteps, succeeded)
          : `已尝试 ${intermediateSteps.length} 次工具调用，未能完成任务：\n${intermediateSteps.map(s => `- ${getToolDisplay(s.tool).label}：${s.summary}`).join("\n")}\n\n请换个方式提问。`,
      };
    } else {
      yield { type: "text", content: "达到处理上限，请重新提问。" };
    }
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
  return ((toolName === "mine_profile" || toolName === "guide_profile") && isWaitingProfileResult(value))
    || (toolName === "generate_interview_questions" && hasGeneratedInterviewQuestion(value));
}
