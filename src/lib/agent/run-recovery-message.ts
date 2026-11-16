import type { AgentMessage } from "@/types";
import type { AgentRunSnapshot } from "@/lib/agent/runtime/durable-agent-run";

// Single source of truth for internal failure copy (ticket 11 Q3). Generators
// register their exact output; the shared prefix list also covers historical
// messages and cross-process reads (web projection never sees worker registrations).
export const INTERNAL_FAILURE_NOTICE_PREFIXES = [
  "本次任务未成功完成",
  "本次任务已结束，但没有收到可展示的回复",
  "操作未能完成：",
  "AI 请求失败:",
  "抱歉，操作未能完成。请换个方式提问或稍后重试。",
  "这次操作未能完成。",
  "这次处理还没有完成。你可以继续补充信息或告诉我下一步要做什么",
  "这次回复包含尚未得到你的陈述支持的判断",
  "这次无法完成回复的事实核对",
  "本轮未能生成有效",
  "这轮没有生成可展示的回复。你的原始消息已保留",
  "工具连续失败",
  "工具自动重试达到上限",
  "达到处理上限",
  "模型回复未完整生成",
  "模型返回的工具调用协议不完整",
  "模型未返回可展示的答案",
  "模型回复包含敏感凭据",
  "模型响应中断",
  "Resume diagnosis model returned an empty response",
  "所有模型均不可用",
] as const;

const registeredInternalNotices = new Set<string>();

export function registerInternalFailureNotice<T extends string>(text: T): T {
  registeredInternalNotices.add(text.trim());
  return text;
}

export function isInternalFailureNotice(content: string): boolean {
  const trimmed = content.trim();
  return registeredInternalNotices.has(trimmed)
    || INTERNAL_FAILURE_NOTICE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function shortRunId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8);
}

export function buildRunRecoveryMessage(run: AgentRunSnapshot): string {
  const continuation = ["queued", "running", "recovering", "verifying", "cancel_requested"].includes(run.status)
    ? "Worker 会从最近的安全检查点继续；查看状态或关闭页面都不会重跑或取消它。"
    : run.status === "waiting_user"
      ? "这次运行正在等待你的补充信息或精确批准，提交后会继续同一个 Run。"
      : "这次运行已经进入终态，不会重复执行历史写入动作。";
  return [
    `已查看 Agent run #${shortRunId(run.id)} 的运行状态。`,
    `任务：${run.taskType || "unknown"}，状态：${run.status}。`,
    `快照版本：${run.snapshotVersion}，事件游标：${run.eventCursor}。`,
    continuation,
  ].join("\n");
}

export function upsertRunRecoveryStatusMessage(
  messages: AgentMessage[],
  runId: string,
  content: string,
  timestamp: string,
): AgentMessage[] {
  const recoveryKey = `agent-run-recovery:${runId}`;
  const nextMessage: AgentMessage = {
    role: "assistant",
    content,
    timestamp,
    toolName: "agent_run_status",
    toolResult: { type: "agent_run_recovery_status", runId, recoveryKey },
  };

  let replaced = false;
  const next = messages.map((message) => {
    const result = message.toolResult;
    const existingKey = result && typeof result === "object" && "recoveryKey" in result
      ? String((result as Record<string, unknown>).recoveryKey || "")
      : "";
    if (existingKey !== recoveryKey) return message;
    replaced = true;
    return nextMessage;
  });

  return replaced ? next : [...messages, nextMessage];
}

export interface TerminalRunFailure {
  summary?: string;
  retryability?: string;
}

/** EXEC-004: user-visible fallback that is not in the internal-failure prefix list. */
export const DEFAULT_RUN_FAILURE_SUMMARY = "本轮未能完成，你的输入已保留。";

export function runFailureRetryHint(retryability?: string): string {
  return retryability === "never"
    ? "请先核对已完成的结果，避免重复写入。"
    : retryability === "wait_user"
      ? "请补充所需信息后重试。"
      : "原始输入已保留，可直接重试。";
}

