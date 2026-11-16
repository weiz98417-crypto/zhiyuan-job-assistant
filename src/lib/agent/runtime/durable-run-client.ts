import type {
  AgentRunEvent,
  AgentRunGate,
  AgentRunInputRecord,
  AgentRunSnapshot,
  DurableRunInput,
} from "@/lib/agent/runtime/durable-agent-run";
import type { ConversationItem } from "@/lib/agent/item-projection";
import type { AgentRuntimeAssignment } from "@/lib/agent/runtime/runtime-mode";

export interface DurableRunCreateCommand {
  requestId: string;
  conversationId: number | null;
  input: DurableRunInput;
  entryHints?: {
    agentId?: string;
    source?: string;
    /** M1 gap closure: image intake routing hint for server-side admission. */
    imageDocumentType?: "jd" | "offer" | "resume";
    /** M1 gap closure: journey artifact refs from the current conversation. */
    journeyArtifacts?: Array<{
      artifactId: string;
      kind: string;
      version: string;
      hash: string;
      stale?: boolean;
    }>;
  };
  taskType?: string;
  agentId?: string;
  contract?: unknown;
  parentRunId?: string | null;
}

export interface DurableRunCreateResponse {
  run: AgentRunSnapshot | null;
  replayed: boolean;
  assignment: AgentRuntimeAssignment;
  admission?: {
    kind: string;
    safeMessage?: string;
  };
}

export interface DurableRunEventBatch {
  events: AgentRunEvent[];
  cursor: number;
}

export interface DurableRunItemBatch {
  items: ConversationItem[];
  cursor: number;
  source?: string;
  schemaVersion?: number;
}

export class DurableRunOwnershipUnknownError extends Error {
  readonly requestId: string;

  constructor(requestId: string) {
    super("任务提交状态暂时无法确认，系统不会重复启动同一任务；请稍后在当前对话重试。");
    this.name = "DurableRunOwnershipUnknownError";
    this.requestId = requestId;
  }
}

export interface DurableRunInputSubmissionResponse {
  run: AgentRunSnapshot;
  input?: Pick<AgentRunInputRecord, "id" | "runId" | "requestId" | "status" | "createdAt" | "consumedAt">;
  replayed: boolean;
}

export class DurableRunRequestError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly retryable: boolean;
  readonly safeMessage?: string;

  constructor(message: string, options: { status?: number; code?: string; retryable?: boolean; safeMessage?: string } = {}) {
    super(message);
    this.name = "DurableRunRequestError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.safeMessage = options.safeMessage;
  }
}

export type DurableRunChannelHealth = "ok" | "reconnecting" | "stalled";

export interface DurableRunObserverOptions {
  afterCursor?: number;
  pollIntervalMs?: number;
  initialStatus?: string | null;
  onEvents(events: AgentRunEvent[], cursor: number): void;
  onError?(error: unknown): void;
  onHealth?(health: DurableRunChannelHealth): void;
}

const RUN_EVENT_TYPES = [
  "message",
  "run.created",
  "run.claimed",
  "run.status_changed",
  "run.ui_event",
  "run.input_accepted",
  "run.cancel_requested",
  "run.gate_opened",
  "run.gate_resolved",
  "run.paused",
  "run.resumed",
  "run.response_failed",
];
const TERMINAL_RUN_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
const IDLE_WAIT_RUN_STATUSES = new Set(["waiting_user", "paused"]);
const SSE_RECONNECT_BACKOFF_MS = [1_000, 2_000, 4_000];
const SSE_PROBE_INTERVAL_MS = 30_000;
const CHANNEL_SILENCE_LIMIT_MS = 45_000;
const CHANNEL_WATCHDOG_INTERVAL_MS = 5_000;
const RUN_CREATE_REQUEST_TIMEOUT_MS = 15_000;
const RUN_INPUT_REQUEST_TIMEOUT_MS = 15_000;
const RUN_LOOKUP_REQUEST_TIMEOUT_MS = 5_000;
const RUN_EVENT_POLL_TIMEOUT_MS = 10_000;
const RUN_REQUEST_DEFAULT_TIMEOUT_MS = 15_000;

interface JsonEnvelope<T> {
  success: boolean;
  enabled?: boolean;
  data?: T;
  error?: string;
}

