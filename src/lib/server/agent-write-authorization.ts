import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentTaskContract } from "@/lib/agent/task-contract";
import type { AgentRunCheckpoint, AgentRunInputRecord, AgentRunSnapshot, ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { evaluateToolGovernance, requiresUserWriteApproval, resolveToolEffectForCall } from "@/lib/agent/tool-governance";
import { hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";
import { createToolGateScope } from "@/lib/agent/runtime/run-gate";
import { getActionToolRisk, type DurableMutationTarget } from "@/lib/agent/tools/action-tool-risk";
import { isProfileFactRetractionParams } from "@/lib/agent/write-intent";
import type { TaskWriteDomain } from "@/lib/agent/task-operation";

export interface ToolWriteRuntime {
  getRun(principal: ExecutionPrincipal, runId: string): Promise<AgentRunSnapshot | null>;
  getLatestCheckpoint(principal: ExecutionPrincipal, runId: string): Promise<AgentRunCheckpoint | null>;
  isGateApproved(principal: ExecutionPrincipal, runId: string, scopeHash: string): Promise<boolean>;
  listContextInputs?(principal: ExecutionPrincipal, runId: string): Promise<AgentRunInputRecord[]>;
}

export interface ToolWriteAuthorization {
  scopeHash: string;
  toolName: string;
  argsHash: string;
  attemptId: string;
  idempotencyKey: string;
  binding?: Record<string, unknown>;
  risk?: string;
}

interface WriteExecution {
  context: ToolExecutionContext;
  toolName: string;
  args: Record<string, unknown>;
  contract?: Partial<AgentTaskContract>;
  runtime?: ToolWriteRuntime;
  auditViolations: string[];
}

const executions = new AsyncLocalStorage<WriteExecution>();

export class AgentWriteAuthorizationError extends Error {
  constructor(reason: string) {
    super("写入授权失败：" + reason);
    this.name = "AgentWriteAuthorizationError";
  }
}

export async function toolWriteSourceBinding(runtime: ToolWriteRuntime, context: Pick<ToolExecutionContext, "principal" | "runId">,
  contract?: Partial<AgentTaskContract>, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const checkpoint = await runtime.getLatestCheckpoint(context.principal, context.runId);
  const latestTurn = (await runtime.listContextInputs?.(context.principal, context.runId))?.at(-1);
  let storedOffer: Record<string, unknown> | null = null;
  let storedResume: unknown = null;
  if (typeof args.offerId === "number" && args.offerId > 0) {
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const row = await getDataRepositories().offers.get(args.offerId, context.principal.userId);
    if (!row) throw new AgentWriteAuthorizationError("Offer来源不存在或owner不匹配");
    storedOffer = Object.fromEntries(Object.entries(row).filter(([key]) => !["latest_report_id", "created_at", "updated_at"].includes(key)));
  }
  if (contract?.taskType === "jd_evaluation" && args.match_resume !== false && !context.principal.userId.startsWith("__invalid__")) {
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const row = await getDataRepositories().cv.get(context.principal.userId);
    storedResume = row ? { data: typeof row.data_json === "string" ? JSON.parse(row.data_json) : row.data_json,
      writeRevision: row.write_revision } : null;
  }
  return { schema: "tool-write-approval/v1", ownerUserId: context.principal.userId, runId: context.runId,
    sourceHash: hashToolInput({ material: { jdText: typeof args.jd_text === "string" ? args.jd_text : null,
      cvText: typeof args.cv_text === "string" ? args.cv_text : null, cvVersion: args.cv_version || null,
      offer: storedOffer }, attachmentMaterial: checkpoint?.context.attachmentMaterial || null,
      latestInput: latestTurn ? { id: latestTurn.id, content: latestTurn.content } : checkpoint?.context.latestInput || contract?.target || "",
      artifacts: contract?.journey?.artifacts || [], baseVersion: contract?.baseVersion || null, baseHash: contract?.baseHash || null, storedOffer, storedResume }) };
}

export function assertInteractiveWriteRequest(input: Record<string, unknown>): void {
  if (["runId", "agentRunId", "writeAuthorization", "approvalScopeHash", "taskContract"].some((key) => input[key] !== undefined)) {
    throw new AgentWriteAuthorizationError("Agent任务写入必须由持有有效审批凭证的Worker执行");
  }
}

export async function withAgentToolWriteScope<T>(context: ToolExecutionContext, toolName: string, args: Record<string, unknown>,
  operation: () => Promise<T>, suppliedRuntime?: ToolWriteRuntime): Promise<T> {
  const parent = executions.getStore();
  if (parent && (parent.context.principal.userId !== context.principal.userId || parent.context.runId !== context.runId)) {
    throw new AgentWriteAuthorizationError("不能替换当前执行主体或任务");
  }
  let runtime = suppliedRuntime;
  let contract = context.taskContract;
  {
    if (!runtime) {
      const factory = await import("@/lib/agent/runtime/runtime-factory");
      if (factory.isDurableAgentRuntimeAvailable()) runtime = factory.getDurableAgentRuntime();
    }
    if (runtime) {
      const run = await runtime.getRun(context.principal, context.runId);
      if (!run) throw new AgentWriteAuthorizationError("任务不存在或owner不匹配");
      if (["write", "high_risk_write", "export", "admin"].includes(resolveToolEffectForCall(toolName, args))) assertLiveWorker(run, context);
      contract = run!.contract as AgentTaskContract;
    }
  }
  if (requiresUserWriteApproval(toolName, args, contract) && !runtime) {
    throw new AgentWriteAuthorizationError("缺少可用的持久化 Agent Runtime，拒绝直接写入");
  }
  const execution = { context, toolName, args, contract, runtime, auditViolations: parent?.auditViolations || [] };
  await validateExecution(execution);
  return executions.run(execution, async () => {
    const result = await operation();
    if (execution.auditViolations.length) throw new AgentWriteAuthorizationError(execution.auditViolations.join("；"));
    return result;
  });
}

export async function assertAgentWriteAllowed(domain: TaskWriteDomain, target: DurableMutationTarget, userId?: string): Promise<void> {
  const execution = executions.getStore();
  if (!execution) return;
  const { context, contract, toolName, runtime } = execution;
  if (!userId || userId !== context.principal.userId) throw new AgentWriteAuthorizationError("写入owner不匹配");
  const audit = getActionToolRisk(toolName);
  if (!audit?.targets.includes(target)) {
    const violation = "工具风险声明遗漏实际写入：" + target;
    if (!execution.auditViolations.includes(violation)) execution.auditViolations.push(violation);
    throw new AgentWriteAuthorizationError(violation);
  }
  if (!runtime || !context.workerId || context.fencingToken === undefined) {
    throw new AgentWriteAuthorizationError("缺少可用的持久化 Agent Worker，拒绝直接写入");
  }
  const constraints = contract?.routing?.intentConstraints;
  // 撤回不是新增：会话级写禁令下仍允许 save_profile_facts 以撤回参数执行。
  const retractionExempt = toolName === "save_profile_facts"
    && constraints?.profileRetractAllowed === true
    && isProfileFactRetractionParams(execution.args);
  // 零起点草稿仅写 resume_drafts，不改正式 CV：用户在 draft_only 轮要求“暂不写入正式简历”时，
  // 放行 create_resume_draft 的 resume_proposal 草稿持久化，正式简历写入（domain="resume"）仍被严格禁止。
  const draftOnlyExempt = toolName === "create_resume_draft"
    && domain === "resume_proposal"
    && (contract?.resumeEditMode === "draft_only" || contract?.routing?.resumeEditMode === "draft_only")
    && !constraints?.forbiddenWriteDomains?.includes("resume_proposal");
  const forbidden = !retractionExempt && !draftOnlyExempt && (constraints?.writePolicy === "forbidden" || constraints?.forbiddenWriteDomains?.includes(domain)
    || domain === "profile" && constraints?.noProfileWrite || domain === "resume" && constraints?.noResumeWrite
    || domain === "reference_resume" && constraints?.noReferenceResumeWrite
    || constraints?.writePolicy === "proposal_only" && domain !== "resume_proposal");
  if (forbidden) throw new AgentWriteAuthorizationError("用户禁止写入" + domain);
  assertLiveWorker(await runtime.getRun(context.principal, context.runId), context);
  await validateExecution(execution);
  const draftCreation = (toolName === "create_resume_draft" || toolName === "optimize_resume_section")
    && domain === "resume_proposal";
  // 会话/草稿状态（定位草稿、面试 checkpoint 等）是 Run 的内部持久状态，不是用户数据写入；
  // “所有写入需审批”只约束用户数据，否则 preview_positioning 这类只写草稿的步骤会被审批门拦住。
  const internalStateWrite = target === "session";
  if (!draftCreation && !internalStateWrite
    && (constraints?.approvalAllWrites || constraints?.approvalWriteDomains?.includes(domain))) {
    if (!context.writeAuthorization) throw new AgentWriteAuthorizationError("派生写入缺少审批凭证");
  }
}

async function validateExecution(execution: WriteExecution): Promise<void> {
  const { context, toolName, args, contract, runtime } = execution;
  if (contract?.taskType) {
    const decision = evaluateToolGovernance({ toolName, params: args, taskContract: contract as AgentTaskContract });
    if (!decision.allowed) throw new AgentWriteAuthorizationError(decision.reason || "当前任务禁止此写入");
  }
  if (!requiresUserWriteApproval(toolName, args, contract)) return;
  const proof = context.writeAuthorization;
  if (!proof || !runtime || !context.workerId || !proof.attemptId || proof.toolName !== toolName
    || proof.argsHash !== hashToolInput(args) || proof.idempotencyKey !== context.requestId) {
    throw new AgentWriteAuthorizationError("缺少匹配当前动作的审批凭证");
  }
  const run = await runtime.getRun(context.principal, context.runId);
  assertLiveWorker(run, context);
  const binding = { ...await toolWriteSourceBinding(runtime, context, contract, args), idempotencyKey: proof.idempotencyKey, attemptId: proof.attemptId };
  const scopeHash = createToolGateScope(toolName, args, proof.risk || "high", binding);
  if (scopeHash !== proof.scopeHash || !await runtime.isGateApproved(context.principal, context.runId, scopeHash)) {
    throw new AgentWriteAuthorizationError("审批已失效或材料、参数已改变");
  }
  const postgres = await import("@/lib/postgres");
  if (postgres.getDatabaseDriver() === "postgres" && postgres.isPostgresConfigured()) {
    const attempt = await postgres.withPostgresClient(async (client) => (await client.query(`
      SELECT 1 FROM agent_tool_attempts WHERE id=$1 AND run_id=$2 AND user_id=$3 AND tool_name=$4
        AND args_hash=$5 AND idempotency_key=$6 AND status='running' AND owner_id=$7 AND fencing_token=$8
    `, [proof.attemptId, context.runId, context.principal.userId, toolName, proof.argsHash, proof.idempotencyKey,
      context.workerId, context.fencingToken])).rows[0]);
    if (!attempt) throw new AgentWriteAuthorizationError("审批凭证不属于正在执行的精确操作");
  }
}

function assertLiveWorker(run: AgentRunSnapshot | null, context: ToolExecutionContext): void {
  if (!run || run.userId !== context.principal.userId || run.ownerId !== context.workerId
    || run.fencingToken !== context.fencingToken || !["running", "recovering"].includes(run.status)
    || !run.leaseExpiresAt || Date.parse(run.leaseExpiresAt) <= Date.now()) {
    throw new AgentWriteAuthorizationError("任务或Worker租约已失效");
  }
}
