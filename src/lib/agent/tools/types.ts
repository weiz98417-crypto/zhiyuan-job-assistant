import type { AgentToolParam } from "@/types";
import type { VerifiedActionResult } from "@/lib/agent/verified-action";
import type { ToolGovernance } from "@/lib/agent/tool-governance";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import type { ContextReadScope } from "@/lib/agent/context-read-scope";

export interface ToolParameter {
  type: "string" | "number" | "boolean" | "object" | "array";
  required: boolean;
  description: string;
}

export type ToolRisk = "low" | "medium" | "high" | "critical";
export type ToolDeadlineClass = "foreground_read" | "verified_write" | "background";
export type ToolCancellation = "cooperative" | "after_dispatch_reconcile" | "not_cancellable";
export type ToolIdempotency = "none" | "request_key" | "natural_key";
export type ToolReconciliation = "none" | "read_back" | "status_poll" | "manual";
export type ToolVerification = "none" | "read_back" | "verified_action";
export type ToolWorkerExecution = "server" | "background" | "legacy";
export type ToolVisibility = "silent" | "progress" | "card" | "approval" | "user_safe" | "activity_only" | "admin_only" | "hidden";

export interface ToolPresentation {
  visibility: ToolVisibility;
  llmSummary?: string;
  label?: string;
  safeFallback?: string;
  payloadType?: string;
}

export interface ToolCapability {
  risk: ToolRisk;
  deadlineClass: ToolDeadlineClass;
  deadlineMs: number;
  cancellation: ToolCancellation;
  idempotency: ToolIdempotency;
  reconciliation: ToolReconciliation;
  verification: ToolVerification;
  backgroundCapable: boolean;
  workerExecution: ToolWorkerExecution;
}

export interface ToolExecutionContext {
  principal: ExecutionPrincipal;
  runId: string;
  conversationId?: number | null;
  allowlist: readonly string[];
  signal?: AbortSignal;
  requestId?: string;
  captureRequestId?: string;
  workerId?: string;
  fencingToken?: number;
  taskContract?: Partial<import("@/lib/agent/task-contract").AgentTaskContract>;
  contextReadScope?: ContextReadScope;
  /** 本轮用户原话；写前确认凭据只能在该原话是明确确认时兑换（F2-08）。 */
  latestUserInput?: string;
  writeAuthorization?: import("@/lib/server/agent-write-authorization").ToolWriteAuthorization;
}

export interface ToolReconciliationOutcome {
  state: "verified" | "not_executed" | "unknown";
  summary: string;
  result?: ToolResult;
}

/**
 * Tool result error category (modeled after OpenAI Assistants API status).
 * Tells the LLM and Agent Loop what to do next — no guessing.
 *
 * | Category          | Meaning           | Loop Action    | LLM Action          |
 * |-------------------|-------------------|----------------|---------------------|
 * | ok                | Success           | Continue       | Analyze & respond   |
 * | transient         | Temporary failure | autoRetry++    | Retry with new args |
 * | permanent         | Permanent failure | degradeToUser  | Tell user + suggest |
 * | need_user_input   | Needs user info   | wait for user  | Ask user directly   |
 * | policy_denied     | Unsafe action     | continue loop  | Choose a safe path  |
 */
export type ErrorCategory = "ok" | "transient" | "permanent" | "need_user_input" | "policy_denied";

export interface ToolResult {
  binding?: import("@/lib/agent/runtime/tool-result-binding").ToolResultBinding;
  success: boolean;
  contextReadScope?: ContextReadScope;
  /**
   * @deprecated Use llmSummary, uiPayload, or rawData instead.
   * Single-field data is being phased out in favor of triple-pipe architecture.
   */
  data: unknown;
  error?: string;
  /**
   * Error classification for intelligent retry/degrade decisions.
   * Set explicitly for new tools. Omitted for legacy tools — resolveErrorCategory
   * provides the fallback ("ok" for success, "permanent" for failure).
   * - "ok": success path.
   * - "transient": retry-safe (network timeout, rate limit).
   * - "permanent": do NOT retry (encoding error, file not found).
   * - "need_user_input": do NOT retry, ask user for more info.
   * - "policy_denied": do not dispatch this action; continue planning with allowed capabilities.
   */
  errorCategory?: ErrorCategory;
  /**
   * @deprecated Use errorCategory instead.
   * "transient" = recoverable:true, "permanent"/"need_user_input" = recoverable:false.
   */
  recoverable?: boolean;
  /** Hint for LLM on how to recover from the failure. Only used when recoverable is true. */
  retryHint?: string;
  /** If true, data._stream contains a ReadableStream for client-runner to read and yield events from. */
  _streaming?: boolean;

