import registry from "@/lib/agent/tools";
import type { ToolResult } from "@/lib/agent/tools/types";
import { bindResumeMaterialToolArgs } from "@/lib/server/resume-material-authorization";
import {
  GovernedToolAttemptExecutor,
  type GovernedToolAttemptOutcome,
} from "@/lib/agent/runtime/governed-tool-attempt";
import { PostgresToolAttemptStore } from "@/lib/agent/runtime/postgres-tool-attempt-store";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { contextToolAllowed, intersectContextReadScopes, unrestrictedContextReadScope, type ContextReadScope } from "@/lib/agent/context-read-scope";
import { currentAgentReadScope } from "@/lib/server/agent-read-scope";
import { AgentBackgroundJobService } from "@/lib/agent/runtime/agent-background-job";
import { PostgresAgentBackgroundJobStore } from "@/lib/agent/runtime/postgres-background-job-store";
import { getDurableAgentRuntime } from "@/lib/agent/runtime/runtime-factory";
import { hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";
import { freezeResumeEditProposalForUser } from "@/lib/server/resume-edit-proposal-service";
import { freezeResumeDraftCommitForUser, hasResumeDraftCreationInRun } from "@/lib/server/resume-draft-service";
import { needsSupplementDraftBeforeCommit, shouldBlockResumeCommitForSupplement } from "@/lib/agent/resume-save-guard";
import type { AgentTaskContract } from "@/lib/agent/task-contract";
import { requiresUserWriteApproval } from "@/lib/agent/tool-governance";
import { JobDiscoveryPolicyError, resolveJobDiscoveryToolInput } from "@/lib/server/job-discovery-confirmation";

let executor: GovernedToolAttemptExecutor | null = null;

function getExecutor(): GovernedToolAttemptExecutor {
  if (!executor) {
    executor = new GovernedToolAttemptExecutor(
      registry,
      new PostgresToolAttemptStore(),
      new AgentBackgroundJobService(new PostgresAgentBackgroundJobStore()),
      getDurableAgentRuntime(),
    );
  }
  return executor;
}

export interface GovernedRuntimeToolInput {
  principal: ExecutionPrincipal;
  runId: string;
  conversationId?: number | null;
  workerId: string;
  fencingToken: number;
  toolName: string;
  args: Record<string, unknown>;
  allowlist: readonly string[];
  requestId?: string;
  captureRequestId?: string;
  approvedGateScopeHash?: string;
  policyDenial?: ToolResult;
  signal?: AbortSignal;
  taskContract?: Partial<AgentTaskContract>;
  contextReadScope?: ContextReadScope;
  latestUserInput?: string;
}

export async function executeGovernedRuntimeTool(input: GovernedRuntimeToolInput): Promise<GovernedToolAttemptOutcome> {
  const requestedArgsHash = hashToolInput(input.args);
  if (!input.policyDenial && input.toolName === "scan_portals" && input.allowlist.includes(input.toolName)
    && !/换一批|再来一批|下一批|换几个|换一组/.test(String(input.args.query || ""))) {
    try {
      input = { ...input, captureRequestId: input.captureRequestId || input.requestId,
        args: await resolveJobDiscoveryToolInput(input.args, { ...input }) };
    } catch (error) {
      // 有确认凭据但读不到历史卡片属于策略拒绝（不能按确认执行，也不能把模型参数
      // 当成新条件）；只有需要用户补条件时才是 need_user_input。
      const policyDenied = error instanceof JobDiscoveryPolicyError;
      input = { ...input, policyDenial: { success: false, data: null, error: error instanceof Error ? error.message : "岗位条件核对失败",
        errorCategory: policyDenied ? "policy_denied" : "need_user_input", recoverable: false } };
    }
  }
  if (!input.policyDenial && input.allowlist.includes(input.toolName) && input.toolName === "evaluate_jd_full"
    && requiresUserWriteApproval(input.toolName, input.args, input.taskContract)) {
    try {
      const { freezeJDEvaluationForApproval } = await import("@/lib/server/durable-jd-evaluation");
      const args = input.args;
      const frozen = await freezeJDEvaluationForApproval(input.principal, { jdText: String(args.jd_text || ""),
        jdUrl: String(args.jd_url || ""), images: Array.isArray(args.images) ? args.images as string[] : undefined,
        cvText: String(args.cv_text || ""), cvVersion: typeof args.cv_version === "string" ? args.cv_version : undefined,
        matchResume: typeof args.match_resume === "boolean" ? args.match_resume : undefined,
        targetCompany: typeof args.target_company === "string" ? args.target_company : undefined }, input.signal);
      input = { ...input, args: { ...args, jd_text: frozen.jdText, target_company: frozen.targetCompany,
        match_resume: frozen.matchResume, cv_text: frozen.cvText, cv_version: frozen.cvVersion } };
    } catch (error) {
      input = { ...input, policyDenial: { success: false, data: null, error: error instanceof Error ? error.message : "审批前材料冻结失败",
        errorCategory: "need_user_input", recoverable: false } };
    }
  }
  if (!input.policyDenial && input.allowlist.includes(input.toolName) && input.toolName === "apply_resume_edit_proposal"
    && contextToolAllowed(intersectContextReadScopes(currentAgentReadScope(), input.contextReadScope || unrestrictedContextReadScope()), input.toolName, input.args)) {
    try {
      input = { ...input, args: await freezeResumeEditProposalForUser(input.principal, input.args) };
    } catch (error) {
      input = { ...input, policyDenial: { success: false, data: null, error: error instanceof Error ? error.message : "提案核对失败",
        errorCategory: "need_user_input", recoverable: false } };
    }
  }
  if (!input.policyDenial && input.allowlist.includes(input.toolName) && input.toolName === "commit_resume_draft"
    && contextToolAllowed(intersectContextReadScopes(currentAgentReadScope(), input.contextReadScope || unrestrictedContextReadScope()), input.toolName, input.args)) {
    const latestUserInput = String(input.latestUserInput || "");
    const blockedBySupplement = needsSupplementDraftBeforeCommit(latestUserInput)
      && shouldBlockResumeCommitForSupplement(
        latestUserInput,
        await hasResumeDraftCreationInRun(input.principal, input.runId),
      );
    if (blockedBySupplement) {
      // F-03：同一轮“补充手机/邮箱/公司/学校 + 提交”时，提交前必须先有本轮的
      // create_resume_draft。否则会把补充前的旧草稿冻结成第一个 Gate，用户批准
      // 后才补出第二版，出现两个 Gate。
      input = { ...input, policyDenial: {
        success: false,
        data: null,
        error: "本轮还包含要写入简历草稿的补充字段。请先调用 create_resume_draft 把补充内容更新到草稿，再提交；不要直接提交补充前的旧草稿。",
        errorCategory: "need_user_input",
        recoverable: false,
      } };
    } else {
      try {
        const frozen = await freezeResumeDraftCommitForUser(input.principal, input.args);
        input = { ...input, args: { ...frozen } };
      } catch (error) {
        input = { ...input, policyDenial: { success: false, data: null, error: error instanceof Error ? error.message : "基础简历草稿核对失败",
          errorCategory: "need_user_input", recoverable: false } };
      }
    }
  }
  if (!input.policyDenial && (input.toolName === "import_resume" || input.toolName === "save_reference_resume")) {
    try {
      input = { ...input, args: await bindResumeMaterialToolArgs(input.principal, input.toolName, input.args, {
        principal: input.principal, runId: input.runId, workerId: input.workerId, fencingToken: input.fencingToken,
        allowlist: input.allowlist, signal: input.signal,
      }) };
    } catch (error) {
      input = { ...input, policyDenial: { success: false, data: null, error: error instanceof Error ? error.message : "材料授权失败",
        errorCategory: "policy_denied", recoverable: false } };
    }
  }
  return getExecutor().execute({
    principal: input.principal,
    runId: input.runId,
    conversationId: input.conversationId,
    workerId: input.workerId,
    fencingToken: input.fencingToken,
    toolName: input.toolName,
    args: input.args,
    requestedArgsHash,
    allowlist: input.allowlist,
    idempotencyKey: input.requestId,
    captureRequestId: input.captureRequestId,
    approvedGateScopeHash: input.approvedGateScopeHash,
    policyDenial: input.policyDenial,
    signal: input.signal,
    taskContract: input.taskContract,
    contextReadScope: input.contextReadScope,
    latestUserInput: input.latestUserInput,
  });
}

export function reconcileGovernedRuntimeTools(input: {
  principal: ExecutionPrincipal;
  runId: string;
  workerId: string;
  fencingToken: number;
  signal?: AbortSignal;
  contextReadScope?: ContextReadScope;
  abandonUnknown?: boolean;
}): Promise<{ resolved: number; unresolved: number; unresolvedAttempts: Array<{ id: string; toolName: string; effectState: string }> }> {
  return getExecutor().reconcileOutstanding(input);
}
