import { createHash, randomUUID } from "crypto";
import { assertToolAttemptIdentity, hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";
import { bindToolResult, invalidToolReceipt } from "@/lib/agent/runtime/tool-result-binding";
import type { ToolRegistry } from "@/lib/agent/tools/registry";
import type {
  ToolCapability,
  ToolResult,
} from "@/lib/agent/tools/types";
import type {
  AgentRunGate,
  AgentRunSnapshot,
  ExecutionPrincipal,
  OpenAgentRunGateCommand,
} from "@/lib/agent/runtime/durable-agent-run";
import { contextToolAllowed, contextToolSources, intersectContextReadScopes, isRestrictedContextReadScope, unrestrictedContextReadScope, type ContextReadScope } from "@/lib/agent/context-read-scope";
import { assertAgentSourceRead, currentAgentReadScope, withAgentReadScope } from "@/lib/server/agent-read-scope";
import type { AgentRuntimeObservation, ToolEffectState } from "@/lib/agent/runtime/observation";
import { createToolGateScope } from "@/lib/agent/runtime/run-gate";
import { requiresUserWriteApproval } from "@/lib/agent/tool-governance";
import type { AgentTaskContract } from "@/lib/agent/task-contract";
import { toolWriteSourceBinding, type ToolWriteRuntime } from "@/lib/server/agent-write-authorization";
import type {
  AgentBackgroundJobService,
  AgentBackgroundJobSnapshot,
} from "@/lib/agent/runtime/agent-background-job";

export type ToolAttemptStatus =
  | "intent_recorded"
  | "running"
  | "reconciling"
  | "succeeded"
  | "denied"
  | "failed"
  | "waiting_user"
  | "cancelled";

export interface ToolAttemptRecord {
  id: string;
  runId: string;
  userId: string;
  sequence: number;
  toolName: string;
  args?: Record<string, unknown>;
  argsHash: string;
  idempotencyKey: string;
  capability: ToolCapability | null;
  status: ToolAttemptStatus;
  effectState: ToolEffectState;
  result: ToolResult | null;
  observation: AgentRuntimeObservation | null;
  workerId: string;
  fencingToken: number;
  createdAt: string;
  updatedAt: string;
}

export interface BeginToolAttemptInput {
  principal: ExecutionPrincipal;
  runId: string;
  workerId: string;
  fencingToken: number;
  toolName: string;
  args: Record<string, unknown>;
  argsHash: string;
  idempotencyKey: string;
  legacyIdempotencyKey?: string;
  capability: ToolCapability | null;
}

export interface ToolAttemptStore {
  beginAttempt(input: BeginToolAttemptInput): Promise<{ attempt: ToolAttemptRecord; replayed: boolean }>;
  markAttemptRunning(
    attemptId: string,
    input: { workerId: string; fencingToken: number; effectState: ToolEffectState },
  ): Promise<ToolAttemptRecord>;
  finishAttempt(
    attemptId: string,
    input: Pick<ToolAttemptRecord, "workerId" | "fencingToken" | "status" | "effectState" | "result" | "observation">,
  ): Promise<ToolAttemptRecord>;
  listUncertainAttempts?(
    principal: ExecutionPrincipal,
    runId: string,
  ): Promise<ToolAttemptRecord[]>;
  /**
   * N-23：用户选择“放弃并继续”后，同一工具+参数不能再被原样重跑。
   * 该记录必须落库，否则 worker 重启后进程内集合丢失，恢复时会重跑已放弃的写操作。
   */
  listAbandonedAttempts?(
    principal: ExecutionPrincipal,
    runId: string,
  ): Promise<ToolAttemptRecord[]>;
}

const ABANDONED_RETRY_MARKER = "abandonedRetry";

function abandonedRetryKey(runId: string, toolName: string, argsHash: string): string {
  return `${runId}:${toolName}:${argsHash}`;
}

function isAbandonedRetryResult(result: ToolResult | null | undefined): boolean {
  const data = result?.data;
  return Boolean(data && typeof data === "object" && !Array.isArray(data)
    && (data as Record<string, unknown>)[ABANDONED_RETRY_MARKER] === true);
}

export type ToolAttemptRunOwnershipResolver = (
  runId: string,
  userId: string,
) => AgentRunSnapshot | null | Promise<AgentRunSnapshot | null>;

export interface ExecuteGovernedToolAttemptInput {
  principal: ExecutionPrincipal;
  runId: string;
  conversationId?: number | null;
  workerId: string;
  fencingToken: number;
  toolName: string;
  args: Record<string, unknown>;
  requestedArgsHash?: string;
  allowlist: readonly string[];
  idempotencyKey?: string;
  /** Exact scope hash of an already-approved Run Gate; bypasses arg-drift re-hashing. */
  approvedGateScopeHash?: string;
  captureRequestId?: string;
  policyDenial?: ToolResult;
  signal?: AbortSignal;
  taskContract?: Partial<AgentTaskContract>;
  contextReadScope?: ContextReadScope;
  latestUserInput?: string;
}

export interface GovernedToolAttemptOutcome {
  attempt: ToolAttemptRecord;
  runDirective: "continue" | "recover" | "wait_user";
  observation: AgentRuntimeObservation | null;
}

export interface ToolRunGateRuntime {
  getRun?: ToolWriteRuntime["getRun"];
  getLatestCheckpoint?: ToolWriteRuntime["getLatestCheckpoint"];
  listContextInputs?: ToolWriteRuntime["listContextInputs"];
  openGate(command: OpenAgentRunGateCommand): Promise<AgentRunGate>;
  isGateApproved(
    principal: ExecutionPrincipal,
    runId: string,
    scopeHash: string,
  ): Promise<boolean>;
  isGateDenied(
    principal: ExecutionPrincipal,
    runId: string,
    scopeHash: string,
  ): Promise<boolean>;
}

export class GovernedToolAttemptExecutor {
  /** Per-run write generation: bumped after a successful write so read tools stop replaying pre-write snapshots. */
  private readonly writeEpochs = new Map<string, number>();
  /** N-23: attempts the user explicitly abandoned; do not re-dispatch them in this process. */
  private readonly abandonedRetries = new Set<string>();
  /** Runs whose persisted abandoned markers have been loaded; survives worker restarts via the store. */
  private readonly abandonedRetriesLoaded = new Set<string>();

  constructor(
    private readonly registry: ToolRegistry,
    private readonly store: ToolAttemptStore,
    private readonly backgroundJobs?: AgentBackgroundJobService,
    private readonly gates?: ToolRunGateRuntime,
  ) {}

  private noteWriteEffect(runId: string, capability: ToolCapability | null | undefined): void {
    if (capability?.idempotency === "none") return;
    this.writeEpochs.set(runId, (this.writeEpochs.get(runId) || 0) + 1);
  }

  /** N-23 持久化：把 attempt 里记录的“已放弃”标记加载进进程内集合，worker 重启后仍然生效。 */
  private async ensureAbandonedRetriesLoaded(principal: ExecutionPrincipal, runId: string): Promise<void> {
    if (this.abandonedRetriesLoaded.has(runId)) return;
    const attempts = await this.store.listAbandonedAttempts?.(principal, runId) || [];
    for (const attempt of attempts) {
      this.abandonedRetries.add(abandonedRetryKey(runId, attempt.toolName, attempt.argsHash || hashToolInput(attempt.args || {})));
    }
    this.abandonedRetriesLoaded.add(runId);
  }

  async reconcileOutstanding(input: {
    principal: ExecutionPrincipal;
    runId: string;
    workerId: string;
    fencingToken: number;
    signal?: AbortSignal;
    contextReadScope?: ContextReadScope;
    /** User explicitly chose "abandon and continue": unknown effects become failed, not blocked. */
    abandonUnknown?: boolean;
  }): Promise<{ resolved: number; unresolved: number; unresolvedAttempts: Array<{ id: string; toolName: string; effectState: string }> }> {
    const attempts = await this.store.listUncertainAttempts?.(input.principal, input.runId) || [];
    let resolved = 0;
    let unresolved = 0;
    const unresolvedAttempts: Array<{ id: string; toolName: string; effectState: string }> = [];
    for (const attempt of attempts) {
      assertToolAttemptIdentity(attempt, { ...input, toolName: attempt.toolName, argsHash: hashToolInput(attempt.args) });
      // A dispatched=false attempt has no side effect; it can never need reconciliation.
      if (attempt.effectState === "not_dispatched") {
        await this.store.finishAttempt(attempt.id, {
          workerId: input.workerId,
          fencingToken: input.fencingToken,
          status: "failed",
          effectState: "not_dispatched",
          result: attempt.result,
          observation: notExecutedObservation(attempt.toolName, attempt.id, "工具未分发，按未执行处理"),
        });
        resolved += 1;
        continue;
      }
      const outcome = await this.reconcileAttempt({
        principal: input.principal,
        runId: input.runId,
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        toolName: attempt.toolName,
        args: attempt.args || {},
        allowlist: [attempt.toolName],
        idempotencyKey: attempt.idempotencyKey,
        signal: input.signal,
        contextReadScope: input.contextReadScope || currentAgentReadScope(),
      }, attempt);
      if (outcome.attempt.effectState === "unknown") {
        if (input.abandonUnknown) {
          const abandonedResult: ToolResult = {
            success: false,
            data: { [ABANDONED_RETRY_MARKER]: true },
            error: "用户选择放弃该操作并继续",
            errorCategory: "permanent",
            recoverable: false,
          };
          await this.store.finishAttempt(attempt.id, {
            workerId: input.workerId,
            fencingToken: input.fencingToken,
            status: "failed",
            effectState: "unknown",
            result: abandonedResult,
            observation: unknownEffectObservation(attempt.toolName, attempt.id, "用户选择放弃该操作并继续"),
          });
          // 恢复后不要再把被放弃的工具原样重跑一遍（N-23）；标记同时写进 attempt，重启后仍可加载。
          this.abandonedRetries.add(abandonedRetryKey(input.runId, attempt.toolName, hashToolInput(attempt.args || {})));
          resolved += 1;
        } else {
          unresolved += 1;
          unresolvedAttempts.push({ id: attempt.id, toolName: attempt.toolName, effectState: outcome.attempt.effectState });
        }
      } else {
        resolved += 1;
      }
    }
    return { resolved, unresolved, unresolvedAttempts };
  }

  async execute(input: ExecuteGovernedToolAttemptInput): Promise<GovernedToolAttemptOutcome> {
    const inheritedScope = currentAgentReadScope();
    if (inheritedScope) input = { ...input, contextReadScope: intersectContextReadScopes(input.contextReadScope, inheritedScope) };
    const tool = this.registry.get(input.toolName);
    const argsHash = hashToolInput(input.args);
    // N-16 写后读：只读工具在同一轮内重放旧结果会让“写后读”看到写前快照。
    // 只读结果仍可复用（同一写入代际内），但本 Run 发生过成功写入后换 key，
    // 保证后续读取拿到新数据。
    const replayable = tool?.capability?.idempotency !== "none";
    const readEpoch = replayable ? 0 : (this.writeEpochs.get(input.runId) || 0);
    const legacyIdempotencyKey = replayable || readEpoch > 0
      ? input.idempotencyKey || stableHash({ runId: input.runId, toolName: input.toolName, argsHash })
      : undefined;
    const idempotencyKey = `tool:v2:${hashToolInput({ userId: input.principal.userId,
      runId: input.runId, requestId: input.idempotencyKey || null, toolName: input.toolName, argsHash })}${readEpoch > 0 ? `:e${readEpoch}` : ""}`;
    const begun = await this.store.beginAttempt({
      principal: input.principal,
      runId: input.runId,
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      toolName: input.toolName,
      args: input.args,
      argsHash,
      idempotencyKey,
      legacyIdempotencyKey,
      capability: tool?.capability || null,
    });
    assertToolAttemptIdentity(begun.attempt, { ...input, argsHash });

    const priorScope = begun.attempt.result?.contextReadScope || unrestrictedContextReadScope();
    const replayScopeMismatch = begun.replayed && isRestrictedContextReadScope(input.contextReadScope)
      && contextToolSources(input.toolName, input.args).length > 0
      && priorScope.allowedSources.some((source) => !input.contextReadScope!.allowedSources.includes(source));
    if (!contextToolAllowed(input.contextReadScope, input.toolName, input.args) || replayScopeMismatch
      || begun.replayed && (input.policyDenial || !input.allowlist.includes(input.toolName))) {
      if (input.contextReadScope) withAgentReadScope(input.principal.userId, input.contextReadScope, () => {
        for (const source of contextToolSources(input.toolName, input.args)) {
          try { assertAgentSourceRead(source, "governed-tool:" + input.toolName, input.principal.userId, begun.replayed); }
          catch { continue; }
        }
      });
      const result: ToolResult = input.policyDenial || { success: false, data: null,
        error: "当前资料读取范围不允许执行或复用此工具结果", errorCategory: "policy_denied", recoverable: true };
      const observation = governanceObservation(input.toolName, result.error!, begun.attempt.id);
      const denied = { ...begun.attempt, status: "denied" as const, effectState: "not_dispatched" as const, result, observation };
      const attempt = begun.replayed ? denied : await this.store.finishAttempt(begun.attempt.id, {
        workerId: input.workerId, fencingToken: input.fencingToken, status: denied.status,
        effectState: denied.effectState, result, observation,
      });
      return { attempt, runDirective: input.policyDenial?.errorCategory === "need_user_input" ? "wait_user" : "continue", observation };
    }

    const abandonedKey = abandonedRetryKey(input.runId, input.toolName, argsHash);
    if (!this.abandonedRetries.has(abandonedKey)) await this.ensureAbandonedRetriesLoaded(input.principal, input.runId);
    if (this.abandonedRetries.has(abandonedKey)) {
      const result: ToolResult = {
        success: false,
        data: null,
        error: "该操作已按你的选择放弃，本轮不再重试。请换一种方案，或如实说明这一步没有完成。",
        errorCategory: "permanent",
        recoverable: false,
      };
      const observation = governanceObservation(input.toolName, result.error!, begun.attempt.id);
      const denied = { ...begun.attempt, status: "denied" as const, effectState: "not_dispatched" as const, result, observation };
      const attempt = begun.replayed ? denied : await this.store.finishAttempt(begun.attempt.id, {
        workerId: input.workerId, fencingToken: input.fencingToken, status: denied.status,
        effectState: denied.effectState, result, observation,
      });
      return { attempt, runDirective: "continue", observation };
    }

    const userApprovalRequired = requiresUserWriteApproval(input.toolName, input.args, input.taskContract);
    const gateBinding = userApprovalRequired && this.gates?.getLatestCheckpoint && this.gates?.getRun
      ? { ...await toolWriteSourceBinding(this.gates as ToolWriteRuntime, input, input.taskContract, input.args), idempotencyKey, attemptId: begun.attempt.id }
      : undefined;
    const gateRequired = Boolean(
      this.gates
      && (userApprovalRequired
        || tool?.governance?.requiresUserConfirmation && requiresExactRunGate(input.toolName, input.args)),
    );
    const gateScopeHash = gateRequired
      ? createToolGateScope(input.toolName, input.args, tool?.capability?.risk || "high", gateBinding)
      : "";
    const effectiveGateScopeHash = input.approvedGateScopeHash || gateScopeHash;
    const gateApproved = gateRequired
      ? await this.gates!.isGateApproved(input.principal, input.runId, effectiveGateScopeHash)
      : false;
    const gateDenied = gateRequired
      ? await this.gates!.isGateDenied(input.principal, input.runId, effectiveGateScopeHash)
      : false;

    if (gateDenied && !gateApproved) {
      const denialResult: ToolResult = {
        success: false,
        data: { scopeHash: gateScopeHash },
        error: "用户已拒绝此操作",
        errorCategory: "need_user_input",
        recoverable: false,
        uiPayload: {
          type: "run_gate",
          runId: input.runId,
          toolName: input.toolName,
          risk: tool?.capability?.risk || "high",
          scopeHash: gateScopeHash,
          status: "denied",
        },
      };
      const observation = governanceObservation(input.toolName, denialResult.error || "用户已拒绝此操作", begun.attempt.id);
      const attempt = await this.store.finishAttempt(begun.attempt.id, {
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        status: "denied",
        effectState: "not_dispatched",
        result: denialResult,
        observation,
      });
      return { attempt, runDirective: "continue", observation };
    }
    const gateExpired = typeof begun.attempt.result?.uiPayload?.request === "object"
      && Date.parse(String((begun.attempt.result.uiPayload.request as Record<string, unknown>).expiresAt || "")) <= Date.now();
    const gateScopeChanged = gateRequired && begun.attempt.result?.uiPayload?.scopeHash !== gateScopeHash;
    if (
      begun.replayed
      && ["succeeded", "denied", "failed", "waiting_user", "cancelled"].includes(begun.attempt.status)
      && !(begun.attempt.status === "waiting_user" && (gateApproved || gateExpired || gateScopeChanged))
    ) {
      if (begun.attempt.result?.success) for (const source of contextToolSources(input.toolName, input.args)) {
        if (priorScope.allowedSources.includes(source)) assertAgentSourceRead(source, "governed-tool:" + input.toolName, input.principal.userId, true);
      }
      const replayResult = await bindToolResult(begun.attempt.result || invalidToolReceipt(), begun.attempt, input.requestedArgsHash);
      const replayNeedsUserInput = !replayResult.success && replayResult.errorCategory === "need_user_input";
      const replayAttempt = { ...begun.attempt, result: replayResult,
        status: begun.attempt.status === "succeeded" && !replayResult.success ? "failed" as const : begun.attempt.status };
      return {
        attempt: replayAttempt,
        runDirective: replayNeedsUserInput ? "continue" : begun.attempt.status === "succeeded" && !replayResult.success ? "recover" : begun.attempt.status === "waiting_user"
          ? "wait_user"
          : begun.attempt.status === "failed"
            ? "recover"
            : "continue",
        observation: begun.attempt.observation,
      };
    }

    if (gateRequired && !gateApproved && input.allowlist.includes(input.toolName) && !input.policyDenial) {
      const gate = await this.gates!.openGate({
        runId: input.runId,
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        toolName: input.toolName,
        risk: tool?.capability?.risk || "high",
        scopeHash: gateScopeHash,
        request: {
          toolName: input.toolName,
          args: input.args,
          userVisibleName: tool?.governance?.userVisibleNameZh || input.toolName,
          ...(gateBinding ? { binding: gateBinding, attemptId: begun.attempt.id, idempotencyKey,
            expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString() } : {}),
        },
      });
      const result: ToolResult = {
        success: false,
        data: {
          gateId: gate.id,
          scopeHash: gate.scopeHash,
          toolName: input.toolName,
        },
        error: "该动作需要用户确认后才能执行",
        errorCategory: "need_user_input",
        recoverable: false,
        llmSummary: "已创建精确作用域的确认请求；请等待用户批准，不要改写参数或绕过确认。",
        uiPayload: {
          type: "run_gate",
          gateId: gate.id,
          runId: input.runId,
          toolName: input.toolName,
          risk: gate.risk,
          scopeHash: gate.scopeHash,
          status: gate.status,
          request: gate.request,
        },
      };
      const observation = governanceObservation(
        input.toolName,
        result.error || "该动作需要用户确认后才能执行",
        begun.attempt.id,
      );
      const attempt = await this.store.finishAttempt(begun.attempt.id, {
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        status: "waiting_user",
        effectState: "not_dispatched",
        result,
        observation,
      });
      return { attempt, runDirective: "wait_user", observation };
    }

    if (!input.allowlist.includes(input.toolName) || input.policyDenial) {
      const denialResult = input.policyDenial || {
        success: false,
        data: null,
        error: "当前 Agent Run 不允许这个动作",
        errorCategory: "permanent" as const,
        recoverable: true,
      };
      const observation = governanceObservation(
        input.toolName,
        denialResult.error || "当前 Agent Run 不允许这个动作",
        begun.attempt.id,
      );
      const attempt = await this.store.finishAttempt(begun.attempt.id, {
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        status: "denied",
        effectState: "not_dispatched",
        result: denialResult,
        observation,
      });
      return {
        attempt,
        runDirective: input.policyDenial?.errorCategory === "need_user_input" ? "wait_user" : "continue",
        observation,
      };
    }

    const writeAuthorization = gateRequired && gateApproved ? {
      scopeHash: gateScopeHash, toolName: input.toolName, argsHash, attemptId: begun.attempt.id,
      idempotencyKey, binding: gateBinding, risk: tool?.capability?.risk || "high",
    } : undefined;
    if (tool?.capability?.workerExecution === "background") {
      return this.executeBackground(input, begun.attempt, writeAuthorization);
    }

    if (
      begun.replayed
      && ["running", "reconciling"].includes(begun.attempt.status)
      && begun.attempt.effectState === "unknown"
      && begun.attempt.capability?.reconciliation !== "none"
    ) {
      return this.reconcileAttempt(input, begun.attempt);
    }

    const running = await this.store.markAttemptRunning(begun.attempt.id, {
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      effectState: tool?.capability?.reconciliation === "none" ? "not_dispatched" : "unknown",
    });

    const executedResult = await this.registry.execute(input.toolName, input.args, {
      principal: input.principal,
      runId: input.runId,
      conversationId: input.conversationId,
      allowlist: input.allowlist,
      signal: input.signal,
      requestId: begun.attempt.idempotencyKey,
      captureRequestId: input.captureRequestId,
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      taskContract: input.taskContract,
      contextReadScope: input.contextReadScope,
      latestUserInput: input.latestUserInput,
      writeAuthorization,
    });
    const result = await bindToolResult({ ...executedResult,
      contextReadScope: input.contextReadScope || unrestrictedContextReadScope() }, begun.attempt, input.requestedArgsHash);
    const uncertainWrite = !result.success
      && tool?.capability?.reconciliation !== "none"
      && result.errorCategory === "transient";
    if (uncertainWrite) {
      const observation: AgentRuntimeObservation = {
        category: "tool_transient",
        stage: "tool_dispatch",
        retryability: "retry",
        effectState: "unknown",
        fingerprint: `tool:${input.toolName}:unknown_effect`,
        userSafeSummary: "工具执行结果尚未确认，需要先对账",
        diagnosticRef: begun.attempt.id,
        recoveryCapabilities: ["reconcile"],
      };
      const attempt = await this.store.finishAttempt(begun.attempt.id, {
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        status: "reconciling",
        effectState: "unknown",
        result,
        observation,
      });
      return { attempt, runDirective: "recover", observation };
    }
    const awaitsGoalAdmission = input.toolName === "transfer_to_agent"
      && result.errorCategory === "need_user_input" && result.uiPayload?.admissionRequired === true;
    // F2-06：need_user_input（例如写前需用户确认轮次/时间）不是可恢复故障。
    // 标成 recover 会让模型重试同一调用，最终退化成“工具连续失败”的通用失败答复；
    // 交给 loop 的 degradeToUser 分支把确认问题原样抛给用户。
    const needsUserInput = !result.success && result.errorCategory === "need_user_input";
    const status: ToolAttemptStatus = awaitsGoalAdmission ? "waiting_user" : result.success ? "succeeded" : "failed";
    if (result.success) this.noteWriteEffect(input.runId, tool?.capability);
    const attempt = await this.store.finishAttempt(begun.attempt.id, {
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      status,
      effectState: result.success
        ? running.capability?.verification === "none" ? "not_executed" : "verified"
        : "not_executed",
      result,
      observation: null,
    });
    return {
      attempt,
      runDirective: awaitsGoalAdmission ? "wait_user" : needsUserInput ? "continue" : result.success ? "continue" : "recover",
      observation: null,
    };
  }

  private async reconcileAttempt(
    input: ExecuteGovernedToolAttemptInput,
    attemptRecord: ToolAttemptRecord,
  ): Promise<GovernedToolAttemptOutcome> {
        const reconciled = await this.registry.reconcile(input.toolName, input.args, {
        principal: input.principal,
          runId: input.runId,
          conversationId: input.conversationId,
        allowlist: input.allowlist,
        signal: input.signal,
        requestId: attemptRecord.idempotencyKey,
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        contextReadScope: input.contextReadScope,
      }, attemptRecord.result);
      if (reconciled.state === "verified") {
        const result = await bindToolResult(reconciled.result || attemptRecord.result || {
          success: true,
          data: { readBackVerified: true },
          errorCategory: "ok" as const,
          llmSummary: reconciled.summary,
        }, attemptRecord, input.requestedArgsHash);
        if (!result.success) {
          const observation = unknownEffectObservation(input.toolName, attemptRecord.id, result.error);
          const attempt = await this.store.finishAttempt(attemptRecord.id, { workerId: input.workerId,
            fencingToken: input.fencingToken, status: "reconciling", effectState: "unknown", result, observation });
          return { attempt, runDirective: "recover", observation };
        }
        const attempt = await this.store.finishAttempt(attemptRecord.id, {
          workerId: input.workerId,
          fencingToken: input.fencingToken,
          status: "succeeded",
          effectState: "verified",
          result,
          observation: null,
        });
        this.noteWriteEffect(input.runId, attemptRecord.capability);
        return { attempt, runDirective: "continue", observation: null };
      }
      if (reconciled.state === "not_executed") {
        const observation = notExecutedObservation(input.toolName, attemptRecord.id, reconciled.summary);
        const attempt = await this.store.finishAttempt(attemptRecord.id, {
          workerId: input.workerId,
          fencingToken: input.fencingToken,
          status: "failed",
          effectState: "not_executed",
          result: attemptRecord.result,
          observation,
        });
        return { attempt, runDirective: "recover", observation };
      }
      const observation = unknownEffectObservation(input.toolName, attemptRecord.id, reconciled.summary);
      const attempt = await this.store.finishAttempt(attemptRecord.id, {
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        status: "reconciling",
        effectState: "unknown",
        result: attemptRecord.result,
        observation,
      });
      return { attempt, runDirective: "recover", observation };
  }

  private async executeBackground(
    input: ExecuteGovernedToolAttemptInput,
    attempt: ToolAttemptRecord,
    writeAuthorization?: import("@/lib/server/agent-write-authorization").ToolWriteAuthorization,
  ): Promise<GovernedToolAttemptOutcome> {
    if (!this.backgroundJobs) {
      const observation = backgroundObservation(input.toolName, attempt.id, "后台作业运行时未配置");
      const failed = await this.store.finishAttempt(attempt.id, {
        workerId: input.workerId,
        fencingToken: input.fencingToken,
        status: "failed",
        effectState: "not_dispatched",
        result: { success: false, data: null, error: observation.userSafeSummary, errorCategory: "transient", recoverable: true },
        observation,
      });
      return { attempt: failed, runDirective: "recover", observation };
    }

    const running = await this.store.markAttemptRunning(attempt.id, {
          workerId: input.workerId,
          fencingToken: input.fencingToken,
          effectState: "not_dispatched",
        });
    const jobId = `tool-${attempt.id}`;
    await this.backgroundJobs.createJob(input.principal, {
      id: jobId,
      runId: input.runId,
      toolAttemptId: attempt.id,
      jobType: input.toolName,
      handle: {
        args: input.args,
        allowlist: [...input.allowlist],
        requestId: attempt.idempotencyKey,
        captureRequestId: input.captureRequestId,
        contextReadScope: input.contextReadScope,
        requestedArgsHash: input.requestedArgsHash,
        latestUserInput: input.latestUserInput,
        writeAuthorization,
      },
    });

    while (!input.signal?.aborted) {
      const job = await this.backgroundJobs.getJob(input.principal, jobId);
      if (!job) throw new Error("Background job not found");
      if (job.id !== jobId || job.runId !== input.runId || job.userId !== input.principal.userId
        || job.toolAttemptId !== attempt.id || job.jobType !== input.toolName
        || hashToolInput(job.handle.args) !== attempt.argsHash) throw new Error("Background tool receipt identity mismatch");
      if (job.status === "succeeded") return this.finishBackground(input, running, job);
      if (["failed", "cancelled"].includes(job.status)) return this.failBackground(input, running, job);
      await wait(50, input.signal);
    }

    const observation = backgroundObservation(input.toolName, attempt.id, "后台作业仍在运行，将从持久状态继续");
    return { attempt: running, runDirective: "recover", observation };
  }

  private async finishBackground(
    input: ExecuteGovernedToolAttemptInput,
    attempt: ToolAttemptRecord,
    job: AgentBackgroundJobSnapshot,
  ): Promise<GovernedToolAttemptOutcome> {
    let result = toolResultFromJob(job) || {
      success: false,
      data: null,
      error: "后台作业没有返回工具结果",
      errorCategory: "transient" as const,
      recoverable: true,
    };
    if (isRestrictedContextReadScope(input.contextReadScope) && contextToolSources(input.toolName, input.args).length > 0
      && (result.contextReadScope || unrestrictedContextReadScope()).allowedSources.some((source) => !input.contextReadScope!.allowedSources.includes(source))) {
      result = { success: false, data: null, error: "后台结果来自更宽的旧授权，不能复用", errorCategory: "policy_denied", recoverable: true };
    }
    result = await bindToolResult(result, attempt, input.requestedArgsHash);
    const uncertainWrite = !result.success && attempt.capability?.reconciliation !== "none"
      && result.errorCategory === "transient";
    const observation = result.success ? null : uncertainWrite
      ? unknownEffectObservation(input.toolName, attempt.id, result.error)
      : backgroundObservation(input.toolName, attempt.id, result.error || "后台工具执行失败");
    const finished = await this.store.finishAttempt(attempt.id, {
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      status: result.success ? "succeeded" : uncertainWrite ? "reconciling" : "failed",
      effectState: result.success
        ? attempt.capability?.verification === "none" ? "not_executed" : "verified"
        : uncertainWrite ? "unknown" : "not_executed",
      result,
      observation,
    });
    if (result.success) this.noteWriteEffect(input.runId, attempt.capability);
    return {
      attempt: finished,
      // need_user_input（如 JD 截断需补全）不是可恢复故障：交给 loop 把问题交给用户。
      runDirective: result.success || result.errorCategory === "need_user_input" ? "continue" : "recover",
      observation,
    };
  }

  private async failBackground(
    input: ExecuteGovernedToolAttemptInput,
    attempt: ToolAttemptRecord,
    job: AgentBackgroundJobSnapshot,
  ): Promise<GovernedToolAttemptOutcome> {
    const message = String(job.error.message || `后台作业 ${job.status}`);
    const observation = backgroundObservation(input.toolName, attempt.id, message);
    // 后台作业自己的结果可能带 need_user_input（例如 JD 截断需补全）；不能改写成 transient。
    const jobResult = toolResultFromJob(job);
    const result: ToolResult = jobResult?.success === false && jobResult.error
      ? jobResult
      : { success: false, data: null, error: message, errorCategory: "transient", recoverable: true };
    const failed = await this.store.finishAttempt(attempt.id, {
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      status: job.status === "cancelled" ? "cancelled" : "failed",
      effectState: "not_executed",
      result,
      observation,
    });
    return {
      attempt: failed,
      runDirective: result.errorCategory === "need_user_input" ? "continue" : "recover",
      observation,
    };
  }
}

function requiresExactRunGate(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName !== "scan_portals") return true;
  return args.confirmed === true || args.userConfirmed === true;
}

