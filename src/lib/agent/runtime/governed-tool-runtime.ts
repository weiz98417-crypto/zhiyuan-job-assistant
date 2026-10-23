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
  policyDenial?: ToolResult;
  signal?: AbortSignal;
  taskContract?: { resumeEditMode?: "draft_only" | "propose" | "apply" };
  contextReadScope?: ContextReadScope;
}

export async function executeGovernedRuntimeTool(input: GovernedRuntimeToolInput): Promise<GovernedToolAttemptOutcome> {
  const requestedArgsHash = hashToolInput(input.args);
  if (!input.policyDenial && input.allowlist.includes(input.toolName) && input.toolName === "apply_resume_edit_proposal"
    && contextToolAllowed(intersectContextReadScopes(currentAgentReadScope(), input.contextReadScope || unrestrictedContextReadScope()), input.toolName, input.args)) {
    try {
      input = { ...input, args: await freezeResumeEditProposalForUser(input.principal, input.args) };
    } catch (error) {
      input = { ...input, policyDenial: { success: false, data: null, error: error instanceof Error ? error.message : "提案核对失败",
        errorCategory: "need_user_input", recoverable: false } };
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
    policyDenial: input.policyDenial,
    signal: input.signal,
    taskContract: input.taskContract,
    contextReadScope: input.contextReadScope,
  });
}

export function reconcileGovernedRuntimeTools(input: {
  principal: ExecutionPrincipal;
  runId: string;
  workerId: string;
  fencingToken: number;
  signal?: AbortSignal;
  contextReadScope?: ContextReadScope;
}): Promise<{ resolved: number; unresolved: number }> {
  return getExecutor().reconcileOutstanding(input);
}