export async function createDurableAgentRunClient(
  command: DurableRunCreateCommand,
): Promise<DurableRunCreateResponse | null> {
  const request = {
    requestId: command.requestId,
    conversationId: command.conversationId,
    input: command.input,
    ...(command.entryHints ? { entryHints: command.entryHints } : {}),
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await requestJson<DurableRunCreateResponse>("/api/agent/runs", {
        method: "POST",
        body: JSON.stringify(request),
        headers: { "X-Agent-Request-Id": command.requestId },
      }, RUN_CREATE_REQUEST_TIMEOUT_MS);
      if (result?.data) return result.data;
    } catch (error) {
      if (error instanceof DurableRunRequestError && !error.retryable) throw error;
    }

    const recovered = await findDurableAgentRunByRequestIdClient(command.conversationId, command.requestId).catch(() => null);
    if (recovered) {
      return {
        run: recovered,
        replayed: true,
        assignment: { mode: recovered.runtimeMode as AgentRuntimeAssignment["mode"], owner: "worker", shadow: false, cohortBucket: 0 },
      };
    }
  }
  throw new DurableRunOwnershipUnknownError(command.requestId);
}

export async function findDurableAgentRunByRequestIdClient(
  conversationId: number | null,
  requestId: string,
): Promise<AgentRunSnapshot | null> {
  const params = new URLSearchParams({ activeOnly: "false", requestId });
  if (conversationId !== null && conversationId !== undefined) params.set("conversationId", String(conversationId));
  const result = await requestJson<AgentRunSnapshot[]>(`/api/agent/runs?${params.toString()}`, undefined, RUN_LOOKUP_REQUEST_TIMEOUT_MS);
  return Array.isArray(result?.data)
    ? result.data[0] || null
    : null;
}

export async function submitDurableAgentRunInputClient(
  runId: string,
  command: { requestId: string; input: DurableRunInput },
): Promise<DurableRunInputSubmissionResponse> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await requestJson<DurableRunInputSubmissionResponse>(
        `/api/agent/runs/${encodeURIComponent(runId)}/inputs`,
        { method: "POST", body: JSON.stringify(command), headers: { "X-Agent-Request-Id": command.requestId } },
        RUN_INPUT_REQUEST_TIMEOUT_MS,
      );
      if (result?.data) return result.data;
    } catch (error) {
      // A definitive admission rejection carries a user-safe reason ("当前任务尚未结束…").
      // Retrying or replacing it with an ownership error would hide the actionable message.
      if (error instanceof DurableRunRequestError && error.status === 409 && error.safeMessage) throw error;
      if (error instanceof DurableRunRequestError && !error.retryable && error.status !== 409) throw error;
    }

    const recovered = await findDurableAgentRunByRequestIdClient(null, command.requestId).catch(() => null);
    if (recovered) {
      if (recovered.id !== runId) {
        throw new DurableRunRequestError("requestId belongs to another Run", { status: 409 });
      }
      return { run: recovered, replayed: true };
    }
  }
  throw new DurableRunOwnershipUnknownError(command.requestId);
}

export async function requestDurableAgentRunCancelClient(
  runId: string,
  requestId: string,
): Promise<AgentRunSnapshot | null> {
  const result = await requestJson<{ run: AgentRunSnapshot }>(
    `/api/agent/runs/${encodeURIComponent(runId)}/cancel`,
    { method: "POST", body: JSON.stringify({ requestId }) },
  );
  return result?.data?.run || null;
}

export async function requestDurableAgentRunPauseClient(
  runId: string,
  requestId: string,
): Promise<AgentRunSnapshot | null> {
  const result = await requestJson<{ run: AgentRunSnapshot }>(
    `/api/agent/runs/${encodeURIComponent(runId)}/pause`,
    { method: "POST", body: JSON.stringify({ requestId }) },
  );
  return result?.data?.run || null;
}

export async function requestDurableAgentRunResumeClient(
  runId: string,
  requestId: string,
): Promise<AgentRunSnapshot | null> {
  const result = await requestJson<{ run: AgentRunSnapshot }>(
    `/api/agent/runs/${encodeURIComponent(runId)}/resume`,
    { method: "POST", body: JSON.stringify({ requestId }) },
  );
  return result?.data?.run || null;
}

export async function respondDurableAgentRunGateClient(
  gateId: string,
  decision: "approved" | "denied",
  requestId: string,
): Promise<AgentRunGate | null> {
  const result = await requestJson<{ gate: AgentRunGate }>(
    `/api/agent/run-gates/${encodeURIComponent(gateId)}/response`,
    { method: "POST", body: JSON.stringify({ requestId, decision }) },
  );
  return result?.data?.gate || null;
}