export class InMemoryToolAttemptStore implements ToolAttemptStore {
  private readonly attemptsById = new Map<string, ToolAttemptRecord>();
  private readonly attemptsByKey = new Map<string, ToolAttemptRecord>();
  private readonly sequenceByRun = new Map<string, number>();

  constructor(private readonly resolveRunOwnership?: ToolAttemptRunOwnershipResolver) {}

  async beginAttempt(input: BeginToolAttemptInput): Promise<{ attempt: ToolAttemptRecord; replayed: boolean }> {
    await this.assertRunOwnership(input.runId, input.principal.userId, input.workerId, input.fencingToken);
    const key = `${input.runId}:${input.idempotencyKey}`;
    const existing = this.attemptsByKey.get(key);
    if (existing) {
      assertToolAttemptIdentity(existing, input);
      return { attempt: cloneAttempt(existing), replayed: true };
    }
    const legacy = input.legacyIdempotencyKey
      ? this.attemptsByKey.get(`${input.runId}:${input.legacyIdempotencyKey}`) : undefined;
    if (legacy && legacy.toolName === input.toolName && legacy.argsHash === input.argsHash) {
      assertToolAttemptIdentity(legacy, input);
      return { attempt: cloneAttempt(legacy), replayed: true };
    }

    const now = new Date().toISOString();
    const sequence = (this.sequenceByRun.get(input.runId) || 0) + 1;
    this.sequenceByRun.set(input.runId, sequence);
    const attempt: ToolAttemptRecord = {
      id: randomUUID(),
      runId: input.runId,
      userId: input.principal.userId,
      sequence,
      toolName: input.toolName,
      args: { ...input.args },
      argsHash: input.argsHash,
      idempotencyKey: input.idempotencyKey,
      capability: input.capability ? { ...input.capability } : null,
      status: "intent_recorded",
      effectState: "not_dispatched",
      result: null,
      observation: null,
      workerId: input.workerId,
      fencingToken: input.fencingToken,
      createdAt: now,
      updatedAt: now,
    };
    this.attemptsById.set(attempt.id, attempt);
    this.attemptsByKey.set(key, attempt);
    return { attempt: cloneAttempt(attempt), replayed: false };
  }

