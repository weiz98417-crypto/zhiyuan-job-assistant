"use client";

/**
 * AgentChat — assistant-ui 换芯后的聊天壳(0.11.0-D2,ADR-0037)。
 *
 * 通用聊天问题(滚动、输入、IME、可达性)由 @assistant-ui/react 的
 * ExternalStoreRuntime 模式承担;消息源仍是 page.tsx 的合并层
 * (mergeServerTranscript 输出),worker 是唯一写者,Run 状态驱动运行态。
 * 领域卡片见 AgentDomainCards / assistant-ui/AgentToolCards。
 *
 * 语义冻结:不提供 onEdit/onReload/分支回调(durable Run 不可变)。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssistantRuntimeProvider, useExternalStoreRuntime } from "@assistant-ui/react";
import { requireBrowserOwner, assertBrowserOwner } from "@/lib/browser-owner";
import { DurableRunRequestError } from "@/lib/agent/runtime/durable-run-client";
import { EMPTY_CHAT_DRAFT, loadSessionDraft, saveSessionDraft, type ChatDraft } from "@/lib/agent/session-drafts";
import type { AppendMessage } from "@assistant-ui/react";
import type { AgentMessage, InterviewSessionState } from "@/types";
import type { AgentArtifactRef } from "@/lib/agent/task-journey";
import { isRunActive, appendMessageToSubmission, convertTranscript, type AgentPhase } from "./assistant-chat";
import { EvalCompletionNotice, InterviewBindingBar } from "./AgentDomainCards";
import InterviewRecapSummaryCard from "./InterviewRecapSummaryCard";
import type { CompletionInfo, EvalBlockProgress } from "./AgentDomainCards";
import AgentActivityTrack from "./AgentActivityTrack";
import SuggestionChips from "./SuggestionChips";
import type { SuggestionChip } from "./SuggestionChips";
import { AgentShellActionsContext } from "./assistant-ui/AgentToolCards";
import { AgentThreadMessages } from "./assistant-ui/AgentThreadMessages";
import { AgentComposer, type ComposerAttachment } from "./assistant-ui/AgentComposer";
import { VoiceCoachBar } from "./assistant-ui/VoiceCoachBar";

export type { CompletionInfo, EvalBlockProgress } from "./AgentDomainCards";
export type { AgentPhase } from "./assistant-chat";

const MAX_IMAGES = 5;
const VALID_FILE_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
const ACTIVITY_RUN_STATUSES = new Set([
  "queued",
  "running",
  "waiting_user",
  "recovering",
  "verifying",
  "cancel_requested",
  "paused",
]);

interface AgentChatProps {
  currentSessionId: number | null;
  conversationReady?: boolean;
  /** mergeServerTranscript 合并层输出的对话投影(worker 为唯一写者)。 */
  messages: AgentMessage[];
  streaming: boolean;
  phase: AgentPhase;
  thinkingContent?: string;
  /** Timestamp when current agent run started (for elapsed timer) */
  startTime?: number;
  /** Per-block evaluation progress (from stream events) */
  evalProgress?: EvalBlockProgress[];
  /** Evaluation completion info (after persist) */
  completionInfo?: CompletionInfo | null;
  /** Tool result quality (good/empty/irrelevant/garbled) — drives verification indicator */
  resultQuality?: string | null;
  /** Durable Run state used by the activity track. */
  runStatus?: string;
  runSwitchConfirmation?: { message: string; content: string } | null;
  onConfirmRunSwitch?: () => Promise<void>;
  onCancelRunSwitch?: () => void;
  /** Safe versioned materials bound to the current Run. */
  contextArtifacts?: AgentArtifactRef[];
  /** Active mock interview binding from the persisted chat session. */
  interviewState?: InterviewSessionState;

  suggestions?: SuggestionChip[];
  onSend: (content: string, images?: string[]) => Promise<void>;
  onGateDecision?: (gateId: string, decision: "approved" | "denied") => Promise<void>;
  onStop?: () => void;
  emptyState: React.ReactNode;
}

type PendingImage = ComposerAttachment;

export default function AgentChat(props: AgentChatProps) {
  const owner = requireBrowserOwner();
  return <AgentChatSession key={`${owner.ownerId}:${owner.generation}:${props.currentSessionId ?? "new"}`} {...props} />;
}

