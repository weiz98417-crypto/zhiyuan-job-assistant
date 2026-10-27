import { createHash } from "node:crypto";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDurableAgentRuntime } from "@/lib/agent/runtime/runtime-factory";
import { createToolGateScope } from "@/lib/agent/runtime/run-gate";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import type { AgentTaskContract } from "@/lib/agent/task-contract";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { stableResumeHash } from "@/lib/resume/document";
import type { ResumeTextImportInput } from "@/lib/server/resume-import-service";
import type { SaveReferenceResumeInput } from "@/lib/server/reference-resume-service";
import { withAgentToolWriteScope } from "@/lib/server/agent-write-authorization";
import { requiresUserWriteApproval } from "@/lib/agent/tool-governance";

export type ResumeMaterialWriteAuthorization =
  | { entryPoint: "cv_page" }
  | { entryPoint: "agent_run"; context: ToolExecutionContext; args: Record<string, unknown> };

type ResumeMaterialWriteRequest =
  | { toolName: "import_resume"; input: ResumeTextImportInput }
  | { toolName: "save_reference_resume"; input: SaveReferenceResumeInput };

export interface ResumeMaterialSourceBinding {
  ownerUserId: string;
  runId: string;
  subject: "self" | "third_party";
  sourceArtifactId: string;
  sourceHash: string;
  textHash: string;
  approvalScopeHash: string;
}

export class ResumeMaterialAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResumeMaterialAuthorizationError";
  }
}

export async function authorizeResumeMaterialWrite(
  principal: ExecutionPrincipal,
  request: ResumeMaterialWriteRequest,
  authorization?: ResumeMaterialWriteAuthorization,
): Promise<ResumeMaterialSourceBinding | null> {
  if (authorization?.entryPoint === "cv_page" && request.toolName === "import_resume") return null;
  if (authorization?.entryPoint !== "agent_run") throw denied("缺少可信用途授权");
  const args = authorization.args;
  const actual = request.toolName === "import_resume"
    ? { source: request.input.source || "paste" }
    : { name: request.input.name?.trim() || "", roleCategory: request.input.roleCategory.trim(),
      visibility: request.input.visibility || "private", tags: request.input.tags || [], notes: request.input.notes || "" };
  const approved = request.toolName === "import_resume"
    ? { source: args.source || "paste" }
    : { name: String(args.name || "").trim(), roleCategory: String(args.role_category || args.roleCategory || "").trim(),
      visibility: args.visibility || "private", tags: args.tags || [], notes: args.notes || "" };
  if (JSON.stringify(actual) !== JSON.stringify(approved)) throw denied("写入详情与审批参数不匹配");
  const text = request.toolName === "import_resume" ? request.input.text : request.input.resumeText;
  const images = request.toolName === "import_resume" ? request.input.originalImages || [] : [];
  return readRunMaterialBinding(principal, request.toolName, text, images, authorization, true);
}

export function matchesResumeMaterialSourceBinding(value: unknown, expected: ResumeMaterialSourceBinding): boolean {
  const candidate = record(value);
  return Object.entries(expected).every(([key, entry]) => candidate[key] === entry);
}