  async finishAttempt(
    attemptId: string,
    patch: Pick<ToolAttemptRecord, "workerId" | "fencingToken" | "status" | "effectState" | "result" | "observation">,
  ): Promise<ToolAttemptRecord> {
    const attempt = this.attemptsById.get(attemptId);
    if (!attempt) throw new Error("Tool Attempt not found");
    await this.assertRunOwnership(attempt.runId, attempt.userId, patch.workerId, patch.fencingToken, attempt);
    Object.assign(attempt, patch, { updatedAt: new Date().toISOString() });
    return cloneAttempt(attempt);
  }

  async markAttemptRunning(
    attemptId: string,
    input: { workerId: string; fencingToken: number; effectState: ToolEffectState },
  ): Promise<ToolAttemptRecord> {
    const attempt = this.attemptsById.get(attemptId);
    if (!attempt) throw new Error("Tool Attempt not found");
    await this.assertRunOwnership(attempt.runId, attempt.userId, input.workerId, input.fencingToken, attempt);
    attempt.status = "running";
    attempt.effectState = input.effectState;
    attempt.workerId = input.workerId;
    attempt.fencingToken = input.fencingToken;
    attempt.updatedAt = new Date().toISOString();
    return cloneAttempt(attempt);
  }

  async listRunAttempts(runId: string): Promise<ToolAttemptRecord[]> {
    return Array.from(this.attemptsById.values())
      .filter((attempt) => attempt.runId === runId)
      .sort((left, right) => left.sequence - right.sequence)
      .map(cloneAttempt);
  }