export async function listActiveDurableAgentRunsClient(
  conversationId?: number | null,
): Promise<AgentRunSnapshot[]> {
  const query = conversationId === null || conversationId === undefined
    ? "?activeOnly=true"
    : `?conversationId=${encodeURIComponent(String(conversationId))}&activeOnly=true`;
  const result = await requestJson<AgentRunSnapshot[]>(`/api/agent/runs${query}`);
  return Array.isArray(result?.data) ? result.data : [];
}

export async function listRecentDurableAgentRunsClient(
  conversationId: number,
): Promise<AgentRunSnapshot[]> {
  const result = await requestJson<AgentRunSnapshot[]>(
    `/api/agent/runs?conversationId=${encodeURIComponent(String(conversationId))}&activeOnly=false`,
  );
  return Array.isArray(result?.data) ? result.data : [];
}

export async function getDurableAgentRunClient(
  runId: string,
): Promise<AgentRunSnapshot | null> {
  const result = await requestJson<{ run: AgentRunSnapshot }>(
    `/api/agent/runs/${encodeURIComponent(runId)}`,
  );
  return result?.data?.run || null;
}

export async function pollDurableAgentRunEventsClient(
  runId: string,
  afterCursor: number,
): Promise<DurableRunEventBatch | null> {
  const result = await requestJson<DurableRunEventBatch>(
    `/api/agent/runs/${encodeURIComponent(runId)}/events?after=${Math.max(0, Math.floor(afterCursor))}`,
    undefined,
    RUN_EVENT_POLL_TIMEOUT_MS,
  );
  return result?.data || null;
}

export async function getDurableAgentRunItemsClient(
  runId: string,
  afterCursor = 0,
): Promise<DurableRunItemBatch | null> {
  const result = await requestJson<DurableRunItemBatch>(
    `/api/agent/runs/${encodeURIComponent(runId)}/items?after=${Math.max(0, Math.floor(afterCursor))}`,
  );
  return result?.data || null;
}