function AgentChatSession({
  currentSessionId,
  conversationReady = true,
  messages,
  streaming,
  phase,
  thinkingContent,
  startTime,
  evalProgress,
  completionInfo,
  resultQuality,
  runStatus,
  runSwitchConfirmation,
  onConfirmRunSwitch,
  onCancelRunSwitch,
  contextArtifacts,
  interviewState,
  suggestions,
  onSend,
  onGateDecision,
  onStop,
  emptyState,
}: AgentChatProps) {
  const isRunning = isRunActive(streaming, phase);
  const draftKey = currentSessionId === null ? "new" : String(currentSessionId);
  const [owner] = useState(requireBrowserOwner);
  const [draft, setDraft] = useState<ChatDraft>(EMPTY_CHAT_DRAFT);
  const draftRef = useRef(draft);
  const activeRef = useRef(true);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [draftError, setDraftError] = useState("");
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({});
  const [fileFeedback, setFileFeedback] = useState<string[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const fileQueue = useRef(Promise.resolve());
  const sending = useRef(false);
  const [sendPending, setSendPending] = useState(false);
  const hasRealChat = messages.some((m) => m.role === "user");
  // 语音教练(spec 39)在所有 agent 会话出现(2026-10-06 用户决策:对话无处不在);
  // 最新教练消息 useMemo 免每渲染全量倒扫
  const lastAssistantText = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === "assistant" && typeof message.content === "string") return message.content;
    }
    return "";
  }, [messages]);
  // 票37 F10：失败审批卡「重试」原样重提最近一条用户输入。
  const lastUserMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === "user" && typeof message.content === "string" && message.content.trim()) return message.content;
    }
    return "";
  }, [messages]);

  const updateDraft = useCallback((_key: string, update: (current: ChatDraft) => ChatDraft) => {
    if (!activeRef.current) return;
    try { assertBrowserOwner(owner); } catch { return; }
    const next = update(draftRef.current);
    draftRef.current = next;
    if (activeRef.current) setDraft(next);
    void saveSessionDraft(draftKey, owner, next).catch(() => {
      if (activeRef.current) setDraftError("草稿未能保存到此浏览器，请保留输入内容后重试。");
    });
  }, [draftKey, owner]);

  /* ── 附件 ── */
  const addFiles = useCallback((files: File[]) => {
    fileQueue.current = fileQueue.current.then(async () => {
      if (!activeRef.current || isRunning || sending.current) return;
      try { assertBrowserOwner(owner); } catch { return; }
      setFilesLoading(true);
      const feedback: string[] = [];
      for (const file of files) {
        if (!activeRef.current) return;
        try { assertBrowserOwner(owner); } catch { return; }
        if (!VALID_FILE_TYPES.includes(file.type)) { feedback.push(file.name + "：不支持此格式，请选择 PNG、JPEG、WebP 或 PDF。"); continue; }
        if (file.size > 5 * 1024 * 1024) { feedback.push(file.name + "：超过 5 MB，未添加。"); continue; }
        if (file.size === 0) { feedback.push(file.name + "：文件为空，未添加。"); continue; }
        if (draftRef.current.images.length >= MAX_IMAGES) { feedback.push(file.name + "：最多添加 5 个文件，未添加。"); continue; }
        try {
          const base64 = await toBase64(file);
          if (!activeRef.current) return;
          assertBrowserOwner(owner);
          const item: PendingImage = { id: crypto.randomUUID(), base64, previewUrl: file.type === "application/pdf" ? "" : base64, name: file.name, size: file.size, type: file.type };
          updateDraft(draftKey, (current) => ({ ...current, images: [...current.images, item] }));
          feedback.push(file.name + "：已添加。");
        } catch {
          if (!activeRef.current) return;
          try { assertBrowserOwner(owner); } catch { return; }
          feedback.push(file.name + "：读取失败，未添加，请重试。");
        }
      }
      setFileFeedback(feedback);
    }).finally(() => {
      if (activeRef.current) setFilesLoading(false);
    });
    return fileQueue.current;
  }, [draftKey, updateDraft, owner, isRunning]);

  // Ctrl+V 粘贴截图(与旧壳一致:body 或输入框为落点)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const handler = (e: ClipboardEvent) => {
      if (e.target !== document.body && e.target !== textareaRef.current) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const file = items[i].getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) void addFiles(files);
    };
    document.addEventListener("paste", handler);
    return () => document.removeEventListener("paste", handler);
  }, [addFiles]);

  /* ── Runtime 接线(任务 2.2/2.3) ── */
  const threadMessages = useMemo(
    () => convertTranscript(messages, { isRunning, idPrefix: `s${currentSessionId ?? "new"}` }),
    [messages, isRunning, currentSessionId],
  );
  const runtime = useExternalStoreRuntime({
    // isRunning = streaming && phase 活跃(任务 2.2;phase==="done" 或等待用户时不运行)
    isRunning,
    messages: threadMessages,
    convertMessage: (message) => message,
    onNew: async (message: AppendMessage) => {
      const { content, images } = appendMessageToSubmission(message);
      await submitMessage(content, images);
    },
    onCancel: async () => {
      onStop?.();
    },
  });

  async function submitMessage(content: string, images: string[] = []): Promise<void> {
      if (sending.current || filesLoading || isRunning || !conversationReady || !draftLoaded) return;
      assertBrowserOwner(owner);
      // adapter 经 useExternalStoreRuntime 的 setAdapter effect 与最新渲染保持同步,
      // 闭包读到的 draft 即当次提交可见的附件。
      const attachments = draftRef.current.images;
      if (!content.trim() && images.length === 0 && attachments.length === 0) return;
      sending.current = true;
      setSendPending(true);
      const outgoingImages = [...images, ...attachments.map((item) => item.base64)];
      const outgoingInput = content;
      const outgoingEvalPlaceholder = draft.evalPlaceholder;
      updateDraft(draftKey, () => EMPTY_CHAT_DRAFT);
      runtime.thread.composer.setText("");
      setSendErrors((current) => ({ ...current, [draftKey]: "" }));
      try {
        await onSend(content, outgoingImages.length > 0 ? outgoingImages : undefined);
      } catch (error) {
        if (!activeRef.current) return;
        try { assertBrowserOwner(owner); } catch { return; }
        // 发送失败:文本/附件回填,与旧壳一致
        updateDraft(draftKey, (current) => ({
          ...current,
          input: current.input || outgoingInput,
          images: [...attachments, ...current.images].slice(0, MAX_IMAGES),
          evalPlaceholder: outgoingEvalPlaceholder || current.evalPlaceholder,
        }));
        if (activeRef.current) {
          runtime.thread.composer.setText(draftRef.current.input);
          const safeMessage = error instanceof DurableRunRequestError && error.status === 409 ? error.safeMessage : undefined;
          setSendErrors((current) => ({
            ...current,
            [draftKey]: safeMessage
              ? `${safeMessage}（可先点上方「取消」结束当前任务，再重试本条消息。）`
              : "消息发送失败，内容已保留，请重试。",
          }));
        }
      } finally {
        sending.current = false;
        if (activeRef.current) setSendPending(false);
      }
  }

  useEffect(() => {
    activeRef.current = true;
    let cancelled = false;
    const unsubscribe = runtime.thread.composer.subscribe(() => {
      if (cancelled) return;
      const input = runtime.thread.composer.getState().text;
      if (input !== draftRef.current.input) updateDraft(draftKey, (current) => ({ ...current, input }));
    });
    void loadSessionDraft(draftKey, owner).then((saved) => {
      if (cancelled) return;
      draftRef.current = saved;
      setDraft(saved);
      runtime.thread.composer.setText(saved.input);
      setDraftLoaded(true);
    }).catch(() => { if (!cancelled) setDraftError("无法读取此会话草稿，请刷新重试。"); });
    return () => { cancelled = true; activeRef.current = false; unsubscribe(); };
  }, [draftKey, owner, runtime, updateDraft]);

  // 票23 (a)：父层（会话层）一次拉取提案最新状态表，按 proposalId 下发，供历史卡回填禁用。
  // 在会话切换与运行结束后刷新；每张卡只读 map、不再各自请求。
  const [proposalStatuses, setProposalStatuses] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/cv/edit-proposals?status=all&limit=100", { cache: "no-store" });
        const json = await res.json().catch(() => ({}));
        const rows = Array.isArray(json?.data) ? json.data as Array<{ id?: unknown; status?: unknown }> : [];
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const row of rows) {
          const id = typeof row.id === "string" ? row.id : typeof row.id === "number" ? String(row.id) : "";
          if (id && typeof row.status === "string") map[id] = row.status;
        }
        setProposalStatuses(map);
      } catch {
        if (!cancelled) setProposalStatuses({});
      }
    })();
    return () => { cancelled = true; };
  }, [currentSessionId, streaming]);

  const actions = useMemo(
    () => ({ currentSessionId, onSend, onGateDecision, proposalStatuses, lastUserMessage }),
    [currentSessionId, onSend, onGateDecision, proposalStatuses, lastUserMessage],
  );

  const handleChipSelect = (prompt: string, label: string) => {
    updateDraft(draftKey, (current) => ({ ...current, input: prompt, evalPlaceholder: label === "评估JD" }));
    // 输入文本由 composer runtime 持有;chip 直接写入,旧壳语义为「选中即填入输入框」。
    runtime.thread.composer.setText(prompt);
  };

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <AgentShellActionsContext.Provider value={actions}>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <InterviewBindingBar state={interviewState} />

          {/* Messages(滚动与粘底由 Viewport 承担) */}
          <AgentThreadMessages />

          {/* 运行轨道/完成提示/空态:随消息流滚动,与旧壳位置一致 */}
          <div className="px-0">
            {!streaming && <InterviewRecapSummaryCard state={interviewState} />}
            {(streaming || (runStatus && ACTIVITY_RUN_STATUSES.has(runStatus))) && (
              <div className="pb-2">
                <AgentActivityTrack
                  streaming={streaming}
                  status={runStatus}
                  phase={phase}
                  thinkingContent={thinkingContent}
                  startTime={startTime}
                  artifacts={contextArtifacts}
                  evalProgress={evalProgress}
                  resultQuality={resultQuality}
                />
              </div>
            )}
            {!streaming && completionInfo && (
              <div className="pb-2">
                <EvalCompletionNotice info={completionInfo} />
              </div>
            )}
            {!hasRealChat && !streaming && emptyState}
          </div>

          {/* Input area */}
          <div className="mt-auto shrink-0">
            {runSwitchConfirmation && (
              <div role="alert" className="mx-4 mb-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                <p className="font-medium">当前任务正在等你回答，要暂停并开始新任务吗？</p>
                <p className="mt-1 text-xs text-amber-800">{runSwitchConfirmation.message}</p>
                <p className="mt-2 line-clamp-2 rounded-lg bg-white/70 p-2 text-xs text-amber-950">{runSwitchConfirmation.content}</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className="rounded-lg bg-amber-700 px-3 py-2 text-white disabled:opacity-50" disabled={sendPending}
                    onClick={() => { void onConfirmRunSwitch?.(); }}>暂停并切换</button>
                  <button type="button" className="rounded-lg border border-amber-300 px-3 py-2 text-amber-900"
                    onClick={() => { runtime.thread.composer.setText(runSwitchConfirmation.content); onCancelRunSwitch?.(); }}>继续当前任务</button>
                </div>
              </div>
            )}
            {conversationReady && draftLoaded && <VoiceCoachBar
              key={draftKey}
              streaming={streaming}
              lastAssistantText={lastAssistantText}
              onSendTranscript={(text) => { void onSend(text); }}
            />}
            {suggestions && !hasRealChat && !streaming && (
              <div className="mb-3">
                <SuggestionChips
                  suggestions={suggestions}
                  disabled={streaming || !conversationReady || !draftLoaded}
                  onSelect={(prompt, label) => handleChipSelect(prompt, label)}
                />
              </div>
            )}
            <AgentComposer
              attachments={draft.images}
              onAddFiles={(files) => void addFiles(files)}
              onRemoveAttachment={(id) =>
                updateDraft(draftKey, (current) => ({ ...current, images: current.images.filter((item) => item.id !== id) }))
              }
              streaming={streaming}
              disabled={!conversationReady || !draftLoaded || filesLoading || sendPending}
              onSendAttachments={() => { void submitMessage(runtime.thread.composer.getState().text); }}
              onStop={onStop}
              maxAttachments={MAX_IMAGES}
              evalPlaceholder={draft.evalPlaceholder}
              textareaRef={textareaRef}
            />
            {fileFeedback.length > 0 && <div role="status" aria-label="附件添加结果" className="max-h-24 overflow-y-auto break-words px-4 text-xs text-[var(--color-muted)]">{fileFeedback.map((message, index) => <p key={index}>{message}</p>)}</div>}
            {sendErrors[draftKey] && <p role="alert" className="mt-1 text-xs text-red-600">{sendErrors[draftKey]}</p>}
            {draftError && <p role="alert" className="mt-1 text-xs text-red-600">{draftError}</p>}
          </div>

        </div>
      </AgentShellActionsContext.Provider>
    </AssistantRuntimeProvider>
  );
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