  async listUncertainAttempts(principal: ExecutionPrincipal, runId: string): Promise<ToolAttemptRecord[]> {
    return Array.from(this.attemptsById.values())
      .filter((attempt) => attempt.runId === runId && attempt.userId === principal.userId)
      .filter((attempt) => ["running", "reconciling"].includes(attempt.status) && attempt.effectState === "unknown")
      .sort((left, right) => left.sequence - right.sequence)
      .map(cloneAttempt);
  }

  async listAbandonedAttempts(principal: ExecutionPrincipal, runId: string): Promise<ToolAttemptRecord[]> {
    return Array.from(this.attemptsById.values())
      .filter((attempt) => attempt.runId === runId && attempt.userId === principal.userId)
      .filter((attempt) => attempt.status === "failed" && attempt.effectState === "unknown"
        && isAbandonedRetryResult(attempt.result))
      .sort((left, right) => left.sequence - right.sequence)
      .map(cloneAttempt);
  }

  private async assertRunOwnership(
    runId: string,
    userId: string,
    workerId: string,
    fencingToken: number,
    attempt?: ToolAttemptRecord,
  ): Promise<void> {
    if (!this.resolveRunOwnership) return;
    const run = await this.resolveRunOwnership(runId, userId);
    const ownsRun = run?.ownerId === workerId && run.fencingToken === fencingToken;
    const ownsWaitingAttempt = run?.status === "waiting_user"
      && attempt?.workerId === workerId
      && attempt.fencingToken === fencingToken;
    if (!ownsRun && !ownsWaitingAttempt) throw new Error("Stale Tool Attempt owner");
  }
}