/** EXEC-004: turn an empty/internal failure into a visible, safe terminal receipt. */
export function visibleTerminalFailure(failure?: TerminalRunFailure): TerminalRunFailure {
  if (!failure) return { summary: DEFAULT_RUN_FAILURE_SUMMARY, retryability: "retry" };
  if (failure.summary && !isInternalFailureNotice(failure.summary)) return failure;
  return { summary: DEFAULT_RUN_FAILURE_SUMMARY, retryability: failure.retryability };
}

/** Only an assistant reply after the current user turn suppresses a failure receipt. */
export function hasAssistantReplySinceLastUser(messages: AgentMessage[]): boolean {
  const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
  return messages.some((message, index) => index > lastUserIndex
    && message.role === "assistant"
    && !message.itemId?.startsWith("run-terminal:")
    && Boolean(message.content.trim()));
}

export function ensureTerminalRunFeedback(
  messages: AgentMessage[],
  run: { id: string; status: string; createdAt?: string; updatedAt?: string },
  timestamp: string,
  failure?: TerminalRunFailure,
): AgentMessage[] {
  if (run.status !== "failed" && run.status !== "succeeded") return messages;
  const itemId = `run-terminal:${run.id}`;
  const cleaned = messages.filter((message) => message.itemId !== itemId
    && !(message.role === "assistant" && isInternalFailureNotice(message.content)));
  // 票37 F10：失败终态给对应审批卡补失败回执，避免一直显示「已批准 · 正在继续」。
  const summary = run.status === "failed" ? (failure?.summary || "").trim() : "";
  const annotateGate = (status: string, failureSummary?: string) => cleaned.map((message) => {
    if (message.role !== "tool" || !message.toolResult || typeof message.toolResult !== "object" || Array.isArray(message.toolResult)) {
      return message;
    }
    const result = message.toolResult as Record<string, unknown>;
    const payload = result.uiPayload && typeof result.uiPayload === "object" && !Array.isArray(result.uiPayload)
      ? result.uiPayload as Record<string, unknown>
      : null;
    if (payload?.type !== "run_gate" || String(payload.runId || "") !== run.id || payload.status !== "approved") return message;
    return {
      ...message,
      toolResult: {
        ...result,
        uiPayload: {
          ...payload,
          status,
          ...(failureSummary ? { failureSummary, retryability: failure?.retryability || "replan" } : {}),
        },
      },
    };
  });
  if (run.status === "succeeded") {
    // P2：审批卡在工具成功后落到「已完成」，不再永久停在「已批准 · 正在继续」。
    const hasApprovedGate = cleaned.some((message) => {
      if (message.role !== "tool" || !message.toolResult || typeof message.toolResult !== "object" || Array.isArray(message.toolResult)) return false;
      const result = message.toolResult as Record<string, unknown>;
      const payload = result.uiPayload && typeof result.uiPayload === "object" && !Array.isArray(result.uiPayload)
        ? result.uiPayload as Record<string, unknown>
        : null;
      return payload?.type === "run_gate" && String(payload.runId || "") === run.id && payload.status === "approved";
    });
    return hasApprovedGate ? annotateGate("completed") : cleaned;
  }
  if (!summary) return cleaned;
  // P1-8：grounding / JD 这类没有工具失败卡的终态，必须给用户一条可读回执而不是静默消失。
  const hasVisibleFailure = cleaned.some((message) => {
    if (message.role === "assistant") return message.content.includes(summary);
    if (message.role !== "tool" || !message.toolResult || typeof message.toolResult !== "object" || Array.isArray(message.toolResult)) return false;
    const result = message.toolResult as Record<string, unknown>;
    if (String(result.durableRunId || "") !== run.id) return false;
    return result.success === false || /fail|error/i.test(String(result.status || result.kind || ""));
  });
  if (hasVisibleFailure || isInternalFailureNotice(summary)) return cleaned;
  const retryHint = runFailureRetryHint(failure?.retryability);
  const annotated = annotateGate("approved", summary);
  return [...annotated, {
    itemId,
    role: "assistant",
    content: `${summary}\n\n${retryHint}`,
    timestamp,
    toolResult: { type: "run_terminal_failure", runId: run.id, retryability: failure?.retryability || "retry" },
  }];
}