  // ── Triple-pipe architecture ──

  /** LLM context text: concise summary for decision-making. Default cap 800 chars. */
  llmSummary?: string;
  /** UI structured payload: rendered by React components, NOT fed to LLM context. */
  uiPayload?: Record<string, unknown>;
  /** Raw complete data for storage/logging. Falls back to uiPayload + llmSummary if absent. */
  rawData?: unknown;
  /** Machine-checkable evidence for durable mutations. Required for high-risk writes as tools migrate. */
  verifiedAction?: VerifiedActionResult;
  /** Explicit presentation policy for the user-facing projection. */
  presentation?: ToolPresentation;
}

export interface ToolDefinition<TParams = Record<string, unknown>> {
  name: string;
  description: string;
  category: "query" | "action";
  /** Keywords that hint this tool should be selected. Shown in LLM tool list as bias hints. */
  matchHints?: string[];
  parameters: Record<string, ToolParameter>;
  handler: (params: TParams, context?: ToolExecutionContext) => Promise<ToolResult>;
  reconcile?: (
    params: TParams,
    context: ToolExecutionContext,
    previousResult: ToolResult | null,
  ) => Promise<ToolReconciliationOutcome>;
  /**
   * @deprecated Use llmSummary field in ToolResult instead.
   * Falls back to this during migration when llmSummary is absent.
   */
  formatResult: (result: ToolResult) => string;
  /**
   * Build LLM context text from tool result. Default: returns result.llmSummary.
   * Only override if you need custom formatting beyond what llmSummary provides.
   */
  buildLLMSummary?: (result: ToolResult) => string;
  /** Max chars of llmSummary to feed into LLM context. Default 800 for search, 4000 for document tools. */
  toolCtxCap?: number;
  /** Centralized runtime governance metadata. Legacy tools may receive this from the governance registry. */
  governance?: ToolGovernance;
  /** Durable execution contract. Missing metadata keeps the tool out of model exposure. */
  capability?: ToolCapability;
  presentation?: ToolPresentation;
  /**
   * M3 loop protocol: the tool declares its own aftermath so the loop stays
   * generic. Missing outcome keeps legacy loop behavior.
   */
  outcome?: ToolOutcome;
}

export interface ToolOutcome {
  /** A successful call ends the run: the loop responds with llmSummary and stops. */
  terminal?: boolean;
  /** A successful call ends the run only when this predicate says the work is already done. */
  endRunWhen?: (result: ToolResult) => boolean;
  /** Text the loop replies with on terminal success (defaults to llmSummary/formatted). */
  terminalResponse?: (result: ToolResult) => string | undefined;
  /** A successful call pauses the run waiting for the next user turn. */
  waitsForUser?: (result: ToolResult) => boolean;
  /** The question to show the user when pausing (defaults to no extra text). */
  waitResponse?: (result: ToolResult) => string | undefined;
  /** Don't feed tool payload back into model context (download-style confirmations). */
  suppressLlmContext?: boolean;
  /** Per-tool instruction appended to the model context after the result. */
  followup?: string;
  /** 0.11.0-B: the tool delegates to a subagent; the loop emits subagent.* events around it. */
  subagentOf?: (params: Record<string, unknown>) => { delegationId: string; agentId: string; goal: string } | null;
}

// Re-export AgentToolParam for convenience (maps to ToolParameter)
export type { AgentToolParam };
