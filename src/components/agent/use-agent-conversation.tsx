"use client";

import { ownerLocalStorage } from "@/lib/browser-owner";

import { Suspense, useEffect, useRef, useState, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import { Bot } from "lucide-react";
import type { EvalBlockProgress, CompletionInfo } from "@/components/agent/AgentChat";
import type { SuggestionChip } from "@/components/agent/SuggestionChips";
import { logInteraction } from "@/lib/agent/memory";
import { migrateExploreToAgent } from "@/lib/agent/migrate";
import type { ClientAgentDefinition } from "@/lib/agent/orchestrator/client";
import { inferPreferredDocumentTypeFromText, type ImageDocumentType, type ImageIntakeResult } from "@/lib/agent/image-intake";
import { buildImageIntakeStatusText, buildImageIntakeToolSummary, routeImageIntake } from "@/lib/agent/image-intake-router";
import { collectArtifactRefsFromSafePayloads, type AgentArtifactRef } from "@/lib/agent/task-journey";
import { mergeServerTranscript, type MergeableMessage } from "@/lib/agent/transcript-merge";
import { AnalystCanvas, type AnalystCanvasPayload } from "@/components/agent/AnalystCanvas";
import { Group as ResizeGroup, Panel as ResizePanel, Separator as ResizeSeparator } from "react-resizable-panels";
import {
  createResumeBaseSnapshot,
  inferCompletedCriteriaFromToolResult,
  resolveTaskContractRunOutcome,
  type AgentTaskBaseSnapshot,
  type AgentTaskContract,
} from "@/lib/agent/task-contract";
import type { AgentTaskType } from "@/lib/agent/task-contract";
import type { VerifiedActionResult } from "@/lib/agent/verified-action";
import {
  createDurableAgentRunClient,
  type DurableRunCreateResponse,
  DurableRunRequestError,
  DurableRunOwnershipUnknownError,
  getDurableAgentRunClient,
  listActiveDurableAgentRunsClient,
  listRecentDurableAgentRunsClient,
  observeDurableAgentRun,
  type DurableRunChannelHealth,
  requestDurableAgentRunCancelClient,
  requestDurableAgentRunPauseClient,
  requestDurableAgentRunResumeClient,
  respondDurableAgentRunGateClient,
  submitDurableAgentRunInputClient,
} from "@/lib/agent/runtime/durable-run-client";
import { reconcileRunGateMessages } from "@/lib/agent/run-gate-message-status";
import { accumulateDurableTextEvent } from "@/lib/agent/runtime/durable-text-observer";
import type { AgentRunSnapshot } from "@/lib/agent/runtime/durable-agent-run";
import type { AgentRunStatus } from "@/lib/agent/run-ledger";
import {
  ensureTerminalRunFeedback,
  hasAssistantReplySinceLastUser,
  visibleTerminalFailure,
  type TerminalRunFailure,
} from "@/lib/agent/run-recovery-message";
import { useToastOptional } from "@/lib/use-toast";

async function withLatestTerminalFeedback(sessionId: number, messages: AgentMessage[]): Promise<AgentMessage[]> {
  const runs = await listRecentDurableAgentRunsClient(sessionId).catch(() => []);
  const latest = runs.find((run) => run.conversationId === sessionId);
  if (!latest || (latest.status !== "failed" && latest.status !== "succeeded")) return messages;
  const error = latest.error && typeof latest.error === "object" && !Array.isArray(latest.error)
    ? latest.error as Record<string, unknown> : null;
  const failure = latest.status === "failed"
    ? visibleTerminalFailure(error
      ? { summary: typeof error.summary === "string" ? error.summary : undefined,
          retryability: typeof error.retryability === "string" ? error.retryability : undefined }
      : undefined)
    : undefined;
  return ensureTerminalRunFeedback(
    messages,
    latest,
    latest.updatedAt || new Date().toISOString(),
    latest.status === "failed" && !hasAssistantReplySinceLastUser(messages) ? failure : undefined,
  );
}
import {
  buildAgentSessionUrl,
  replaceAgentSessionUrl,
  resolveAgentSessionUrlSync,
} from "@/lib/agent/agent-session-url";
import {
  clearPendingRunCreate,
  pendingRunCreateRequestId,
  rememberPendingRunCreate,
} from "@/lib/agent/pending-run-create";
import { scanMessage, deduplicateSignals, maybeRawContext } from "@/lib/agent/signal-extractor";
import type { ExtractedSignal } from "@/lib/agent/signal-extractor";
import { permitsProfileSignalCapture } from "@/lib/agent/profile-signal-capture-policy";
import {
  createSession,
  listSessions,
  getSession,
  updateSession,
  softDeleteSession,
  undoDeleteSession,
  pinSession,
  ensureDefaultSession,
  resolveMemoryDigestUpdate,
  MEMORY_DIGEST_USER_MESSAGE_THRESHOLD,
} from "@/lib/agent/sessions";
import {
  persistInterviewRecap,
  shouldPersistInterviewRecap,
  countAnsweredInterviewRounds,
  updateInterviewStateWithAssistantMessage,
  updateInterviewStateWithExchange,
  updateInterviewStateWithToolResult,
} from "@/lib/agent/interview-session-state";
import {
  classifyInterviewMaterialReference,
  formatInterviewRebindRuntimeDirective,
  matchInterviewMaterialReference,
  resolveInterviewRebindAction,
  type InterviewMaterialRecord,
  type InterviewRebindResolution,
} from "@/lib/agent/interview-rebind-policy";
import { markOfferStateStaleFromText } from "@/lib/agent/offer-session-state";
import { buildApplicationOfferFollowupPrompt } from "@/lib/agent/offer-handoff";
import {
  buildPendingReferenceResumeSave,
  buildPendingReferenceResumeSaveFromImage,
  buildReferenceResumeRoleQuestion,
  isPendingReferenceResumeSaveCancelled,
  type PendingReferenceResumeSaveAction,
  type ReferenceResumeSaveSessionState,
} from "@/lib/agent/reference-resume-save-flow";
import { sanitizeUnsupportedResumeSaveClaim } from "@/lib/agent/resume-save-guard";
import {
  buildGuidedSessionRuntimeDirective,
  inferRequestedTaskFromText,
  isConfirmedGuidedTaskSwitch,
  isExplicitGuidedTaskCancel,
  isGuidedTaskType,
  resolveActiveGuidedSession,
  startOrContinueGuidedSession,
  taskAgentId,
  type GuidedSessionState,
} from "@/lib/agent/guided-session-state";
import type { ResumeEditProposalDTO } from "@/lib/agent/resume-edit-proposals";
import { getReadBackRequirementStatus } from "@/lib/agent/tools/readback-verification";
import { projectAgentMessages, projectToolResultForUser, sanitizeSafeReasoningSummary } from "@/lib/agent/surface-projection";
import { AgentItemAssembler } from "@/lib/agent/item-projection";
import { createBrowserRequestId } from "@/lib/browser-request-id";
import {
  buildCareerPositioningArtifact,
  buildCareerPositioningFallback,
  type CareerPositioningArtifact,
} from "@/lib/agent/career-positioning-result";
import type { AgentMessage, AgentInteraction, ChatSession } from "@/types";
import {
  activeNoticeFromRun,
  buildSavedJDEvaluationPrompt,
  extractReadOnlyPdfContext,
  loadInterviewMaterialRecords,
  CONTEXT_COMPRESSION_STATUS_MS,
  hasConsumedHandoff,
  IMAGE_INTAKE_TIMEOUT_MS,
  LEDGER_TEXT_LIMIT,
  markHandoffConsumed,
  NON_TERMINAL_DURABLE_RUN_STATUSES,
  readConsumedHandoffKeys,
  TERMINAL_DURABLE_RUN_STATUSES,
  triggerSessionAnomalyReview,
  truncateLedgerText,
  summarizeLedgerParams,
  userFacingAgentRunError,
  waitForStatusPaint,
  WELCOME,
  type ActiveRunNotice,
  type AgentPhase,
  type LastToolResultInfo,
  type SavedJDForEvaluation,
  type SendMessageOptions,
} from "./use-agent-conversation-helpers";
import { useAgentConversationUiState } from "./use-agent-conversation-ui-state";


/* ── Inner page ── */


/**
 * Agent Conversation 编排 module(0.12.0 e-workbench-shell 任务 2.1,ADR-0038)。
 *
 * 派活、观察、会话 CRUD、引导流、回滚、画布开关全部在此;interface 是
 * 下列状态与动作对象。AgentPage 只做组装(任务 2.2:interface is the
 * test surface —— 行为测试直接打本 hook,不再整页渲染)。
 */
export function useAgentConversation() {
  const searchParams = useSearchParams();
  const toast = useToastOptional();
  const initialRequestedSessionIdRef = useRef(searchParams.get("sessionId"));
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  // 界面状态(spec 35 第二片):同名解构,调用点文本不变
  const {
    streaming, setStreaming, streamText, setStreamText, phase, setPhase,
    executingTool, setExecutingTool, thinkingContent, setThinkingContent, startTime, setStartTime,
    undoToast, setUndoToast, mounted, setMounted, evalProgress, setEvalProgress,
    programProgress, setProgramProgress, analystCanvas, setAnalystCanvas, completionInfo, setCompletionInfo,
    resultQuality, setResultQuality,
  } = useAgentConversationUiState();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<number | null>(null);
  const [activeAgent, setActiveAgent] = useState<ClientAgentDefinition | null>(null);
  const [agentSwitchedAt, setAgentSwitchedAt] = useState<number | null>(null);
  const [sessionLoadError, setSessionLoadError] = useState<string | null>(null);
  const [sessionSelectionPending, setSessionSelectionPending] = useState(false);
  const [storedRunNotice, setActiveRunNotice] = useState<ActiveRunNotice | null>(null);
  const activeRunNotice = storedRunNotice?.conversationId === currentSessionId ? storedRunNotice : null;
  const [channelHealth, setChannelHealth] = useState<DurableRunChannelHealth>("ok");
  const channelErrorRef = useRef<unknown>(null);
  const activeRunNoticeRef = useRef<ActiveRunNotice | null>(activeRunNotice);
  useEffect(() => {
    activeRunNoticeRef.current = activeRunNotice;
  }, [activeRunNotice]);
  const [activeRunAction, setActiveRunAction] = useState<"resume" | "pause" | "cancel" | null>(null);
  const [pendingRunSwitch, setPendingRunSwitch] = useState<{ runId: string; conversationId: number | null; content: string; images?: string[]; message: string } | null>(null);
  const activePendingRunSwitch = pendingRunSwitch?.conversationId === currentSessionId ? pendingRunSwitch : null;
  const [latestRollbackProposal, setLatestRollbackProposal] = useState<ResumeEditProposalDTO | null>(null);
  const [rollbackAction, setRollbackAction] = useState<"rollback" | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamContentRef = useRef("");
  const interviewBootstrapRef = useRef<number | null>(null);
  const seenSignalKeys = useRef<Map<string, Set<string>>>(new Map());
  const seenSignalSessionRef = useRef<string | null>(null);
  const handoffKeyRef = useRef<string>("");
  const handoffSessionCreateKeyRef = useRef<string>("");
  const createdHandoffSessionIdRef = useRef<number | null>(null);
  // Render-time mirror of the ref (ticket 17): conversationReady must read state,
  // not ref.current, to satisfy react-hooks/refs and re-render when it changes.
  const [createdHandoffSessionId, setCreatedHandoffSessionId] = useState<number | null>(null);
  const manualSessionSwitchRef = useRef<number | null>(null);
  const durableRunCursorsRef = useRef<Record<string, number>>({});
  const runFailureRef = useRef<Record<string, TerminalRunFailure>>({});
  const pendingRunInputRef = useRef<{
    runId: string;
    originalContent: string;
    originalImages: string[];
    submittedContent: string;
    requestId: string;
  } | null>(null);
  const currentSessionIdRef = useRef<number | null>(null);
  const sessionSelectionRequestRef = useRef(0);
  const sessionUrlSelectionPendingRef = useRef<number | null>(null);
  const sessionUrlSelectionErrorRef = useRef(false);
  const sessionGenerationRef = useRef(0);
  const observerGenerationRef = useRef(0);
  const turnGenerationRef = useRef(0);
  const itemAssemblerRef = useRef<AgentItemAssembler | null>(null);
  const itemSequenceRef = useRef(0);
  const turnItemPrefixRef = useRef("");
  const sessionListRequestRef = useRef(0);
  const latestSessionListRef = useRef<Promise<ChatSession[]> | null>(null);
  const conversationInstanceActiveRef = useRef(true);

  const rafRef = useRef<number>(0);

  useEffect(() => {
    conversationInstanceActiveRef.current = true;
    return () => {
      conversationInstanceActiveRef.current = false;
      sessionGenerationRef.current += 1;
      currentSessionIdRef.current = null;
    };
  }, []);

  const refreshSessions = useCallback(() => {
    const requestId = ++sessionListRequestRef.current;
    const request: Promise<ChatSession[]> = listSessions().then((loaded) => {
      // Obsolete callers also receive the latest snapshot before selecting a fallback.
      if (requestId !== sessionListRequestRef.current) return latestSessionListRef.current!;
      setSessions(loaded);
      return loaded;
    }, (error) => {
      if (requestId !== sessionListRequestRef.current) return latestSessionListRef.current!;
      throw error;
    });
    latestSessionListRef.current = request;
    return request;
  }, []);

  const clearSessionActivity = useCallback(() => {
    sessionGenerationRef.current += 1;
    turnGenerationRef.current += 1;
    observerGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    pendingRunInputRef.current = null;
    currentSessionIdRef.current = null;
    sessionUrlSelectionPendingRef.current = null;
    sessionUrlSelectionErrorRef.current = false;
    setSessionSelectionPending(false);
    setStreaming(false);
    setPhase(null);
    setExecutingTool(undefined);
    setThinkingContent("");
    setActiveAgent(null);
    setAgentSwitchedAt(null);
    setActiveRunNotice(null);
    setActiveRunAction(null);
    setStreamText("");
    streamContentRef.current = "";
    setEvalProgress([]);
    setCompletionInfo(null);
    setResultQuality(null);
  }, []);

  const makeSessionTitle = useCallback((text: string) => {
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (!cleaned) return "新对话";
    return cleaned.length <= 10 ? cleaned : cleaned.slice(0, 10) + "...";
  }, []);

  const generateMemoryDigestWithStatus = useCallback(async (
    fullMessages: AgentMessage[],
    fallbackDigest?: string,
  ): Promise<string | undefined> => {
    const userMsgCount = fullMessages.filter((m) => m.role === "user").length;
    if (userMsgCount < MEMORY_DIGEST_USER_MESSAGE_THRESHOLD) return fallbackDigest;
    const { digest, shouldAnnounce } = resolveMemoryDigestUpdate(fullMessages, fallbackDigest);
    if (!shouldAnnounce) return digest;
    setPhase("compressing_context");
    setExecutingTool(undefined);
    await waitForStatusPaint();
    return digest;
  }, []);

  const renameSessionFromFirstUserMessage = useCallback(async (sessionId: number, firstText: string) => {
    const session = await getSession(sessionId);
    if (!session) return;
    if (session.interviewState?.planSnapshot) return;
    if (session.messages.some((m) => m.role === "user")) return;
    await updateSession(sessionId, { title: makeSessionTitle(firstText) });
    await refreshSessions();
  }, [makeSessionTitle, refreshSessions]);

  // rAF loop: copy ref -> state at ~60fps for smooth typewriter effect
  useEffect(() => {
    if (!streaming) {
      cancelAnimationFrame(rafRef.current);
      return;
    }
    const tick = () => {
      const latest = streamContentRef.current;
      setStreamText((prev) => (prev !== latest ? latest : prev));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [streaming]);


  useEffect(() => {
    let cancelled = false;
    // Best-effort migration from legacy localStorage
    migrateExploreToAgent()
      .then(async () => {
        const loaded = await listSessions();
        if (cancelled) return;
        setSessions(loaded);

        const requestedSessionId = initialRequestedSessionIdRef.current;
        const requestedId = requestedSessionId === null ? null : Number(requestedSessionId);
        if (requestedId !== null && (!Number.isSafeInteger(requestedId) || requestedId <= 0)) {
          throw new Error("对话地址无效，请选择有效的对话。");
        }
        const targetId = requestedId ?? loaded[0]?.id;
        if (targetId !== undefined && targetId !== null) {
          const hydrated = await getSession(targetId, { preferServer: true, requireServer: true });
          if (cancelled) return;
          if (!hydrated || hydrated.deletedAt) throw new Error("无法加载该对话，请重试或选择其他对话。");
          currentSessionIdRef.current = targetId;
          setCurrentSessionId(targetId);
          setMessages(hydrated.messages);
          setSessions((current) => current.some((item) => item.id === targetId)
            ? current.map((item) => item.id === targetId ? hydrated : item)
            : [hydrated, ...current]);
        } else {
          // 0.11.0-C: the worker is the sole transcript writer — sessions
          // persist empty; the welcome note is render-level only.
          const id = await createSession([]);
          if (cancelled) return;
          currentSessionIdRef.current = id;
          setCurrentSessionId(id);
          setMessages([]);
          const refreshed = await listSessions();
          if (!cancelled) setSessions(refreshed);
        }
      })
      .catch((error) => {
        if (!cancelled) setSessionLoadError(error instanceof Error ? error.message : "Failed to load sessions");
      })
      .finally(() => { if (!cancelled) setMounted(true); });

    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    currentSessionIdRef.current = currentSessionId;
  }, [currentSessionId]);

  useEffect(() => {
    if (!mounted) return;
    const requestedSessionId = searchParams.get("sessionId");
    if (!requestedSessionId) {
      if (sessionUrlSelectionPendingRef.current !== null) {
        sessionUrlSelectionPendingRef.current = null;
        setSessionSelectionPending(false);
      }
      if (sessionUrlSelectionErrorRef.current) {
        sessionUrlSelectionErrorRef.current = false;
        setSessionLoadError(null);
      }
      return;
    }
    const id = Number(requestedSessionId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      sessionUrlSelectionErrorRef.current = true;
      setSessionLoadError("对话地址无效，请选择有效的对话。");
      return;
    }
    const manualTargetSessionId = manualSessionSwitchRef.current;
    if (manualTargetSessionId !== null) {
      const syncDecision = resolveAgentSessionUrlSync({
        requestedSessionId: id,
        currentSessionId,
        manualTargetSessionId,
      });
      if (syncDecision === "await_target_url") return;
      manualSessionSwitchRef.current = null;
      if (syncDecision === "acknowledge_target_url" && currentSessionId === id) return;
    }
    if (currentSessionId === id) {
      if (sessionUrlSelectionPendingRef.current !== null) {
        sessionUrlSelectionPendingRef.current = null;
        setSessionSelectionPending(false);
      }
      if (sessionUrlSelectionErrorRef.current) {
        sessionUrlSelectionErrorRef.current = false;
        setSessionLoadError(null);
      }
      return;
    }

    let cancelled = false;
    sessionUrlSelectionPendingRef.current = id;
    setSessionSelectionPending(true);
    getSession(id, { preferServer: true, requireServer: true }).then(async (session) => {
      if (cancelled) return;
      if (!session || session.deletedAt) {
        sessionUrlSelectionPendingRef.current = null;
        setSessionSelectionPending(false);
        sessionUrlSelectionErrorRef.current = true;
        setSessionLoadError("无法加载该对话，请重试或选择其他对话。");
        return;
      }
      const messagesWithFeedback = await withLatestTerminalFeedback(id, session.messages);
      if (cancelled || sessionUrlSelectionPendingRef.current !== id) return;
      sessionUrlSelectionPendingRef.current = null;
      setSessionSelectionPending(false);
      clearSessionActivity();
      setSessionLoadError(null);
      currentSessionIdRef.current = id;
      setCurrentSessionId(id);
      setMessages(messagesWithFeedback);
      setSessions((current) => current.some((item) => item.id === id)
        ? current.map((item) => item.id === id ? session : item)
        : [session, ...current]);
      // 0.11.0-B: the header agent belongs to the conversation, not the app.
      setActiveAgent(null);
    }).catch((error) => {
      if (!cancelled) {
        sessionUrlSelectionErrorRef.current = true;
        sessionUrlSelectionPendingRef.current = null;
        setSessionSelectionPending(false);
        setSessionLoadError(error instanceof Error ? error.message : "无法加载该对话，请重试。");
      }
    });
    return () => { cancelled = true; };
  }, [mounted, searchParams, currentSessionId, clearSessionActivity]);

  useEffect(() => {
    if (!mounted || streaming) return;
    if (searchParams.get("newSession") !== "1" || searchParams.get("sessionId")) return;

    const jdId = searchParams.get("jdId");
    const offerId = searchParams.get("offerId");
    const offerReportId = searchParams.get("offerReportId");
    const applicationId = searchParams.get("applicationId");
    if (!jdId && !offerId && !offerReportId && !applicationId) return;

    const createKey = `handoff:${jdId || ""}:${offerId || ""}:${offerReportId || ""}:${applicationId || ""}:${searchParams.get("intent") || ""}`;
    if (handoffSessionCreateKeyRef.current === createKey) return;
    handoffSessionCreateKeyRef.current = createKey;

    const createDedicatedSession = async () => {
      const title = applicationId
        ? `Pipeline #${applicationId}`
        : offerId
        ? `Offer评估 #${offerId}`
        : offerReportId
          ? `Offer报告 #${offerReportId}`
          : `JD评估 #${jdId}`;
      const id = await createSession([], { title });
      if (!conversationInstanceActiveRef.current) return;
      createdHandoffSessionIdRef.current = id;
      setCreatedHandoffSessionId(id);
      clearSessionActivity();
      currentSessionIdRef.current = id;
      setCurrentSessionId(id);
      setMessages([]);
      setStreamText("");
      setThinkingContent("");
      streamContentRef.current = "";
      await refreshSessions();

      if (!conversationInstanceActiveRef.current) return;
      replaceAgentSessionUrl(window.location.href, { sessionId: id }, window.history);
    };

    createDedicatedSession().catch((error) => {
      setSessionLoadError(error instanceof Error ? error.message : "Failed to create handoff session");
    });
  }, [mounted, streaming, searchParams, clearSessionActivity, refreshSessions]);

  useEffect(() => {
    if (!mounted || !currentSessionId || sessionSelectionPending) return;
    let cancelled = false;
    const sessionId = currentSessionId;
    const generation = sessionGenerationRef.current;
    const turnGeneration = turnGenerationRef.current;

    setActiveRunNotice(null);
    listActiveDurableAgentRunsClient(sessionId)
      .then(async (data) => {
        if (cancelled || currentSessionIdRef.current !== sessionId || sessionGenerationRef.current !== generation) return;
        const run = data.find((item) => item.conversationId === sessionId);
        if (run?.status === "waiting_user") {
          const session = await getSession(sessionId, { preferServer: true }).catch(() => undefined);
          if (cancelled || currentSessionIdRef.current !== sessionId || sessionGenerationRef.current !== generation
            || turnGenerationRef.current !== turnGeneration) return;
          if (session) {
            setMessages((current) => mergeServerTranscript(current as MergeableMessage[], session.messages as MergeableMessage[]) as AgentMessage[]);
            setSessions((current) => current.map((item) => item.id === sessionId ? session : item));
            durableRunCursorsRef.current[run.id] = Math.max(durableRunCursorsRef.current[run.id] || 0, run.eventCursor);
          }
        }
        if (!run) {
          const recentRuns = await listRecentDurableAgentRunsClient(sessionId).catch(() => []);
          if (cancelled || currentSessionIdRef.current !== sessionId || sessionGenerationRef.current !== generation
            || turnGenerationRef.current !== turnGeneration) return;
          const latest = recentRuns.find((item) => item.conversationId === sessionId);
          if (latest && (latest.status === "failed" || latest.status === "succeeded")) {
            const session = await getSession(sessionId, { preferServer: true }).catch(() => undefined);
            if (cancelled || currentSessionIdRef.current !== sessionId || sessionGenerationRef.current !== generation
              || turnGenerationRef.current !== turnGeneration) return;
            const latestError = latest.status === "failed" && latest.error
              && typeof latest.error === "object" && !Array.isArray(latest.error)
              ? latest.error as Record<string, unknown> : null;
            const latestFailure: TerminalRunFailure | undefined = latest.status === "failed"
              ? visibleTerminalFailure(latestError
                ? { summary: typeof latestError.summary === "string" ? latestError.summary : undefined,
                    retryability: typeof latestError.retryability === "string" ? latestError.retryability : undefined }
                : undefined)
              : undefined;
            setMessages((current) => {
              const merged = session
                ? mergeServerTranscript(current as MergeableMessage[], session.messages as MergeableMessage[]) as AgentMessage[]
                : current;
              const failure = hasAssistantReplySinceLastUser(merged) ? undefined : latestFailure;
              return ensureTerminalRunFeedback(merged, latest, latest.updatedAt || new Date().toISOString(), failure);
            });
            if (session) setSessions((current) => current.map((item) => item.id === sessionId ? session : item));
          }
        }
        setActiveRunNotice((current) => current?.conversationId === sessionId ? current : run ? activeNoticeFromRun(run) : null);
      })
      .catch(() => {
        if (!cancelled && currentSessionIdRef.current === sessionId && sessionGenerationRef.current === generation) {
          setActiveRunNotice((current) => current?.conversationId === sessionId ? current : null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mounted, currentSessionId, sessionSelectionPending]);

  // Ticket 10 Q6: key the observer on runId + coarse status bucket so artifact and
  // status-payload updates do not tear down and rebuild the EventSource.
  const observerNotice = mounted && activeRunNotice && NON_TERMINAL_DURABLE_RUN_STATUSES.has(activeRunNotice.status)
    ? activeRunNotice : null;
  const observerRunId = observerNotice?.id ?? null;
  const observerStatusBucket = !observerNotice
    ? "none"
    : observerNotice.status === "waiting_user"
      ? "waiting"
      : observerNotice.status === "paused"
        ? "paused"
        : "streaming";

  useEffect(() => {
    const notice = activeRunNoticeRef.current;
    if (!observerRunId || !notice || observerStatusBucket === "none") return;
    const runId = notice.id;
    const sessionId = currentSessionId;
    setChannelHealth("ok");
    channelErrorRef.current = null;
    const sessionGeneration = sessionGenerationRef.current;
    const generation = ++observerGenerationRef.current;
    const isCurrentConversation = () => sessionGenerationRef.current === sessionGeneration
      && currentSessionIdRef.current === sessionId;
    const isCurrentObserver = () => observerGenerationRef.current === generation && isCurrentConversation();
    const refreshPersistedMessages = async () => {
      if (sessionId === null) return;
      const turnGeneration = turnGenerationRef.current;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (!isCurrentConversation()) return;
        if (turnGenerationRef.current !== turnGeneration) return;
        const session = await getSession(sessionId, { preferServer: true }).catch(() => undefined);
        if (!isCurrentConversation()) return;
        if (turnGenerationRef.current !== turnGeneration) return;
        if (session?.messages) {
          setMessages((current) => mergeServerTranscript(current as MergeableMessage[], session.messages as MergeableMessage[]) as AgentMessage[]);
          setSessions((current) => current.map((item) => item.id === sessionId ? session : item));
        }
        if (attempt === 7) return;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
      }
    };
    if (notice.status === "paused") {
      setStreaming(false);
      setPhase(null);
      return;
    }
    setStreaming(notice.status !== "waiting_user");
    if (notice.status === "waiting_user") setPhase(null);
    itemAssemblerRef.current = new AgentItemAssembler(`run:${runId}`);

    const stopObserving = observeDurableAgentRun(runId, {
      afterCursor: Math.max(
        durableRunCursorsRef.current[runId] || 0,
        notice.status === "waiting_user" ? notice.eventCursor || 0 : 0,
      ),
      initialStatus: notice.status,
      onError(error) {
        if (!isCurrentObserver()) return;
        channelErrorRef.current = error;
      },
      onHealth(health) {
        if (!isCurrentObserver()) return;
        setChannelHealth(health);
      },
      onEvents(events, cursor) {
        if (!isCurrentObserver()) return;
        durableRunCursorsRef.current[runId] = cursor;
        for (const runEvent of events) {
          if (runEvent.type === "run.status_changed") {
            const status = String(runEvent.payload.status || "");
            // 票37 F10：失败终态把自己可读的失败摘要带进审批卡回执。
            const rawFailure = status === "failed" && runEvent.payload.failure && typeof runEvent.payload.failure === "object"
              ? runEvent.payload.failure as Record<string, unknown>
              : null;
            const runFailure = rawFailure
              ? { summary: typeof rawFailure.summary === "string" ? rawFailure.summary : "",
                  retryability: typeof rawFailure.retryability === "string" ? rawFailure.retryability : undefined }
              : undefined;
            const effectiveFailure = status === "failed"
              ? visibleTerminalFailure(runFailure?.summary ? runFailure : runFailureRef.current[runId])
              : undefined;
            if (status) {
              setActiveRunNotice((current) => current?.id === runId ? { ...current, status } : current);
            }
            if (status === "waiting_user") {
              void refreshPersistedMessages();
            }
            if (!NON_TERMINAL_DURABLE_RUN_STATUSES.has(status)) {
              const terminalTurnGeneration = turnGenerationRef.current;
              setStreaming(false);
              setPhase(null);
              setExecutingTool(undefined);
              if (TERMINAL_DURABLE_RUN_STATUSES.has(status)) {
                setActiveRunNotice((current) => (current?.id === runId ? null : current));
                if (status === "failed" || status === "succeeded") {
                  setMessages((current) => ensureTerminalRunFeedback(
                    current,
                    { id: runId, status, createdAt: notice.createdAt, updatedAt: runEvent.createdAt },
                    runEvent.createdAt,
                    hasAssistantReplySinceLastUser(current) ? undefined : effectiveFailure,
                  ));
                }
                delete runFailureRef.current[runId];
              }
              if (sessionId) {
                const refreshPersistedMessages = async () => {
                  for (let attempt = 0; attempt < 8; attempt += 1) {
                    if (!isCurrentConversation()) return;
                    const session = await getSession(sessionId, { preferServer: true }).catch(() => undefined);
                    if (!isCurrentConversation()) return;
                    if (session?.messages) {
                      setMessages((current) => {
                        if (!isCurrentConversation()) return current;
                        const merged = mergeServerTranscript(current as MergeableMessage[], session.messages as MergeableMessage[]) as AgentMessage[];
                        const failure = hasAssistantReplySinceLastUser(merged) ? undefined : effectiveFailure;
                        return ensureTerminalRunFeedback(
                          merged,
                          { id: runId, status, createdAt: notice.createdAt, updatedAt: runEvent.createdAt },
                          runEvent.createdAt,
                          failure,
                        );
                      });
                      if (turnGenerationRef.current === terminalTurnGeneration) {
                        setSessions((current) => current.map((item) => item.id === sessionId ? session : item));
                      }
                    }
                    if (attempt === 7) return;
                    await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
                  }
                };
                void refreshPersistedMessages();
              }
            }
            continue;
          }
          if (runEvent.type === "run.response_failed") {
            // EXEC-004: keep only the safe user-visible summary/retryability for
            // the terminal receipt; diagnostics stay in admin evidence.
            const payload = runEvent.payload && typeof runEvent.payload === "object"
              ? runEvent.payload as Record<string, unknown> : {};
            const summary = typeof payload.message === "string"
              ? payload.message
              : typeof payload.summary === "string" ? payload.summary : "";
            const retryability = typeof payload.retryability === "string" ? payload.retryability : undefined;
            if (summary || retryability) runFailureRef.current[runId] = { summary: summary || undefined, retryability };
            toast?.showToast("本轮未能完成，你的输入已保留，可直接重试。", "error");
            continue;
          }
          if (runEvent.type !== "run.ui_event") continue;
          const uiEvent = runEvent.payload.event;
          if (!uiEvent || typeof uiEvent !== "object" || !("type" in uiEvent)) continue;
          const event = uiEvent as Record<string, unknown>;
          const eventType = String(event.type || "");
          if (eventType === "phase") {
            setPhase((event.phase || null) as AgentPhase);
          } else if (eventType === "thinking_content") {
            setThinkingContent(sanitizeSafeReasoningSummary(event.summary));
          } else if (eventType === "tool_call") {
            setExecutingTool(String(event.name || ""));
          } else if (eventType === "text") {
            const textUpdate = accumulateDurableTextEvent({
              assembler: itemAssemblerRef.current,
              runId,
              sequence: runEvent.sequence,
              event,
              currentText: streamContentRef.current,
            });
            if (!textUpdate) continue;
            streamContentRef.current = textUpdate.content;
            setStreamText(streamContentRef.current);
            setMessages((current) => {
              const next = [...current];
              const itemIndex = next.findIndex((message) => message.role === "assistant" && message.itemId === textUpdate.itemId);
              const existing = itemIndex >= 0 ? next[itemIndex] : undefined;
              const assistant: AgentMessage = {
                ...existing,
                role: "assistant",
                itemId: textUpdate.itemId,
                content: textUpdate.content,
                timestamp: existing?.timestamp || runEvent.createdAt || new Date().toISOString(),
                toolResult: { durableRunId: runId },
              };
              if (itemIndex >= 0 && !assistant.content.trim()) next.splice(itemIndex, 1);
              else if (itemIndex >= 0) next[itemIndex] = assistant;
              else if (assistant.content.trim()) next.push(assistant);
              return next;
            });
          } else if (eventType === "tool_result") {
            const name = String(event.name || "");
            const uiPayload = event.uiPayload && typeof event.uiPayload === "object"
              ? event.uiPayload as Record<string, unknown>
              : undefined;
            const safeView = projectToolResultForUser({ toolName: name, success: event.success === true, uiPayload });
            if (safeView.kind === "silent") continue;
            const observedArtifacts = collectArtifactRefsFromSafePayloads([{ uiPayload: safeView.uiPayload }]);
            if (observedArtifacts.length > 0) {
              setActiveRunNotice((current) => {
                if (!current || current.id !== runId) return current;
                const refs = new Map((current.artifacts || []).map((artifact) => [`${artifact.kind}:${artifact.artifactId}:${artifact.version}`, artifact]));
                for (const artifact of observedArtifacts) refs.set(`${artifact.kind}:${artifact.artifactId}:${artifact.version}`, artifact);
                return { ...current, artifacts: Array.from(refs.values()).slice(-12) };
              });
            }
            const projectedItemId = typeof event.itemId === "string" && event.itemId
              ? event.itemId
              : `run:${runId}:tool:${runEvent.sequence}`;
            const item = itemAssemblerRef.current?.apply({
              cursor: runEvent.sequence,
              type: "completed",
              itemId: projectedItemId,
              content: safeView.summary,
              toolView: safeView,
            });
            const toolMessage: AgentMessage = {
              role: "tool",
              itemId: item?.itemId,
              toolName: name,
              content: safeView.summary,
              toolResult: { ...safeView, success: event.success === true, durableRunId: runId },
              timestamp: new Date().toISOString(),
            };
            setMessages((current) => projectAgentMessages([...current, toolMessage]));
          } else if (eventType === "tool_error") {
            setExecutingTool(undefined);
            setPhase("reflecting");
          } else if (eventType === "persist_done") {
            // M1 gap closure: JD evaluation persistence card (was legacy-only).
            setCompletionInfo({
              reportNum: Number(event.reportNum || 0),
              company: String(event.company || ""),
              role: String(event.role || ""),
              score: Number(event.score || 0),
            });
            // 0.11.0-D: reports open the analyst face — evidence lives there,
            // not in the chat column.
            setAnalystCanvas({
              open: true,
              maximized: false,
              payload: {
                kind: "report",
                title: [String(event.company || ""), String(event.role || "")].filter(Boolean).join(" · "),
                subtitle: "JD 评估 · 读回校验通过",
                score: Number(event.score || 0),
                reportNum: Number(event.reportNum || 0),
                readBackVerified: true,
              },
            });
          } else if (eventType === "search_start") {
            const block = String(event.block || "");
            if (block) {
              setEvalProgress((current) => (
                current.some((entry) => entry.block === block)
                  ? current
                  : [...current, { block, label: block, status: "running" as const }]
              ));
            }
          } else if (eventType === "search_result") {
            const block = String(event.block || "");
            if (block) {
              setEvalProgress((current) => {
                const index = current.findIndex((entry) => entry.block === block);
                if (index === -1) return current;
                const next = [...current];
                next[index] = { ...next[index], status: "done" };
                return next;
              });
            }
          } else if (eventType === "agent_switch") {
            // 0.11.0-B: the server decided who owns the task now — the header
            // follows the event instead of the browser's pre-turn guess.
            const nextAgentId = String(event.agentId || "");
            if (nextAgentId) {
              setActiveAgent({ id: nextAgentId, name: String(event.agentName || nextAgentId), description: "", toolNames: [], priority: 0, suggestions: [] });
              setAgentSwitchedAt(Date.now());
            }
          } else if (eventType === "step.started" || eventType === "step.finished") {
            const criteriaTotal = Number(event.criteriaTotal || 0);
            const criteriaDone = Number(event.criteriaDone || 0);
            if (criteriaTotal > 0) setProgramProgress({ done: criteriaDone, total: criteriaTotal });
            else setProgramProgress(null);
          } else if (eventType === "done") {
            setExecutingTool(undefined);
          }
        }
      },
    });
    return () => {
      observerGenerationRef.current += 1;
      stopObserving();
    };
  }, [observerRunId, observerStatusBucket, currentSessionId, mounted]);

              // 0.11.0-C (ADR-0036): status notices are UI-transient. The worker owns the
  // transcript; these messages render from run state and never hit the server.
  const appendAssistantStatusMessage = useCallback(async (content: string, type: "info" | "success" | "error" = "info") => {
    toast?.showToast(content, type);
  }, [toast]);

  const handleGateDecision = useCallback(async (gateId: string, decision: "approved" | "denied") => {
    const sessionId = currentSessionId;
    const generation = sessionGenerationRef.current;
    const gate = await respondDurableAgentRunGateClient(gateId, decision, createBrowserRequestId());
    if (currentSessionIdRef.current !== sessionId || sessionGenerationRef.current !== generation) return;
    if (!gate) {
      await appendAssistantStatusMessage("确认请求未提交成功，请重试。");
      return;
    }
    const nextMessages = projectAgentMessages(reconcileRunGateMessages(messages, [{
      gateId: gate.id,
      toolName: gate.toolName,
      status: gate.status,
      scopeHash: gate.scopeHash,
      request: gate.request,
      resolvedAt: gate.resolvedAt,
    }]));
    setMessages(nextMessages);
    if (currentSessionId) {
      await updateSession(currentSessionId, { messages: nextMessages }).catch(() => {});
    }
    setActiveRunNotice((current) => current?.id === gate.runId ? { ...current, status: "queued" } : current);
  }, [appendAssistantStatusMessage, currentSessionId, messages]);

  const refreshLatestRollbackProposal = useCallback(async () => {
    try {
      const res = await fetch("/api/cv/edit-proposals?status=applied&limit=1", { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      const data = Array.isArray(json.data) ? json.data as ResumeEditProposalDTO[] : [];
      setLatestRollbackProposal(res.ok && json.success ? data[0] || null : null);
    } catch {
      setLatestRollbackProposal(null);
    }
  }, []);

  useEffect(() => {
    if (!mounted || !currentSessionId) return;
    refreshLatestRollbackProposal().catch(() => {});
  }, [mounted, currentSessionId, refreshLatestRollbackProposal]);

  const clearConsumedHandoffParams = useCallback(() => {
    if (!conversationInstanceActiveRef.current) return;
    const nextUrl = buildAgentSessionUrl(window.location.href, { consumeHandoff: true });
    if (nextUrl === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    replaceAgentSessionUrl(window.location.href, { consumeHandoff: true }, window.history);
    createdHandoffSessionIdRef.current = null;
    setCreatedHandoffSessionId(null);
  }, []);

  const replaceUrlForSelectedSession = useCallback((sessionId: number) => {
    if (!conversationInstanceActiveRef.current) return;
    replaceAgentSessionUrl(window.location.href, { sessionId, consumeHandoff: true }, window.history);
    createdHandoffSessionIdRef.current = null;
    setCreatedHandoffSessionId(null);
    handoffSessionCreateKeyRef.current = "";
  }, []);

  const handleResumeActiveRun = useCallback(async () => {
    const runId = activeRunNotice?.id;
    if (!runId || activeRunAction) return;
    const sessionId = currentSessionId;
    const generation = sessionGenerationRef.current;
    const isCurrentAction = () => currentSessionIdRef.current === sessionId && sessionGenerationRef.current === generation;
    setActiveRunAction("resume");
    try {
      if (activeRunNotice?.status === "paused") {
        const resumed = await requestDurableAgentRunResumeClient(runId, createBrowserRequestId());
        if (!isCurrentAction()) return;
        if (resumed) {
          setActiveRunNotice(activeNoticeFromRun(resumed));
          setStreaming(true);
          return;
        }
      }
      const run = await getDurableAgentRunClient(runId);
      if (!isCurrentAction()) return;
      if (!run) {
        setActiveRunNotice(null);
        await appendAssistantStatusMessage("没有找到该任务，可能已经结束或被清理。", "error");
        return;
      }
      setActiveRunNotice(activeNoticeFromRun(run));
      await appendAssistantStatusMessage("运行状态已刷新。", "info");
    } finally {
      if (isCurrentAction()) setActiveRunAction(null);
    }
  }, [activeRunAction, activeRunNotice?.id, activeRunNotice?.status, appendAssistantStatusMessage, currentSessionId, messages]);

  const handlePauseActiveRun = useCallback(async () => {
    const runId = activeRunNotice?.id;
    if (!runId || activeRunAction || activeRunNotice?.status === "paused") return;
    const sessionId = currentSessionId;
    const generation = sessionGenerationRef.current;
    const isCurrentAction = () => currentSessionIdRef.current === sessionId && sessionGenerationRef.current === generation;
    setActiveRunAction("pause");
    try {
      const run = await requestDurableAgentRunPauseClient(runId, createBrowserRequestId());
      if (!isCurrentAction()) return;
      if (run) {
        setActiveRunNotice(activeNoticeFromRun(run));
        setStreaming(false);
        setPhase(null);
        await appendAssistantStatusMessage("任务已暂停，可随时恢复。", "success");
      } else {
        await appendAssistantStatusMessage("暂停请求未完成，任务可能已经结束。", "error");
      }
    } catch {
      if (isCurrentAction()) await appendAssistantStatusMessage("暂停请求暂未成功，任务仍可继续。", "error");
    } finally {
      if (isCurrentAction()) setActiveRunAction(null);
    }
  }, [activeRunAction, activeRunNotice?.id, activeRunNotice?.status, appendAssistantStatusMessage, currentSessionId]);

  const handleRollbackLatestProposal = useCallback(async () => {
    const proposal = latestRollbackProposal;
    if (!proposal?.id || rollbackAction) return;
    setRollbackAction("rollback");
    try {
      const res = await fetch(`/api/cv/edit-proposals/${encodeURIComponent(proposal.id)}/rollback`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      const readBackVerified = json.data?.readBackVerified === true;
      if (res.ok && json.success && readBackVerified) {
        setLatestRollbackProposal(null);
        await appendAssistantStatusMessage("已撤销最近一次简历修改，并完成回读校验。", "success");
      } else {
        await appendAssistantStatusMessage("撤销未完成，请稍后重试。", "error");
        await refreshLatestRollbackProposal();
      }
    } finally {
      setRollbackAction(null);
    }
  }, [appendAssistantStatusMessage, latestRollbackProposal, refreshLatestRollbackProposal, rollbackAction]);

  const handleCancelActiveRun = useCallback(async () => {
    const runId = activeRunNotice?.id;
    if (!runId || activeRunAction) return;
    const sessionId = currentSessionId;
    const generation = sessionGenerationRef.current;
    const isCurrentAction = () => currentSessionIdRef.current === sessionId && sessionGenerationRef.current === generation;
    setActiveRunAction("cancel");
    try {
      const run = await requestDurableAgentRunCancelClient(runId, createBrowserRequestId());
      if (!isCurrentAction()) return;
      if (run) {
        setActiveRunNotice(activeNoticeFromRun(run));
        await appendAssistantStatusMessage("已请求停止，任务会在安全位置结束。", "success");
      } else {
        await appendAssistantStatusMessage("停止请求未完成，任务可能已经结束。", "error");
      }
    } finally {
      if (isCurrentAction()) setActiveRunAction(null);
    }
  }, [activeRunAction, activeRunNotice?.id, appendAssistantStatusMessage, currentSessionId]);

  const requestedSessionId = searchParams.get("sessionId");
  const conversationReady = mounted && currentSessionId !== null && currentSessionId > 0 && !sessionLoadError && !sessionSelectionPending
    && (requestedSessionId === null || Number(requestedSessionId) === currentSessionId)
    && (searchParams.get("newSession") !== "1" || requestedSessionId !== null
      || !(searchParams.get("jdId") || searchParams.get("offerId") || searchParams.get("offerReportId") || searchParams.get("applicationId"))
      || createdHandoffSessionId === currentSessionId);

  const sendMessage = useCallback(
    async (content: string, images?: string[], options?: SendMessageOptions) => {
      const liveRequestedSessionId = new URL(window.location.href).searchParams.get("sessionId");
      if (!conversationReady || currentSessionIdRef.current !== currentSessionId
        || (liveRequestedSessionId !== null && Number(liveRequestedSessionId) !== currentSessionId)) {
        throw new Error(sessionLoadError || "对话尚未加载完成，请稍后重试。");
      }
      const turnGeneration = ++turnGenerationRef.current;
      const sessionId = currentSessionId;
      const originalContent = content;
      const isCurrentTurn = () => turnGenerationRef.current === turnGeneration
        && currentSessionIdRef.current === sessionId;
      const hideUserMessage = options?.hideUserMessage === true;
      const explicitForcedAgentId = options?.forcedAgentId;
      const requestImages = [...(images || [])];
      const pendingStorage = (() => {
        try {
          return typeof window === "undefined" ? null : ownerLocalStorage();
        } catch {
          return null;
        }
      })();
      const rememberedCreateRequestId = pendingRunCreateRequestId(
        sessionId,
        originalContent,
        requestImages,
        pendingStorage,
      );
      const createRequestId = rememberedCreateRequestId || createBrowserRequestId();
      const rememberCreateRequest = () => rememberPendingRunCreate(
        sessionId,
        originalContent,
        requestImages,
        createRequestId,
        pendingStorage,
      );
      const clearCreateRequest = () => clearPendingRunCreate(sessionId, createRequestId, pendingStorage);
      const userMsg: AgentMessage = {
        role: "user",
        content,
        timestamp: new Date().toISOString(),
      } as AgentMessage;
      if (images?.length) userMsg.images = images;
      const updated = [...messages, userMsg];
      if (!hideUserMessage) setMessages(updated);
      if (currentSessionId && !hideUserMessage) {
        const isFirstUserMsg = messages.filter((m) => m.role === "user").length === 0;
        if (isFirstUserMsg) {
          renameSessionFromFirstUserMessage(currentSessionId, content).catch(() => {});
        }
      }

      /* ── Auto-scan user message for profile signals ── */
      const sesId = currentSessionId ? String(currentSessionId) : "default";
      // 0.11.0-B: signal dedup is per-conversation, not global.
      if (seenSignalSessionRef.current !== sesId) {
        seenSignalSessionRef.current = sesId;
        seenSignalKeys.current = new Map();
      }
      const bucketKey = String(sesId ?? "default");
      if (!seenSignalKeys.current.has(bucketKey)) seenSignalKeys.current.set(bucketKey, new Set());
      const sessionSeen = seenSignalKeys.current.get(bucketKey)!;
      const priorUserContent = messages.filter((message) => message.role === "user").map((message) => message.content);
      const captureAllowed = !hideUserMessage && sessionId !== null
        && permitsProfileSignalCapture(originalContent, priorUserContent);
      const extracted = captureAllowed ? scanMessage(content, sesId) : [];

      // If regex found few signals but message is substantial, add raw_context for LLM enrichment
      const rawCtx = captureAllowed ? maybeRawContext(content, extracted.length, sesId) : null;
      if (rawCtx) {
        extracted.push(rawCtx);
      }

      const persistProfileSignals = (runId: string, inputRequestId: string) => {
        const admittedSignals = deduplicateSignals(extracted, sessionSeen);
        if (admittedSignals.length === 0) return;
        fetch("/api/data/signals/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ origin: "agent_chat", runId, requestId: inputRequestId, signals: admittedSignals }),
        }).catch(() => { /* fire-and-forget */ });
      };

      // Show thinking indicator immediately
      const assistantMsg: AgentMessage = {
        role: "assistant",
        content: "",
        timestamp: new Date().toISOString(),
      };
      setMessages(hideUserMessage ? messages : updated);
      streamContentRef.current = "";
      setStreamText("");
      setStreaming(true);
      setPhase("understanding");
      setExecutingTool(undefined);
      setThinkingContent("");
      setStartTime(Date.now());
      setEvalProgress([]);
      setCompletionInfo(null);
      turnItemPrefixRef.current = `turn:${createBrowserRequestId()}`;
      itemSequenceRef.current = 0;
      itemAssemblerRef.current = new AgentItemAssembler(turnItemPrefixRef.current);

      const priorPendingInput = pendingRunInputRef.current;
      const matchingPendingInput = priorPendingInput
        && priorPendingInput.runId === activeRunNotice?.id
        && priorPendingInput.originalContent === originalContent
        && priorPendingInput.originalImages.length === (images?.length || 0)
        && priorPendingInput.originalImages.every((image, index) => image === images?.[index])
          ? priorPendingInput
          : null;
      const pdfExtraction = matchingPendingInput
        ? { context: "", pdfCount: 0, readableCount: 0 }
        : await extractReadOnlyPdfContext(images || []);
      content = matchingPendingInput?.submittedContent || (content + pdfExtraction.context);
      if (!isCurrentTurn()) return;
      if (
        pdfExtraction.pdfCount > 0
        && pdfExtraction.readableCount === 0
        && !(images || []).some((attachment) => attachment.startsWith("data:image/"))
        && originalContent.trim().length < 100
      ) {
        const response: AgentMessage = {
          role: "assistant",
          itemId: `status:${createBrowserRequestId()}`,
          content: "这份 PDF 没有读到可分析的文字。请在当前对话粘贴简历或 JD 正文，我会接着评估；这次没有修改或保存你的简历。",
          timestamp: new Date().toISOString(),
        };
        setMessages(hideUserMessage ? [...messages, response] : [...updated, response]);
        setStreaming(false);
        setPhase(null);
        setExecutingTool(undefined);
        if (sessionId && !activeRunNotice) {
          const session = await getSession(sessionId).catch(() => undefined);
          if (!isCurrentTurn()) return;
          if (session) {
            const requestedTask = inferRequestedTaskFromText(originalContent);
            const guidedSession = isGuidedTaskType(requestedTask)
              ? startOrContinueGuidedSession({
                  existing: resolveActiveGuidedSession({ agentState: session.agentState, interviewState: session.interviewState }),
                  taskType: requestedTask,
                  phase: "document_text_retry",
                  expectedInput: "粘贴简历或 JD 正文，或重新上传清晰文件",
                  summary: "等待补充可读取的文档文字",
                })
              : undefined;
            await updateSession(sessionId, {
              messages: hideUserMessage ? [...session.messages, response] : [...session.messages, userMsg, response],
              agentState: guidedSession ? { ...(session.agentState || {}), guidedSession } : undefined,
            });
          }
        }
        return;
      }
      const sessionForActiveRun = currentSessionId ? await getSession(currentSessionId).catch(() => undefined) : undefined;
      if (!isCurrentTurn()) return;
      const activeGuidedForSubmit = resolveActiveGuidedSession({
        agentState: sessionForActiveRun?.agentState,
        interviewState: sessionForActiveRun?.interviewState,
      });
      const requestedTaskForSubmit = inferRequestedTaskFromText(content);
      const confirmedTaskSwitchForSubmit = Boolean(
        activeGuidedForSubmit
        && requestedTaskForSubmit
        && requestedTaskForSubmit !== activeGuidedForSubmit.taskType
        && isConfirmedGuidedTaskSwitch(content),
      );

      if (
        activeRunNotice?.conversationId === sessionId
        && NON_TERMINAL_DURABLE_RUN_STATUSES.has(activeRunNotice.status)
        && activeRunNotice.status !== "paused"
        && activeRunNotice.taskType !== "interview_coaching"
        && requestedTaskForSubmit
        && requestedTaskForSubmit !== activeRunNotice.taskType
        && !options?.confirmedRunSwitch
      ) {
        setStreaming(false);
        setPhase(null);
        setMessages((current) => current.filter((message) => message.timestamp !== userMsg.timestamp));
        setPendingRunSwitch({ runId: activeRunNotice.id, conversationId: sessionId, content: originalContent, images: requestImages,
          message: `当前「${activeRunNotice.taskType}」尚未结束，确认后先暂停旧任务，再开始新任务。` });
        return;
      }

      if (
        activeRunNotice?.conversationId === sessionId
        && NON_TERMINAL_DURABLE_RUN_STATUSES.has(activeRunNotice.status)
        && activeRunNotice.status !== "paused"
        && !options?.confirmedRunSwitch
        && !confirmedTaskSwitchForSubmit
      ) {
        const pendingInput = matchingPendingInput?.runId === activeRunNotice.id
          ? matchingPendingInput
          : {
              runId: activeRunNotice.id,
              originalContent,
              originalImages: [...(images || [])],
              submittedContent: content,
              requestId: createRequestId,
            };
        pendingRunInputRef.current = pendingInput;
        // Creation and continuation share the server's request-id receipt index.
        // Persist an uncertain receipt across reloads without persisting message bytes here.
        rememberPendingRunCreate(sessionId, originalContent, requestImages, pendingInput.requestId, pendingStorage);
        try {
          const submitted = await submitDurableAgentRunInputClient(activeRunNotice.id, {
            requestId: pendingInput.requestId,
            input: {
              content: pendingInput.submittedContent,
              images: images?.filter((source) => source.startsWith("data:image/")),
              persistInConversation: !hideUserMessage,
            },
          });
          if (!isCurrentTurn()) return;
          if (!submitted) throw new Error("消息未确认写入当前任务");
          persistProfileSignals(submitted.run.id, pendingInput.requestId);
          pendingRunInputRef.current = null;
          clearPendingRunCreate(sessionId, pendingInput.requestId, pendingStorage);
          setActiveRunNotice(activeNoticeFromRun(submitted.run));
        } catch (error) {
          if (!isCurrentTurn()) return;
          if (error instanceof DurableRunRequestError && error.status === 409 && error.safeMessage && !options?.confirmedRunSwitch) {
            pendingRunInputRef.current = null;
            clearPendingRunCreate(sessionId, pendingInput.requestId, pendingStorage);
            setStreaming(false);
            setPhase(null);
            setExecutingTool(undefined);
            setMessages((current) => current.filter((message) => message.timestamp !== userMsg.timestamp));
            setPendingRunSwitch({ runId: activeRunNotice.id, conversationId: sessionId, content: originalContent, images: requestImages, message: error.safeMessage });
            return;
          }
          if (error instanceof DurableRunRequestError && !error.retryable) {
            pendingRunInputRef.current = null;
            clearPendingRunCreate(sessionId, pendingInput.requestId, pendingStorage);
          }
          setStreaming(false);
          setPhase(null);
          setExecutingTool(undefined);
          setMessages((current) => current.filter((message) => message.timestamp !== userMsg.timestamp));
          const safeMessage = error instanceof DurableRunRequestError && error.status === 409 ? error.safeMessage : undefined;
          await appendAssistantStatusMessage(
            safeMessage
              ? `${safeMessage}（可先结束当前任务，再重试本条消息。）`
              : "这条消息暂时未确认送达，请重新发送；当前对话可以继续。",
            "error",
          );
          throw error;
        }
        return;
      }

      if (activeRunNotice?.conversationId === sessionId && confirmedTaskSwitchForSubmit) {
        try {
          const paused = await requestDurableAgentRunPauseClient(activeRunNotice.id, createBrowserRequestId());
          if (!isCurrentTurn()) return;
          if (!paused) throw new Error("当前任务暂停状态未确认");
          setActiveRunNotice(activeNoticeFromRun(paused));
        } catch (error) {
          if (!isCurrentTurn()) return;
          setStreaming(false);
          setPhase(null);
          setExecutingTool(undefined);
          setMessages((current) => current.filter((message) => message.timestamp !== userMsg.timestamp));
          await appendAssistantStatusMessage("切换任务暂未成功，请重新发送这条消息；当前对话可以继续。", "error");
          throw error;
        }
      }

      const imageDataUris = (images || []).filter((src) => typeof src === "string" && src.startsWith("data:image/"));
      const runAttachments = imageDataUris.length > 0 ? imageDataUris : undefined;
      const requestedImageTask = inferRequestedTaskFromText(content);
      const directImageTask = imageDataUris.length > 0 && imageDataUris.length === images?.length
        && (requestedImageTask === "jd_evaluation" || requestedImageTask === "resume_diagnosis")
          ? requestedImageTask
          : null;
      const imageIntakeToolTimestamp = imageDataUris.length ? new Date().toISOString() : "";
      let imageIntakeToolMessage: AgentMessage | null = null;

      const upsertImageIntakeToolMessage = (message: AgentMessage) => {
        imageIntakeToolMessage = message;
        setMessages((prev) => {
          const copy = [...prev];
          const existingIndex = copy.findIndex((item) =>
            item.role === "tool" &&
            item.toolName === "recognize_document_image" &&
            item.timestamp === imageIntakeToolTimestamp
          );
          if (existingIndex >= 0) {
            copy[existingIndex] = message;
            return copy;
          }
          const anchorIndex = copy.length > 0 && copy[copy.length - 1]?.role === "assistant" && copy[copy.length - 1]?.content === ""
            ? copy.length - 1
            : copy.length;
          copy.splice(anchorIndex, 0, message);
          return copy;
        });
      };

      const beginImageIntake = () => {
        setPhase("extracting_ocr");
        setExecutingTool("recognize_document_image");
        upsertImageIntakeToolMessage({
          role: "tool",
          toolName: "recognize_document_image",
          content: `正在识别 ${imageDataUris.length} 张图片...`,
          toolResult: {
            success: true,
            result: `正在识别 ${imageDataUris.length} 张图片...`,
            uiPayload: {
              type: "image_intake",
              status: "running",
              imagesCount: imageDataUris.length,
            },
          },
          timestamp: imageIntakeToolTimestamp,
        });
      };
      if (imageDataUris.length > 0 && !directImageTask) beginImageIntake();

      if (!isCurrentTurn()) return;

      const controller = new AbortController();
      abortRef.current = controller;
      let durableRunId: string | null = null;
      let workerOwnedRun = false;

      try {
        // ── Durable worker orchestration ──
        let earlyCreatedRun: DurableRunCreateResponse | null = null;
        const sessionMessages = updated.map((m, index) => ({
          role: m.role,
          content: index === updated.length - 1 ? content : m.content,
        }));

        const currentSessionForRun = currentSessionId ? await getSession(currentSessionId) : undefined;
        if (!isCurrentTurn()) return;
        const memoryDigest = currentSessionForRun?.memoryDigest;
        const agentState = markOfferStateStaleFromText(currentSessionForRun?.agentState, content) || currentSessionForRun?.agentState;
        const journeyArtifacts = collectArtifactRefsFromSafePayloads([
          ...(currentSessionForRun?.messages || []).filter((message) => message.role === "tool").map((message) => message.toolResult),
        ]);
        const activeGuidedSession = resolveActiveGuidedSession({
          agentState,
          interviewState: currentSessionForRun?.interviewState,
        });
        if (directImageTask && currentSessionId &&
          (!activeGuidedSession || activeGuidedSession.taskType === directImageTask)) {
          try {
            rememberCreateRequest();
            earlyCreatedRun = await createDurableAgentRunClient({
              requestId: createRequestId,
              conversationId: currentSessionId,
              input: { content, images: runAttachments, persistInConversation: !hideUserMessage },
              entryHints: {
                ...({ imageDocumentType: "resume" as const }),
                ...(journeyArtifacts.length > 0 ? { journeyArtifacts } : {}), agentId: explicitForcedAgentId || taskAgentId(directImageTask), source: "agent_chat" },
            });
            if (!isCurrentTurn()) return;
            if (earlyCreatedRun?.admission?.kind === "defer_switch") {
              setStreaming(false);
              setPhase(null);
              setMessages((current) => {
                const next = [...current];
                const lastIndex = next.length - 1;
                if (next[lastIndex]?.role === "assistant" && !next[lastIndex]?.content) {
                  next[lastIndex] = {
                    ...next[lastIndex],
                    content: earlyCreatedRun?.admission?.safeMessage || "当前任务尚未到达安全切换点，请先完成、取消或暂停它。",
                  };
                }
                return next;
              });
              return;
            }
            if (earlyCreatedRun?.assignment.owner === "worker" && earlyCreatedRun.run) {
              persistProfileSignals(earlyCreatedRun.run.id, createRequestId);
              clearCreateRequest();
              workerOwnedRun = true;
              durableRunId = earlyCreatedRun.run.id;
              setActiveRunNotice({ ...activeNoticeFromRun(earlyCreatedRun.run), phase: "understanding" });
              abortRef.current = null;
              return;
            }
            clearCreateRequest();
          } catch (error) {
            if (error instanceof DurableRunOwnershipUnknownError) throw error;
            clearCreateRequest();
            earlyCreatedRun = null;
          }
        }
        const requestedTaskForSwitch = inferRequestedTaskFromText(content);
        const confirmedGuidedSwitch =
          Boolean(activeGuidedSession && requestedTaskForSwitch && requestedTaskForSwitch !== activeGuidedSession.taskType && isConfirmedGuidedTaskSwitch(content));
        let rebindResolution: InterviewRebindResolution | null = null;
        if (!explicitForcedAgentId && currentSessionForRun?.interviewState?.planSnapshot) {
          const decision = classifyInterviewMaterialReference(content);
          if (decision.intent !== "continue_current_session") {
            const materialRecords = await loadInterviewMaterialRecords();
            if (!isCurrentTurn()) return;
            const match = matchInterviewMaterialReference(decision, materialRecords);
            rebindResolution = resolveInterviewRebindAction(decision, match);
          }
        }

        const preferredDocumentType = imageDataUris.length
          ? inferPreferredDocumentTypeFromText(content)
          : undefined;
        let imageIntake: ImageIntakeResult | null = null;
        if (imageDataUris.length > 0) {
          if (directImageTask) beginImageIntake();
          const intakeController = new AbortController();
          const intakeTimeout = window.setTimeout(() => intakeController.abort(), IMAGE_INTAKE_TIMEOUT_MS);
          let intakeFailure = "";
          try {
            const intakeRes = await fetch("/api/agent/image-intake", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: intakeController.signal,
              body: JSON.stringify({
                images: imageDataUris,
                userText: content,
                preferredDocumentType,
              }),
            });
            const intakeJson = await intakeRes.json().catch(() => ({}));
            if (intakeRes.ok && intakeJson.success) {
              imageIntake = intakeJson.data as ImageIntakeResult;
            } else {
              intakeFailure = String(intakeJson.error || `image intake HTTP ${intakeRes.status}`);
            }
          } catch (err) {
            intakeFailure = err instanceof Error ? err.message : "image intake failed";
          } finally {
            window.clearTimeout(intakeTimeout);
          }
          if (!isCurrentTurn()) return;
          if (!imageIntake) {
            imageIntake = {
              documentType: "unknown",
              confidence: 0,
              extractedText: "",
              quality: "unknown",
              reason: intakeFailure || "图片识别失败",
              errors: [intakeFailure || "图片识别失败"],
              perImage: [],
            };
          }
          const intakeDecision = routeImageIntake(content, imageIntake);
          upsertImageIntakeToolMessage({
            role: "tool",
            toolName: "recognize_document_image",
            content: buildImageIntakeStatusText(content, imageIntake),
            toolResult: {
              success: intakeDecision.route !== "retry_image",
              result: buildImageIntakeToolSummary(intakeDecision, imageIntake),
              data: imageIntake,
              uiPayload: {
                type: "image_intake",
                status: intakeDecision.route === "retry_image" ? "failed" : "done",
                imagesCount: imageDataUris.length,
                documentType: intakeDecision.documentType,
                route: intakeDecision.route,
                confidence: intakeDecision.confidence,
                quality: intakeDecision.quality || "unknown",
                reason: intakeDecision.reason,
                clarificationQuestion: intakeDecision.clarificationQuestion,
                retryHint: intakeDecision.retryHint,
                preview: imageIntake.extractedText ? imageIntake.extractedText.slice(0, 180) : "",
                perImage: imageIntake.perImage || [],
              },
            },
            timestamp: imageIntakeToolTimestamp,
          });
          setPhase("understanding");
          setExecutingTool(undefined);
        }

        const currentReferenceResumeSaveState =
          (agentState?.referenceResumeSave && typeof agentState.referenceResumeSave === "object"
            ? agentState.referenceResumeSave
            : undefined) as ReferenceResumeSaveSessionState | undefined;
        let pendingReferenceResumeSaveForRun: PendingReferenceResumeSaveAction | undefined =
          currentReferenceResumeSaveState?.pending;
        const detectedReferenceResumeSave = imageDataUris.length > 0
          ? buildPendingReferenceResumeSaveFromImage(content, imageDataUris.length, imageIntake)
          : buildPendingReferenceResumeSave({
              userText: content,
              resumeText: content,
              source: "paste",
            });

        if (detectedReferenceResumeSave) {
          if (!detectedReferenceResumeSave.roleCategory) {
            const askedPending: PendingReferenceResumeSaveAction = {
              ...detectedReferenceResumeSave,
              askedRoleCategoryAt: new Date().toISOString(),
            };
            const roleQuestion = buildReferenceResumeRoleQuestion(askedPending);
            const finalAssistant: AgentMessage = {
              ...assistantMsg,
              content: roleQuestion,
              agent_id: "resume",
            };
            streamContentRef.current = roleQuestion;
            setStreamText(roleQuestion);
            setPhase(null);
            setExecutingTool(undefined);
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last && last.role === "assistant" && last.content === "") copy[copy.length - 1] = finalAssistant;
              else copy.push(finalAssistant);
              return copy;
            });

            if (currentSessionId && currentSessionForRun) {
              const fullMessages = [...currentSessionForRun.messages];
              const taggedUserMsg = { ...userMsg, agent_id: "resume" };
              if (!hideUserMessage) fullMessages.push(taggedUserMsg);
              const persistedImageIntakeToolMessage = imageIntakeToolMessage as AgentMessage | null;
              if (!hideUserMessage && persistedImageIntakeToolMessage) {
                fullMessages.push({ ...persistedImageIntakeToolMessage, agent_id: "resume" });
              }
              fullMessages.push(finalAssistant);

              const isFirstUserMsg = currentSessionForRun.messages.filter((m) => m.role === "user").length === 0;
              const needsTitle =
                !currentSessionForRun.interviewState?.planSnapshot &&
                (isFirstUserMsg ||
                  !currentSessionForRun.title ||
                  currentSessionForRun.title === "新对话" ||
                  currentSessionForRun.title === "新的对话");
              const nextMemoryDigest = await generateMemoryDigestWithStatus(fullMessages, memoryDigest);
              if (!isCurrentTurn()) return;
              await updateSession(currentSessionId, {
                messages: fullMessages,
                title: needsTitle ? makeSessionTitle(content) : undefined,
                memoryDigest: nextMemoryDigest,
                interviewState: currentSessionForRun.interviewState,
                agentState: {
                  ...(agentState || {}),
                  referenceResumeSave: { pending: askedPending },
                  guidedSession: startOrContinueGuidedSession({
                    existing: activeGuidedSession,
                    taskType: "reference_resume_save",
                    agentId: "resume",
                    phase: "role_category_confirmation",
                    expectedInput: "确认优秀简历要保存到哪个岗位类别，例如 AI产品经理、AI运营、AI售前",
                    summary: "等待确认优秀简历岗位类别",
                    source: "reference_resume_save",
                  }),
                },
              });
              if (isCurrentTurn()) await refreshSessions();
            }

            return;
          }

          pendingReferenceResumeSaveForRun = detectedReferenceResumeSave;
        }

        const routedContent = content;
        const shouldBypassConversationLocks = Boolean(explicitForcedAgentId);
        const activeGuidedSessionForRun = shouldBypassConversationLocks ? null : activeGuidedSession;
        const forcedAgentId =
          explicitForcedAgentId
            ? explicitForcedAgentId
            : pendingReferenceResumeSaveForRun
            ? "resume"
            : confirmedGuidedSwitch && requestedTaskForSwitch
            ? taskAgentId(requestedTaskForSwitch)
            : activeGuidedSessionForRun
            ? taskAgentId(activeGuidedSessionForRun.taskType)
            : !shouldBypassConversationLocks && currentSessionForRun?.interviewState?.planSnapshot
            ? "interview"
            : undefined;
        // 0.11.0-A: the browser no longer routes. The turn goes straight to
        // run creation with hints; the worker's envelope decides the task and
        // streams intent/agent_switch events back. Labels update from events.
        const routeForcedAgentId = forcedAgentId;
        const interviewState = shouldBypassConversationLocks ? undefined : currentSessionForRun?.interviewState;
        if (!earlyCreatedRun) rememberCreateRequest();
        const created = earlyCreatedRun || await createDurableAgentRunClient({
          requestId: createRequestId,
          conversationId: currentSessionId,
          input: { content, images: runAttachments, persistInConversation: !hideUserMessage },
          entryHints: {
            ...(routeForcedAgentId ? { agentId: routeForcedAgentId } : {}),
            ...(["jd", "offer", "resume"].includes(String(imageIntake?.documentType))
              ? { imageDocumentType: imageIntake!.documentType as "jd" | "offer" | "resume" }
              : {}),
            ...(journeyArtifacts.length > 0 ? { journeyArtifacts } : {}),
            source: "agent_chat",
          },
        });
        if (!isCurrentTurn()) return;
        if (created?.admission?.kind === "defer_switch") {
          setStreaming(false);
          setPhase(null);
          // Ticket 11 Q6: switch-point receipts are status, not business answers;
          // drop the optimistic placeholder and toast instead of writing a bubble.
          setMessages((current) => {
            const next = [...current];
            const lastIndex = next.length - 1;
            if (next[lastIndex]?.role === "assistant" && !next[lastIndex]?.content) next.pop();
            return next;
          });
          toast?.showToast(created.admission?.safeMessage || "当前任务尚未到达安全切换点，请先完成、取消或暂停它。", "info");
          return;
        }
        const createdRun = created?.run || null;
        if (createdRun && created?.assignment.owner !== "worker") {
          throw new Error(`Agent runtime 返回了不支持的执行模式：${created?.assignment.owner ?? "unknown"}。请将服务端 AGENT_RUNTIME_MODE 设置为 worker_all。`);
        }
        if (createdRun) {
          persistProfileSignals(createdRun.id, createRequestId);
          clearCreateRequest();
          workerOwnedRun = true;
          durableRunId = createdRun.id;
          const admittedAgentId = (createdRun as { agentId?: string }).agentId;
          setActiveAgent({
            id: admittedAgentId || routeForcedAgentId || "general",
            name: admittedAgentId ? admittedAgentId : (routeForcedAgentId || "通用助手"),
            description: "",
            toolNames: [],
            priority: 0,
            suggestions: [],
          });
          setActiveRunNotice({
            ...activeNoticeFromRun(createdRun),
            phase: "understanding",
            guidedTaskId: activeGuidedSessionForRun?.taskId,
            guidedTaskPhase: activeGuidedSessionForRun?.phase,
          });
          abortRef.current = null;
          return;
        }

        setStreaming(false);
        setPhase(null);
        setMessages((current) => {
          const last = current[current.length - 1];
          return last?.role === "assistant" && !last.content.trim() ? current.slice(0, -1) : current;
        });
        await appendAssistantStatusMessage("这个请求没有创建可执行的任务。请换个说法，或到岗位发现工作台直接发起扫描。", "info");
        return;

      } catch (err: unknown) {
        if (!isCurrentTurn()) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!(err instanceof DurableRunOwnershipUnknownError)) clearCreateRequest();
        const errorMsg = userFacingAgentRunError(err);
        console.error("[agent] turn failed", {
          sessionId: currentSessionId,
          runId: durableRunId,
          error: err instanceof Error ? err.message : String(err),
        });
        if (durableRunId) {
          setActiveRunNotice((prev) => (prev?.id === durableRunId ? { ...prev, status: "failed" } : prev));
          window.setTimeout(() => {
            setActiveRunNotice((prev) => (prev?.id === durableRunId ? null : prev));
          }, 2500);
        }
        setStreaming(false);
        setPhase(null);
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          return last?.role === "assistant" && !last.content.trim() ? prev.slice(0, -1) : prev;
        });
        await appendAssistantStatusMessage(errorMsg, "error");
        throw err;
      } finally {
        if (isCurrentTurn() && !workerOwnedRun) {
          setStreaming(false);
          setPhase(null);
        }
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [activeRunNotice, messages, currentSessionId, conversationReady, sessionLoadError, makeSessionTitle, renameSessionFromFirstUserMessage, generateMemoryDigestWithStatus, refreshLatestRollbackProposal, refreshSessions, appendAssistantStatusMessage],
  );

  useEffect(() => {
    if (pendingRunSwitch && pendingRunSwitch.conversationId !== currentSessionId) setPendingRunSwitch(null);
  }, [pendingRunSwitch, currentSessionId]);

  const confirmPendingRunSwitch = useCallback(async () => {
    const pending = pendingRunSwitch;
    if (!pending || pending.conversationId !== currentSessionId) return;
    setPendingRunSwitch(null);
    try {
      const paused = await requestDurableAgentRunPauseClient(pending.runId, createBrowserRequestId());
      if (!paused) throw new Error("当前任务暂停状态未确认");
      setActiveRunNotice(activeNoticeFromRun(paused));
      await sendMessage(pending.content, pending.images, { confirmedRunSwitch: true });
    } catch (error) {
      setStreaming(false);
      setPhase(null);
      await appendAssistantStatusMessage("切换任务暂未成功，旧任务已暂停；可重试本条消息或恢复旧任务。", "error");
      throw error;
    }
  }, [pendingRunSwitch, currentSessionId, sendMessage, appendAssistantStatusMessage]);

  const cancelPendingRunSwitch = useCallback(() => setPendingRunSwitch(null), []);

  useEffect(() => {
    if (!mounted || !conversationReady || streaming || !currentSessionId || messages.length > 0) return;

    let cancelled = false;
    const bootstrapInterview = async () => {
      const session = await getSession(currentSessionId);
      if (cancelled || !session?.interviewState?.planSnapshot) return;
      if (session.messages.some((m) => m.role === "user" || m.role === "assistant")) return;
      if (interviewBootstrapRef.current === currentSessionId) return;

      interviewBootstrapRef.current = currentSessionId;
      await sendMessage("开始模拟面试：请根据当前面试准备快照直接出第一题，不要先解释。", undefined, { hideUserMessage: true });
    };

    bootstrapInterview().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mounted, conversationReady, streaming, currentSessionId, messages.length, sendMessage]);

  const handleStopStreaming = useCallback(async () => {
    const activeRun = activeRunNotice;
    if (activeRun && NON_TERMINAL_DURABLE_RUN_STATUSES.has(activeRun.status)) {
      if (activeRunAction) return;
      const sessionId = currentSessionId;
      const generation = sessionGenerationRef.current;
      const isCurrentAction = () => currentSessionIdRef.current === sessionId && sessionGenerationRef.current === generation;
      setActiveRunAction("cancel");
      try {
        const cancelled = await requestDurableAgentRunCancelClient(activeRun.id, createBrowserRequestId());
        if (!isCurrentAction()) return;
        if (!cancelled) throw new Error("取消请求未确认");
        setActiveRunNotice(activeNoticeFromRun(cancelled));
        setStreaming(false);
        setPhase(null);
        setExecutingTool(undefined);
      } catch {
        if (!isCurrentAction()) return;
        await appendAssistantStatusMessage("停止请求暂未成功，任务可能仍在运行。你可以使用上方“取消”重试。", "error");
      } finally {
        if (isCurrentAction()) setActiveRunAction(null);
      }
      return;
    }
    turnGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setPhase(null);
    setExecutingTool(undefined);
    setThinkingContent("");
    setActiveAgent(null);
  }, [activeRunAction, activeRunNotice, currentSessionId, appendAssistantStatusMessage]);

  const handleNewSession = useCallback(async () => {
    const generation = sessionGenerationRef.current;
    const id = await createSession([]);
    if (!conversationInstanceActiveRef.current || sessionGenerationRef.current !== generation) return;
    clearSessionActivity();
    setSessionLoadError(null);
    manualSessionSwitchRef.current = id;
    replaceUrlForSelectedSession(id);
    currentSessionIdRef.current = id;
    setCurrentSessionId(id);
    setMessages([]);
    await refreshSessions();
  }, [clearSessionActivity, replaceUrlForSelectedSession, refreshSessions]);

  useEffect(() => {
    if (!mounted || !conversationReady || streaming || !currentSessionId) return;
    const requestedSessionId = searchParams.get("sessionId");
    if (requestedSessionId && Number(requestedSessionId) !== currentSessionId) return;
    if (searchParams.get("newSession") === "1" && !requestedSessionId && createdHandoffSessionIdRef.current !== currentSessionId) return;
    const jdId = searchParams.get("jdId");
    const intent = searchParams.get("intent");
    if (!jdId || intent !== "evaluate") return;
    const handoffKey = `${currentSessionId}:jd:evaluate:${jdId}`;
    if (handoffKeyRef.current === handoffKey || hasConsumedHandoff(handoffKey)) {
      clearConsumedHandoffParams();
      return;
    }
    handoffKeyRef.current = handoffKey;
    markHandoffConsumed(handoffKey);
    clearConsumedHandoffParams();
    const startEvaluation = async () => {
      let prompt = "";
      try {
        const res = await fetch(`/api/data/jds?id=${encodeURIComponent(jdId)}`, { cache: "no-store" });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success && json.data) {
          prompt = buildSavedJDEvaluationPrompt(jdId, json.data as SavedJDForEvaluation);
        }
      } catch {
        // Fall back to the JD context tool below.
      }
      if (!prompt) {
        prompt = [
          "请结合我的简历评估 JD 库里的这份职位。",
          `JD ID：${jdId}`,
          "你现在就是 JD 评估 Agent。请先读取我的简历或求职画像，再用 get_recent_jd_context 读取这个 jdId，最后调用 evaluate_jd_full。",
          "不要让我重新粘贴 JD；如果读取失败，请说明读取失败的具体原因。",
        ].join("\n");
      }
      queueMicrotask(() => {
        sendMessage(prompt, undefined, { hideUserMessage: true, forcedAgentId: "evaluate" }).catch(() => {});
      });
    };
    startEvaluation().catch(() => {});
  }, [mounted, conversationReady, streaming, currentSessionId, searchParams, sendMessage, clearConsumedHandoffParams]);

  useEffect(() => {
    if (!mounted || !conversationReady || streaming || !currentSessionId) return;
    const requestedSessionId = searchParams.get("sessionId");
    if (requestedSessionId && Number(requestedSessionId) !== currentSessionId) return;
    if (searchParams.get("newSession") === "1" && !requestedSessionId && createdHandoffSessionIdRef.current !== currentSessionId) return;
    const applicationId = searchParams.get("applicationId");
    if (!applicationId) return;
    if (!Number.isSafeInteger(Number(applicationId)) || Number(applicationId) < 1) {
      setSessionLoadError("投递记录 ID 无效，请从投递追踪重新打开。");
      return;
    }
    const intent = searchParams.get("intent") || "open";
    const company = searchParams.get("company") || "";
    const role = searchParams.get("role") || "";
    const handoffKey = `${currentSessionId}:application:${intent}:${applicationId}`;
    if (handoffKeyRef.current === handoffKey || hasConsumedHandoff(handoffKey)) {
      clearConsumedHandoffParams();
      return;
    }
    handoffKeyRef.current = handoffKey;
    markHandoffConsumed(handoffKey);
    clearConsumedHandoffParams();

    const intentText = intent === "negotiate"
      ? "生成谈薪策略"
      : intent === "ask_hr"
        ? "整理 HR 问询点"
        : intent === "interview"
          ? "准备面试"
          : intent === "retro"
            ? "做阶段复盘"
            : "给出下一步建议";
    queueMicrotask(() => {
      sendMessage(
        intent === "negotiate" || intent === "ask_hr"
          ? buildApplicationOfferFollowupPrompt(Number(applicationId), intent)
          : [
          `请围绕投递追踪里的 applicationId=${applicationId} ${intentText}。`,
          company || role ? `已知上下文：${company} ${role}` : "",
          "先调用 get_application_context 读取 application 上下文和事件，不要让我重新粘贴 JD 或 Offer 信息。",
          "如果上下文不足，请明确说明缺什么；不要编造不存在的 JD、Offer 或 HR 回复。",
        ].filter(Boolean).join("\n"),
        undefined,
        { hideUserMessage: true, ...((intent === "negotiate" || intent === "ask_hr") ? { forcedAgentId: "offer" } : {}) },
      ).catch(() => {});
    });
  }, [mounted, conversationReady, streaming, currentSessionId, searchParams, sendMessage, clearConsumedHandoffParams]);

  useEffect(() => {
    if (!mounted || !conversationReady || streaming || !currentSessionId) return;
    const requestedSessionId = searchParams.get("sessionId");
    if (requestedSessionId && Number(requestedSessionId) !== currentSessionId) return;
    if (searchParams.get("newSession") === "1" && !requestedSessionId && createdHandoffSessionIdRef.current !== currentSessionId) return;
    const offerId = searchParams.get("offerId");
    const offerReportId = searchParams.get("offerReportId");
    const intent = searchParams.get("intent");
    if (!offerId && !offerReportId) return;

    const handoffKey = `${currentSessionId}:offer:${intent || "open"}:${offerId || ""}:${offerReportId || ""}`;
    if (handoffKeyRef.current === handoffKey || hasConsumedHandoff(handoffKey)) {
      clearConsumedHandoffParams();
      return;
    }
    handoffKeyRef.current = handoffKey;
    markHandoffConsumed(handoffKey);
    clearConsumedHandoffParams();

    if (offerId && intent === "evaluate") {
      queueMicrotask(() => {
        sendMessage(`请评估 Offer 工作台里的 offerId=${offerId}。直接调用 evaluate_offer，不要让我重新粘贴 Offer。`, undefined, { hideUserMessage: true, forcedAgentId: "offer" }).catch(() => {});
      });
      return;
    }
    if (offerReportId && intent === "negotiate") {
      queueMicrotask(() => {
        sendMessage(`请基于已保存的 Offer 报告 offerReportId=${offerReportId} 生成谈判策略。优先调用 generate_offer_negotiation_strategy，不要重新评估 Offer。`, undefined, { hideUserMessage: true, forcedAgentId: "offer" }).catch(() => {});
      });
      return;
    }
    if (offerReportId && intent === "ask_hr") {
      queueMicrotask(() => {
        sendMessage(`请基于已保存的 Offer 报告 offerReportId=${offerReportId} 生成 HR 问询清单。优先调用 generate_offer_hr_question_list，不要重新评估 Offer。`, undefined, { hideUserMessage: true, forcedAgentId: "offer" }).catch(() => {});
      });
      return;
    }
    if (offerReportId) {
      queueMicrotask(() => {
        sendMessage(`请读取并解释已保存的 Offer 报告 offerReportId=${offerReportId}。优先调用 read_offer_report，不要重新评估 Offer。`, undefined, { hideUserMessage: true, forcedAgentId: "offer" }).catch(() => {});
      });
    }
  }, [mounted, conversationReady, streaming, currentSessionId, searchParams, sendMessage, clearConsumedHandoffParams]);

  const handleSelectSession = useCallback(async (id: number) => {
    if (id === currentSessionIdRef.current && !sessionLoadError) return;
    const cachedSession = sessions.find((item) => item.id === id);
    if (!cachedSession) return;
    const requestId = ++sessionSelectionRequestRef.current;
    sessionUrlSelectionPendingRef.current = null;
    clearSessionActivity();
    setSessionSelectionPending(true);
    setSessionLoadError(null);
    manualSessionSwitchRef.current = id;
    replaceUrlForSelectedSession(id);
    currentSessionIdRef.current = id;
    setCurrentSessionId(id);
    setMessages(cachedSession.messages);
    const sessionGeneration = sessionGenerationRef.current;
    const turnGeneration = turnGenerationRef.current;

    const session = await getSession(id, { preferServer: true, requireServer: true }).catch(() => undefined);
    if (requestId !== sessionSelectionRequestRef.current || currentSessionIdRef.current !== id
      || sessionGenerationRef.current !== sessionGeneration || turnGenerationRef.current !== turnGeneration) return;
    if (!session || session.deletedAt) {
      setSessionLoadError("无法加载该对话，请重试或选择其他对话。");
    } else {
      const messagesWithFeedback = await withLatestTerminalFeedback(id, session.messages);
      if (requestId !== sessionSelectionRequestRef.current || currentSessionIdRef.current !== id) return;
      setMessages(messagesWithFeedback);
      setSessions((current) => current.map((item) => item.id === id ? session : item));
    }
    setSessionSelectionPending(false);
  }, [clearSessionActivity, replaceUrlForSelectedSession, sessionLoadError, sessions]);

  const handleDeleteSession = useCallback(async (id: number) => {
    const selectionGeneration = sessionGenerationRef.current;
    const isStillSelected = () => currentSessionIdRef.current === id && sessionGenerationRef.current === selectionGeneration;
    const session = await getSession(id);
    if (!session) return;
    const receipt = await softDeleteSession(id);
    setUndoToast({ id, title: session.title, undoUntil: receipt.undoUntil });

    // If deleting current session, switch to another
    if (isStillSelected()) {
      const remaining = await refreshSessions();
      if (isStillSelected() && remaining.length > 0) {
        const nextId = remaining[0].id!;
        clearSessionActivity();
        manualSessionSwitchRef.current = nextId;
        replaceUrlForSelectedSession(nextId);
        currentSessionIdRef.current = nextId;
        setCurrentSessionId(nextId);
        setMessages(remaining[0].messages);
      } else if (isStillSelected()) {
        const newId = await createSession([]);
        if (isStillSelected()) {
          clearSessionActivity();
          manualSessionSwitchRef.current = newId;
          replaceUrlForSelectedSession(newId);
          currentSessionIdRef.current = newId;
          setCurrentSessionId(newId);
          setMessages([]);
        }
      }
    }
    await refreshSessions();
  }, [clearSessionActivity, replaceUrlForSelectedSession, refreshSessions, setUndoToast]);

  const handleUndoDelete = useCallback(async (id: number) => {
    await undoDeleteSession(id);
    setUndoToast(null);
    await refreshSessions();
    // If no current session (deleted was the only one), select restored
    if (!currentSessionId) {
      const session = await getSession(id);
      if (session) {
        manualSessionSwitchRef.current = id;
        replaceUrlForSelectedSession(id);
        currentSessionIdRef.current = id;
        setCurrentSessionId(id);
        setMessages(session.messages);
      }
    }
  }, [currentSessionId, replaceUrlForSelectedSession, refreshSessions, setUndoToast]);

  const handlePinSession = useCallback(async (id: number, pinned: boolean) => {
    await pinSession(id, pinned);
    await refreshSessions();
  }, [refreshSessions]);



  const currentSession = currentSessionId
    ? sessions.find((session) => session.id === currentSessionId)
    : undefined;
  const showActiveRunToolbar = Boolean(
    activeRunNotice && NON_TERMINAL_DURABLE_RUN_STATUSES.has(activeRunNotice.status),
  );
  // 0.11.0-C 单写者:空会话的欢迎语只存在于渲染层,刷新后依然出现。
  const displayMessages = messages.length === 0 ? [WELCOME] : messages;


  return {
    searchParams,
    messages,
    setMessages,
    streaming,
    setStreaming,
    channelHealth,
    streamText,
    setStreamText,
    phase,
    setPhase,
    executingTool,
    setExecutingTool,
    thinkingContent,
    setThinkingContent,
    startTime,
    setStartTime,
    sessions,
    setSessions,
    currentSessionId,
    setCurrentSessionId,
    undoToast,
    setUndoToast,
    mounted,
    conversationReady,
    setMounted,
    activeAgent,
    setActiveAgent,
    agentSwitchedAt,
    setAgentSwitchedAt,
    evalProgress,
    setEvalProgress,
    programProgress,
    setProgramProgress,
    analystCanvas,
    setAnalystCanvas,
    completionInfo,
    setCompletionInfo,
    resultQuality,
    setResultQuality,
    sessionLoadError,
    setSessionLoadError,
    storedRunNotice,
    setActiveRunNotice,
    activeRunNotice,
    activeRunAction,
    setActiveRunAction,
    latestRollbackProposal,
    setLatestRollbackProposal,
    rollbackAction,
    setRollbackAction,
    abortRef,
    streamContentRef,
    interviewBootstrapRef,
    seenSignalKeys,
    seenSignalSessionRef,
    handoffKeyRef,
    handoffSessionCreateKeyRef,
    createdHandoffSessionIdRef,
    manualSessionSwitchRef,
    durableRunCursorsRef,
    pendingRunInputRef,
    currentSessionIdRef,
    sessionGenerationRef,
    observerGenerationRef,
    turnGenerationRef,
    itemAssemblerRef,
    itemSequenceRef,
    turnItemPrefixRef,
    rafRef,
    clearSessionActivity,
    makeSessionTitle,
    generateMemoryDigestWithStatus,
    renameSessionFromFirstUserMessage,
    appendAssistantStatusMessage,
    handleGateDecision,
    refreshLatestRollbackProposal,
    clearConsumedHandoffParams,
    replaceUrlForSelectedSession,
    handleResumeActiveRun,
    handlePauseActiveRun,
    handleRollbackLatestProposal,
    handleCancelActiveRun,
    sendMessage,
    pendingRunSwitch: activePendingRunSwitch,
    confirmPendingRunSwitch,
    cancelPendingRunSwitch,
    handleStopStreaming,
    handleNewSession,
    handleSelectSession,
    handleDeleteSession,
    handleUndoDelete,
    handlePinSession,
    currentSession,
    showActiveRunToolbar,
    displayMessages,
  };
}