export function observeDurableAgentRun(
  runId: string,
  options: DurableRunObserverOptions,
): () => void {
  let cursor = Math.max(0, Math.floor(options.afterCursor || 0));
  let stopped = false;
  let polling = false;
  let mode: "sse" | "poll" | "idle" = "sse";
  let lastStatus = options.initialStatus || null;
  let lastFrameAt = Date.now();
  let reconnectAttempts = 0;
  let reportedHealth: DurableRunChannelHealth = "ok";
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let probeTimer: ReturnType<typeof setInterval> | null = null;
  let source: EventSource | null = null;
  const pollIntervalMs = Math.max(1, options.pollIntervalMs || 1_500);

  const reportHealth = (health: DurableRunChannelHealth) => {
    if (stopped || reportedHealth === health) return;
    reportedHealth = health;
    options.onHealth?.(health);
  };

  const closeSource = () => {
    source?.close();
    source = null;
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    closeSource();
    if (pollTimer) clearTimeout(pollTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (probeTimer) clearInterval(probeTimer);
    clearInterval(watchdogTimer);
    pollTimer = reconnectTimer = null;
    probeTimer = null;
  };

  const trackStatus = (event: AgentRunEvent) => {
    if (event.type === "run.status_changed") {
      const status = String(event.payload.status || "");
      if (status) lastStatus = status;
    } else if (event.type === "run.paused") {
      lastStatus = "paused";
    } else if (event.type === "run.resumed" || event.type === "run.input_accepted") {
      lastStatus = "queued";
    }
  };

  const deliver = (events: AgentRunEvent[]) => {
    if (stopped) return;
    const next = events
      .filter((event) => event.sequence > cursor)
      .sort((left, right) => left.sequence - right.sequence);
    if (next.length === 0) return;
    cursor = next.at(-1)!.sequence;
    for (const event of next) trackStatus(event);
    options.onEvents(next, cursor);
    if (lastStatus && TERMINAL_RUN_STATUSES.has(lastStatus)) stop();
  };

  const poll = async () => {
    if (stopped || mode !== "poll") return;
    polling = true;
    try {
      const batch = await pollDurableAgentRunEventsClient(runId, cursor);
      if (!batch) throw new Error("Durable Agent Run event polling failed");
      lastFrameAt = Date.now();
      deliver(batch.events);
      cursor = Math.max(cursor, batch.cursor);
      reportHealth("ok");
    } catch (error) {
      if (!stopped) options.onError?.(error);
    } finally {
      polling = false;
      if (!stopped && mode === "poll") pollTimer = setTimeout(() => void poll(), pollIntervalMs);
    }
  };

  const startPolling = () => {
    if (stopped) return;
    closeSource();
    mode = "poll";
    if (!polling) void poll();
    // Probe SSE periodically so a recovered network returns to streaming instead
    // of staying on polling forever (ticket 10 Q3).
    if (!probeTimer && typeof EventSource !== "undefined") {
      probeTimer = setInterval(() => {
        if (!stopped && mode === "poll") openSse();
      }, SSE_PROBE_INTERVAL_MS);
    }
  };

  const openSse = () => {
    if (stopped) return;
    if (typeof EventSource === "undefined") {
      startPolling();
      return;
    }
    closeSource();
    mode = "sse";
    source = new EventSource(
      `/api/agent/runs/${encodeURIComponent(runId)}/events?after=${cursor}`,
    );
    source.onopen = () => {
      reconnectAttempts = 0;
      lastFrameAt = Date.now();
      if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
    };
    const receive = (message: MessageEvent<string>) => {
      lastFrameAt = Date.now();
      reportHealth("ok");
      try {
        deliver([JSON.parse(message.data) as AgentRunEvent]);
      } catch (error) {
        if (!stopped) options.onError?.(error);
      }
    };
    for (const type of RUN_EVENT_TYPES) {
      source.addEventListener(type, receive as EventListener);
    }
    source.addEventListener("ping", () => {
      lastFrameAt = Date.now();
      reportHealth("ok");
    });
    source.onerror = () => {
      closeSource();
      if (stopped) return;
      if (lastStatus && TERMINAL_RUN_STATUSES.has(lastStatus)) { stop(); return; }
      // The server closes idle-waiting streams on purpose; the hook rebuilds the
      // observer with a saved cursor when the user resumes (ticket 10 Q2).
      if (lastStatus && IDLE_WAIT_RUN_STATUSES.has(lastStatus)) { mode = "idle"; return; }
      options.onError?.(new Error("Agent Run event stream disconnected"));
      if (reconnectAttempts < SSE_RECONNECT_BACKOFF_MS.length) {
        const backoffMs = SSE_RECONNECT_BACKOFF_MS[reconnectAttempts];
        reconnectAttempts += 1;
        reconnectTimer = setTimeout(openSse, backoffMs);
      } else {
        startPolling();
      }
    };
  };

  const watchdogTimer = setInterval(() => {
    if (stopped || mode === "idle") return;
    const silenceMs = Date.now() - lastFrameAt;
    if (silenceMs < CHANNEL_SILENCE_LIMIT_MS) return;
    if (reportedHealth === "ok") {
      reportHealth("reconnecting");
      reconnectAttempts = 0;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (mode === "sse") openSse();
      else startPolling();
    } else if (reportedHealth === "reconnecting" && silenceMs >= CHANNEL_SILENCE_LIMIT_MS * 2) {
      reportHealth("stalled");
    }
  }, CHANNEL_WATCHDOG_INTERVAL_MS);

  if (lastStatus && IDLE_WAIT_RUN_STATUSES.has(lastStatus)) {
    mode = "idle";
  } else if (lastStatus && TERMINAL_RUN_STATUSES.has(lastStatus)) {
    stop();
  } else {
    openSse();
  }

  return stop;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs: number = RUN_REQUEST_DEFAULT_TIMEOUT_MS,
): Promise<JsonEnvelope<T> | null> {
  const timeoutController = timeoutMs > 0 ? new AbortController() : null;
  const timeout = timeoutController
    ? setTimeout(() => timeoutController.abort(), timeoutMs)
    : null;
  try {
    const response = await fetch(url, {
      cache: "no-store",
      ...init,
      signal: timeoutController?.signal || init?.signal,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
    });
    const payload = await response.json().catch(() => ({})) as JsonEnvelope<T>;
    if (response.ok && payload.success) return payload;
    const code = typeof payload.error === "string" ? payload.error : `HTTP_${response.status}`;
    const admission = (payload as { data?: { admission?: { safeMessage?: unknown } } }).data?.admission;
    const safeMessage = typeof admission?.safeMessage === "string" ? admission.safeMessage.trim() : undefined;
    throw new DurableRunRequestError(
      payload.error || `Agent Run request failed (${response.status})`,
      { status: response.status, code, retryable: response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500, safeMessage },
    );
  } catch (error) {
    if (error instanceof DurableRunRequestError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DurableRunRequestError("Agent Run request timed out", { code: "REQUEST_TIMEOUT", retryable: true });
    }
    throw new DurableRunRequestError(
      error instanceof Error ? error.message : "Agent Run request failed",
      { code: "NETWORK_ERROR", retryable: true },
    );
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
