import {
  projectToolResultForUser,
  sanitizeSafeReasoningSummary,
  projectAgentMessages,
} from "@/lib/agent/surface-projection";
import { safeAssistantText } from "@/lib/agent/assistant-text-projection";
import { DEFAULT_RUN_FAILURE_SUMMARY, isInternalFailureNotice } from "@/lib/agent/run-recovery-message";
import type { AgentRunEvent, DurableAgentRunService, ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export { safeAssistantText } from "@/lib/agent/assistant-text-projection";

export async function readUserRunEventBatch(
  runtime: Pick<DurableAgentRunService, "listEvents">,
  principal: ExecutionPrincipal,
  runId: string,
  afterCursor: number,
): Promise<AgentRunEvent[]> {
  return new UserRunEventReader(runtime, principal, runId).read(afterCursor);
}

export class UserRunEventReader {
  private cursor = 0;
  private rawText = "";
  private completionId = "";
  private emittedText = false;

  constructor(private readonly runtime: Pick<DurableAgentRunService, "listEvents">,
    private readonly principal: ExecutionPrincipal, private readonly runId: string) {}

  async read(afterCursor: number): Promise<AgentRunEvent[]> {
    if (afterCursor < this.cursor) { this.cursor = 0; this.rawText = ""; this.completionId = ""; this.emittedText = false; }
    while (true) {
      const batch = await this.runtime.listEvents(this.principal, this.runId, this.cursor);
      if (!batch.length) return [];
      const entries = batch.map((event) => {
        if (event.type === "run.input_accepted" || event.type === "run.model_output_complete") {
          this.rawText = "";
          this.completionId = typeof event.payload.completionId === "string" ? event.payload.completionId : "";
          this.emittedText = false;
        }
        if (event.type !== "run.ui_event") return { event: { ...event, payload: projectLifecycleEvent(event) } };
        const uiEvent = record(event.payload.event);
        let textProjection: { content: string; textMode: "replace" | "delta"; fullText: string; itemId?: string } | null = null;
        if (uiEvent.type === "text") {
          const completionId = typeof event.payload.completionId === "string" ? event.payload.completionId : "";
          if (completionId && completionId !== this.completionId) {
            this.rawText = "";
            this.completionId = completionId;
            this.emittedText = false;
          }
          const content = typeof uiEvent.content === "string" ? uiEvent.content : "";
          const previousText = this.rawText;
          const nextText = (uiEvent.textMode === "replace" ? content : previousText + content).slice(0, 80_000);
          // Stored events carry full replace snapshots; emit only the appended
          // suffix over the wire (ticket 12 Q4) and fall back to a full replace
          // whenever the new text does not extend the previous one.
          const appendOnly = nextText.length >= previousText.length && nextText.startsWith(previousText);
          textProjection = {
            content: appendOnly ? nextText.slice(previousText.length) : nextText,
            textMode: appendOnly ? "delta" : "replace",
            fullText: nextText,
            itemId: typeof uiEvent.itemId === "string" ? uiEvent.itemId : undefined,
          };
          this.rawText = nextText;
        }
        return { event: { ...event, payload: { event: {
          ...projectDurableUiEvent({ ...uiEvent, type: String(uiEvent.type || "unknown"),
            ...(textProjection ? { content: textProjection.content,
              itemId: textProjection.itemId || (this.completionId ? `run:${this.runId}:completion:${this.completionId}:assistant` : undefined) } : {}) }),
          ...(textProjection ? { textMode: textProjection.textMode } : {}),
        } } }, text: textProjection };
      });
      const lastCursor = batch.at(-1)!.sequence;
      if (lastCursor <= this.cursor) throw new Error("Run event cursor did not advance");
      this.cursor = lastCursor;
      if (lastCursor > afterCursor) {
        const emitted = entries.filter((entry) => entry.event.sequence > afterCursor);
        // A subscribing consumer may have no text state yet; its first text frame
        // must be the full snapshot, then suffixes suffice until the stream resets.
        if (!this.emittedText) {
          const firstText = emitted.find((entry) => entry.text);
          if (firstText?.text) {
            firstText.event = { ...firstText.event, payload: { event: {
              ...projectDurableUiEvent({ type: "text", content: firstText.text.fullText,
                itemId: firstText.text.itemId || (this.completionId ? `run:${this.runId}:completion:${this.completionId}:assistant` : undefined) }),
              textMode: "replace",
            } } };
            this.emittedText = true;
          }
        }
        return emitted.map((entry) => entry.event);
      }
    }
  }
}

function projectLifecycleEvent(event: AgentRunEvent): Record<string, unknown> {
  const payload = event.payload;
  if (event.type === "run.status_changed") {
    const failure = record(payload.failure);
    return {
      status: safeIdentifier(payload.status),
      ...(Object.keys(failure).length > 0 ? { failure: {
        summary: safeText(failure.summary, 300),
        retryability: safeIdentifier(failure.retryability),
        category: safeIdentifier(failure.category),
      } } : {}),
    };
  }
  if (event.type === "run.response_failed") {
    // Never expose the raw tool/provider message here; status_changed carries
    // the reviewed user-safe summary when one exists.
    return {
      completionId: safeIdentifier(payload.completionId),
      toolName: safeIdentifier(payload.toolName),
      message: DEFAULT_RUN_FAILURE_SUMMARY,
      category: safeIdentifier(payload.category),
      retryability: safeIdentifier(payload.retryability),
      effectState: safeIdentifier(payload.effectState),
    };
  }
  if (event.type === "run.input_accepted") return { inputId: safeCount(payload.inputId) };
  if (event.type === "run.gate_opened" || event.type === "run.gate_resolved") {
    return { gateId: safeIdentifier(payload.gateId), toolName: safeIdentifier(payload.toolName),
      risk: safeIdentifier(payload.risk), scopeHash: safeIdentifier(payload.scopeHash), status: safeIdentifier(payload.status),
      decision: safeIdentifier(payload.decision), resolvedAt: safeIdentifier(payload.resolvedAt) };
  }
  return {};
}

export function projectDurableUiEvent(
  event: Record<string, unknown> & { type: string },
): Record<string, unknown> & { type: string } {
  const type = String(event.type || "unknown");
  if (type === "interview_state_updated") return {
    type, conversationId: safeCount(event.conversationId), checkpointVersion: safeCount(event.checkpointVersion),
    questionId: safeIdentifier(event.questionId), engineSessionId: safeIdentifier(event.engineSessionId),
    turnFingerprint: safeIdentifier(event.turnFingerprint), action: safeIdentifier(event.action),
    status: safeIdentifier(event.status), readBackVerified: event.readBackVerified === true,
    requiresReview: event.requiresReview === true,
  };
  if (type === "phase") return { type, phase: safeIdentifier(event.phase) };
  if (type === "tool_call") return { type, name: safeIdentifier(event.name),
    ...(event.toolCallId ? { toolCallId: safeIdentifier(event.toolCallId) } : {}) };
  if (type === "tool_result") {
    const verifiedAction = record(event.verifiedAction);
    const verifier = record(verifiedAction.verifier);
    const success = event.success === true;
    const safeView = projectToolResultForUser({
      toolName: safeIdentifier(event.name),
      success,
      uiPayload: recordOrUndefined(event.uiPayload) || recordOrUndefined(record(event.safeView).uiPayload),
    });
    return {
      type,
      ...(typeof event.itemId === "string" ? { itemId: event.itemId.slice(0, 180) } : {}),
      name: safeIdentifier(event.name),
      ...(event.toolCallId ? { toolCallId: safeIdentifier(event.toolCallId) } : {}),
      ...(event.binding ? { attemptId: safeIdentifier(record(event.binding).attemptId),
        argsHash: safeIdentifier(record(event.binding).argsHash) } : {}),
      success,
      summary: safeView.summary || (success ? "工具执行成功" : "工具执行未成功"),
      safeView,
      uiPayload: safeView.uiPayload,
      verified: verifiedAction.success === true && verifier.ok === true,
    };
  }
  if (type === "tool_error") {
    return {
      type,
      name: safeIdentifier(event.name),
      recoverable: event.recoverable !== false,
    };
  }
  if (type === "run_directive") {
    return { type, directive: safeIdentifier(event.directive) };
  }
  if (type === "result_quality") return { type, quality: safeIdentifier(event.quality) };
  if (type === "intent") {
    return {
      type,
      agentId: safeIdentifier(event.agentId),
      modelTier: safeIdentifier(event.modelTier),
      ...(typeof event.clarify === "boolean" ? { clarify: event.clarify } : {}),
    };
  }
  if (type === "agent_switch") {
    return {
      type,
      agentId: safeIdentifier(event.agentId),
      ...(typeof event.agentName === "string" ? { agentName: safeText(event.agentName, 120) } : {}),
    };
  }
  if (type === "step.started" || type === "step.finished") {
    return {
      type,
      step: safeIdentifier(event.step),
      criteriaDone: safeCount(event.criteriaDone),
      criteriaTotal: safeCount(event.criteriaTotal),
    };
  }
  if (type === "subagent.started") {
    return {
      type,
      delegationId: safeIdentifier(event.delegationId),
      agentId: safeIdentifier(event.agentId),
      goal: safeText(event.goal, 500),
      dependency: event.dependency === "supporting" ? "supporting" : "required",
      sourceArtifactIds: safeSourceIds(event.sourceArtifactIds),
      constraints: { readOnly: record(event.constraints).readOnly === true,
        noUserInteraction: record(event.constraints).noUserInteraction === true,
        noPersonalMemoryWrite: record(event.constraints).noPersonalMemoryWrite === true },
    };
  }
  if (type === "subagent.finished") {
    return {
      type,
      delegationId: safeIdentifier(event.delegationId),
      agentId: safeIdentifier(event.agentId),
      findings: safeText(event.findings, 1200),
      keyPoints: Array.isArray(event.keyPoints)
        ? event.keyPoints.filter((item): item is string => typeof item === "string").slice(0, 20).map((item) => safeText(item, 240)).filter(Boolean)
        : [],
    };
  }
  if (type === "subagent.error") {
    return {
      type,
      delegationId: safeIdentifier(event.delegationId),
      agentId: safeIdentifier(event.agentId),
    };
  }
  if (type === "subagent.consumed") return { type, delegationId: safeIdentifier(event.delegationId),
    agentId: safeIdentifier(event.agentId), sourceArtifactIds: safeSourceIds(event.sourceArtifactIds) };
  if (type === "messages.snapshot") {
    return { type, items: Array.isArray(event.items) ? event.items.flatMap((item) => {
      const message = record(item);
      if ((message.role === "assistant" || message.role === "tool" || message.role === "user")
        && typeof message.content === "string" && typeof message.timestamp === "string") {
        return projectAgentMessages([message as unknown as import("@/types").AgentMessage]);
      }
      return [];
    }) : [] };
  }
  if (type === "text") {
    const content = typeof event.content === "string" ? event.content : "";
    const projectedText = safeAssistantText(content);
    return { type, content: isInternalFailureNotice(projectedText) ? "" : projectedText, charCount: content.length,
      ...(event.textMode === "replace" ? { textMode: "replace" } : {}),
      ...(typeof event.itemId === "string" ? { itemId: event.itemId.slice(0, 180) } : {}) };
  }
  if (type === "thinking_content") {
    return {
      type,
      summary: sanitizeSafeReasoningSummary(event.content),
      charCount: typeof event.content === "string" ? event.content.length : 0,
    };
  }
  if (type === "persist_done") {
    // M1 gap closure: keep the report card fields (user-visible, non-sensitive)
    // so the browser observer can render the JD persistence completion card.
    return {
      type,
      readBackVerified: event.readBackVerified === true,
      ...(event.readBackError ? { readBackError: safeIdentifier(event.readBackError) || "read-back failed" } : {}),
      reportNum: Number.isFinite(Number(event.reportNum)) ? Number(event.reportNum) : 0,
      company: safeText(event.company, 120),
      role: safeText(event.role, 120),
      score: Number.isFinite(Number(event.score)) ? Number(event.score) : 0,
    };
  }
  if (type === "search_start" || type === "search_result") {
    return {
      type,
      block: safeIdentifier(event.block),
      ...(Number.isFinite(Number(event.progress)) ? { progress: Number(event.progress) } : {}),
    };
  }
  return { type };
}


function safeIdentifier(value: unknown): string {
  return typeof value === "string" ? value.replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 80) : "";
}

function safeText(value: unknown, max: number): string {
  return safeAssistantText(value).slice(0, max);
}

function safeSourceIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string").slice(0, 30).map(safeIdentifier) : [];
}

function safeCount(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function recordOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