export async function bindResumeMaterialToolArgs(
  principal: ExecutionPrincipal,
  toolName: "import_resume" | "save_reference_resume",
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<Record<string, unknown>> {
  const text = String(toolName === "import_resume" ? args.text || "" : args.resume_text || "").trim();
  if (!text) throw denied("缺少来源正文");
  const images = Array.isArray(args.originalImages) ? args.originalImages as string[] : [];
  const binding = await readRunMaterialBinding(principal, toolName, text, images, { entryPoint: "agent_run", context, args }, false);
  return { ...args, source_artifact_id: binding.sourceArtifactId, source_hash: binding.sourceHash, subject: binding.subject };
}

async function readRunMaterialBinding(
  principal: ExecutionPrincipal,
  toolName: "import_resume" | "save_reference_resume",
  text: string,
  originalImages: string[],
  authorization: Extract<ResumeMaterialWriteAuthorization, { entryPoint: "agent_run" }>,
  requireApproval: boolean,
): Promise<ResumeMaterialSourceBinding> {
  const { context, args } = authorization;
  if (context.principal.userId !== principal.userId || !context.allowlist.includes(toolName)) throw denied("材料 owner 或工具权限不匹配");
  const runtime = getDurableAgentRuntime();
  const run = await runtime.getRun(principal, context.runId);
  if (!run || run.userId !== principal.userId || !context.workerId || run.ownerId !== context.workerId
    || run.fencingToken !== context.fencingToken || !["running", "recovering"].includes(run.status)
    || !run.leaseExpiresAt || Date.parse(run.leaseExpiresAt) <= Date.now()) throw denied("当前 Worker 或任务授权已失效");
  const contract = run.contract as AgentTaskContract | null;
  const decision = evaluateToolGovernance({ toolName, params: args, taskContract: contract, agentId: run.agentId });
  if (!contract || !decision.allowed) throw denied(decision.reason || "任务用途不允许此材料写入");
  if (contract.routing?.allowedTools && !contract.routing.allowedTools.includes(toolName)) throw denied("任务工具范围不允许此材料写入");
  const requestedText = toolName === "import_resume" ? args.text : args.resume_text;
  if (typeof requestedText !== "string" || requestedText.trim() !== text.trim()) throw denied("写入正文与审批参数不匹配");
  if (JSON.stringify(originalImages) !== JSON.stringify(Array.isArray(args.originalImages) ? args.originalImages : [])) throw denied("图片与审批参数不匹配");
  const subject = toolName === "import_resume" ? "self" : "third_party";
  if (args.subject !== undefined && args.subject !== subject) throw denied("材料主体与用途不匹配");
  const scope = createToolGateScope(toolName, args, "high");
  if (requireApproval && requiresUserWriteApproval(toolName, args, contract)) {
    await withAgentToolWriteScope(context, toolName, args, async () => undefined);
  } else if (requireApproval && !await runtime.isGateApproved(principal, run.id, scope)) throw denied("缺少当前材料与参数的精确批准");
  const checkpoint = await runtime.getLatestCheckpoint(principal, run.id);
  if (!checkpoint || checkpoint.userId !== principal.userId) throw denied("缺少当前材料检查点");
  const attachment = record(checkpoint.context.attachmentMaterial);
  const intake = record(attachment.intake);
  let sourceArtifactId: string;
  let sourceHash: string;
  if (intake.extractedText === text.trim()) {
    const images = attachment.images;
    if (attachment.userId !== principal.userId || attachment.runId !== run.id || intake.documentType !== "resume"
      || !Array.isArray(images) || !images.length || images.some((image) => typeof image !== "string")) throw denied("附件归属或类型不匹配");
    sourceHash = createHash("sha256").update(images.join("\n")).digest("hex");
    if (attachment.sourceHash !== sourceHash || originalImages.length && JSON.stringify(originalImages) !== JSON.stringify(images)) throw denied("附件来源校验失败");
    sourceArtifactId = String(attachment.id || "");
  } else {
    if (originalImages.length) throw denied("图片来源未绑定");
    const messages = Array.isArray(checkpoint.context.conversationMessages) ? checkpoint.context.conversationMessages.map(record) : [];
    const matches = messages.filter((message) => message.role === "user" && typeof message.content === "string"
      && message.content.includes(text.trim()) && (!args.source_artifact_id || (message.id || message.itemId) === args.source_artifact_id));
    const source = matches.at(-1);
    if (!source) throw denied("正文不属于当前用户提供的来源材料");
    sourceArtifactId = String(source.id || source.itemId || "");
    sourceHash = stableResumeHash(String(source.content));
  }
  if (!sourceArtifactId || args.source_artifact_id !== undefined && args.source_artifact_id !== sourceArtifactId
    || args.source_hash !== undefined && args.source_hash !== sourceHash) throw denied("材料 ID 或 hash 不匹配");
  return { ownerUserId: principal.userId, runId: run.id, subject, sourceArtifactId, sourceHash, textHash: stableResumeHash(text.trim()),
    approvalScopeHash: createToolGateScope(toolName, { ...args, source_artifact_id: sourceArtifactId, source_hash: sourceHash, subject }, "high") };
}

function denied(reason: string): ResumeMaterialAuthorizationError {
  return new ResumeMaterialAuthorizationError("简历材料写入授权失败：" + reason);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