function governanceObservation(
  toolName: string,
  summary: string,
  diagnosticRef: string,
): AgentRuntimeObservation {
  return {
    category: "governance_denied",
    stage: "tool_policy",
    retryability: "replan",
    effectState: "not_dispatched",
    fingerprint: `governance:${toolName}:allowlist`,
    userSafeSummary: summary,
    diagnosticRef,
    recoveryCapabilities: ["safe_tool_replan"],
  };
}

function unknownEffectObservation(
  toolName: string,
  diagnosticRef: string,
  summary = "上一次工具执行结果尚未确认，需要先对账",
): AgentRuntimeObservation {
  return {
    category: "tool_transient",
    stage: "tool_replay",
    retryability: "retry",
    effectState: "unknown",
    fingerprint: `tool:${toolName}:interrupted_unknown_effect`,
    userSafeSummary: summary,
    diagnosticRef,
    recoveryCapabilities: ["reconcile"],
  };
}

function notExecutedObservation(
  toolName: string,
  diagnosticRef: string,
  summary: string,
): AgentRuntimeObservation {
  return {
    category: "tool_transient",
    stage: "tool_replay",
    retryability: "replan",
    effectState: "not_executed",
    fingerprint: `tool:${toolName}:reconciled_not_executed`,
    userSafeSummary: summary,
    diagnosticRef,
    recoveryCapabilities: ["safe_tool_replan"],
  };
}

function backgroundObservation(toolName: string, diagnosticRef: string, summary: string): AgentRuntimeObservation {
  return {
    category: "tool_transient",
    stage: "background_job",
    retryability: "retry",
    effectState: "not_dispatched",
    fingerprint: `background:${toolName}:${summary.toLowerCase().replace(/\d+/g, "#").slice(0, 80)}`,
    userSafeSummary: summary,
    diagnosticRef,
    recoveryCapabilities: ["retry"],
  };
}

function toolResultFromJob(job: AgentBackgroundJobSnapshot): ToolResult | null {
  const value = job.result.toolResult;
  return value && typeof value === "object" && !Array.isArray(value) ? value as ToolResult : null;
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function stableHash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function cloneAttempt(attempt: ToolAttemptRecord): ToolAttemptRecord {
  return {
    ...attempt,
    capability: attempt.capability ? { ...attempt.capability } : null,
    result: attempt.result ? { ...attempt.result } : null,
    observation: attempt.observation
      ? { ...attempt.observation, recoveryCapabilities: [...attempt.observation.recoveryCapabilities] }
      : null,
  };
}
