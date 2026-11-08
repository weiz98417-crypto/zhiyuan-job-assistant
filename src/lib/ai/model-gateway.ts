/**
 * ModelGateway — 全应用唯一的 LLM 调用模块
 *
 * 收编原先三份重复的 MODEL_CHAIN / SSE 解析 / tool_call 分片重组：
 * - loop/server-runner.ts 的 callLLM（流式 + 工具调用）
 * - /api/agent/think 的模型请求（流式转发给浏览器）
 * - classify-intent-llm.ts 的 callClassifier（非流式小请求）
 *
 * 统一语义：使用 deepseek-flash → 429/500/503/网络错误最多重试 2 次 →
 * 失败抛 ModelGatewayError。流式读取用分层可重置超时（首语义 delta /
 * 语义 idle / backstop），保留部分回答，绝不执行半截工具调用。
 */
import { DEEPSEEK_API_URL, DEEPSEEK_VISION_MODEL } from "@/lib/deepseek-provider";

export interface ModelChainEntry {
  provider: string;
  model: string;
  url: string;
  keyEnv: string;
}

export function getDefaultModelChain(): ModelChainEntry[] {
  return [
    { provider: "deepseek", model: DEEPSEEK_VISION_MODEL, url: DEEPSEEK_API_URL, keyEnv: "DEEPSEEK_API_KEY" },
  ];
}

export function getThinkModelChain(): ModelChainEntry[] {
  return getDefaultModelChain();
}

export class ModelGatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelGatewayError";
  }
}

export interface GatewayMessage {
  role: string;
  content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
  /** Browser-loop artifact, stripped before the provider request. */
  images?: string[];
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
}

export interface ChatCompletionRequest {
  messages: GatewayMessage[];
  systemPrompt?: string;
  tools?: Array<{ type: string; function: object }>;
  temperature?: number;
  maxTokens?: number;
  thinking?: { type: "enabled" | "disabled" };
  /** Non-streaming: returns full text (classifier-style). */
  stream: false;
  signal?: AbortSignal;
  /** Kept for existing callers; the gateway only uses deepseek-flash. */
  chain?: ModelChainEntry[];
  /** Preferred model within the chain (ordered first); the gateway only uses deepseek-flash today. */
  preferredModel?: string;
  /** Per-attempt response-header timeout. Classifier-style callers should keep this small. */
  timeoutMs?: number;
}

export interface StreamingChatRequest {
  messages: GatewayMessage[];
  systemPrompt?: string;
  tools?: Array<{ type: string; function: object }>;
  temperature?: number;
  maxTokens?: number;
  /** Defaults to disabled on the stream path (latency/cost-first); thinking shares the max_tokens budget. */
  thinking?: { type: "enabled" | "disabled" };
  stream: true;
  /** Abort signal from the caller (request signal / loop signal). */
  signal?: AbortSignal;
  /** Per-attempt response-header timeout. Default 30s. Body idle is governed by parseToolCallStream. */
  timeoutMs?: number;
  /** Kept for existing callers; the gateway only uses deepseek-flash. */
  chain?: ModelChainEntry[];
  /** Kept for existing callers; the gateway only uses deepseek-flash. */
  preferredModel?: string;
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens?: number;
  /** Subset of completionTokens spent on reasoning (thinking mode); absent when thinking is disabled. */
  reasoningTokens?: number;
}

export interface ChatResult {
  text: string;
  toolCalls: NativeToolCall[];
  modelUsed: string;
  finishReason: string;
  usage?: ChatUsage;
}

export interface StreamingChatResult extends ChatResult {
  response: Response;
}

export type TimeoutPhase = "connect" | "header" | "first-delta" | "idle" | "backstop" | "";

const RETRYABLE_STATUS = new Set([429, 500, 503]);
const NON_RETRYABLE_STATUS = new Set([400, 401, 402, 422]);
const MAX_ATTEMPTS = 3;

function retryDelayMs(attempt: number, retryAfter: string | null): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 30_000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), 30_000);
  }
  return Math.min(1000 * 2 ** attempt, 30_000) + Math.floor(Math.random() * 250);
}

export interface AttemptOutcome {
  response: Response | null;
  lastError: string;
}

export async function attemptModel(
  entry: ModelChainEntry,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  timeoutMs = 30_000,
): Promise<AttemptOutcome> {
  const apiKey = (process.env[entry.keyEnv] ?? "").trim();
  if (!apiKey) return { response: null, lastError: `${entry.model}: no key (${entry.keyEnv})` };

  let lastError = "";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) return { response: null, lastError: `${entry.model}: aborted` };
    // Cleared once headers arrive so this timer never errors the SSE body.
    // TCP connect is bounded by undici's default connectTimeout (10s).
    const controller = new AbortController();
    let headerTimedOut = false;
    const headerTimer = setTimeout(() => { headerTimedOut = true; controller.abort(); }, timeoutMs);
    let response: Response;
    try {
      response = await fetch(entry.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]),
      });
    } catch (err) {
      clearTimeout(headerTimer);
      if (signal?.aborted) return { response: null, lastError: `${entry.model}: aborted` };
      lastError = headerTimedOut
        ? `${entry.model} header timeout`
        : `${entry.model} network: ${err instanceof Error ? err.message : String(err)}`;
      if (attempt < MAX_ATTEMPTS - 1) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt, null)));
        continue;
      }
      break;
    }
    clearTimeout(headerTimer);
    if (response.ok) return { response, lastError: "" };
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    lastError = `${entry.model} ${response.status}${detail ? ` ${detail}` : ""}`;
    if (NON_RETRYABLE_STATUS.has(response.status) || !RETRYABLE_STATUS.has(response.status)) break;
    if (attempt < MAX_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt, response.headers.get("retry-after"))));
    }
  }
  return { response: null, lastError };
}

function resolveChain(request: StreamingChatRequest | ChatCompletionRequest): ModelChainEntry[] {
  const chain = request.chain ?? getDefaultModelChain();
  if (chain.length === 0) throw new ModelGatewayError("模型链为空，没有可用的 provider");
  if (!request.preferredModel) return chain;
  const preferred = chain.filter((entry) => entry.model === request.preferredModel);
  const rest = chain.filter((entry) => entry.model !== request.preferredModel);
  return [...preferred, ...rest];
}

function buildBody(request: StreamingChatRequest | ChatCompletionRequest, model: string): Record<string, unknown> {
  // Strip caller-side `images` (browser-loop artifact); providers reject unknown per-message fields.
  const messages = request.messages.map(({ images: _images, ...message }) => message);
  const thinking = request.thinking ?? (request.stream ? { type: "disabled" as const } : undefined);
  return {
    model,
    messages: [
      ...(request.systemPrompt ? [{ role: "system", content: request.systemPrompt }] : []),
      ...messages,
    ],
    temperature: request.temperature ?? 0.7,
    max_tokens: request.maxTokens ?? 16384,
    stream: request.stream,
    ...(thinking ? { thinking } : {}),
    // Spec 18: ask the provider for a usage frame on the stream path so token cost is observable.
    ...(request.stream ? { stream_options: { include_usage: true } } : {}),
    ...(request.tools?.length ? { tools: request.tools } : {}),
  };
}

export interface StreamParseOptions {
  /** Max wait for the first semantic delta (content/reasoning/tool_calls); keep-alive and empty frames do not count. */
  firstDeltaMs?: number;
  /** Max gap between semantic deltas once output has started. */
  idleMs?: number;
  /** Absolute per-attempt backstop against a permanently hung stream. */
  backstopMs?: number;
}

export interface StreamParseResult {
  text: string;
  toolCalls: NativeToolCall[];
  finishReason: string;
  usage?: ChatUsage;
  /** finish_reason === "length": partial content retained, not an error. */
  truncated: boolean;
  /** EOF without [DONE]/finish_reason, timeout, aborted, or unusable tool fragments. */
  incomplete: boolean;
  timeoutPhase: TimeoutPhase;
}

/** Parse an OpenAI-compatible SSE stream into text + tool calls (+ usage), with completeness判定. */
export async function parseToolCallStream(
  response: Response,
  signal?: AbortSignal,
  opts?: StreamParseOptions,
): Promise<StreamParseResult> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const firstDeltaMs = opts?.firstDeltaMs ?? 120_000;
  const idleMs = opts?.idleMs ?? 90_000;
  const backstopMs = opts?.backstopMs ?? 900_000;
  let fullText = "";
  const toolCallFragments = new Map<number, { id: string; name: string; arguments: string }>();
  let finishReason = "";
  let usage: ChatUsage | undefined;
  let buffer = "";
  let sawDone = false;
  let sawAnyDelta = false;
  let timeoutPhase: TimeoutPhase = "";
  let firstDeltaTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const fireTimeout = (phase: TimeoutPhase) => {
    timeoutPhase = phase;
    void reader.cancel().catch(() => {});
  };
  const backstopTimer = setTimeout(() => fireTimeout("backstop"), backstopMs);
  firstDeltaTimer = setTimeout(() => fireTimeout("first-delta"), firstDeltaMs);
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => fireTimeout("idle"), idleMs);
  };
  const clearTimers = () => {
    if (firstDeltaTimer) clearTimeout(firstDeltaTimer);
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(backstopTimer);
  };

  try {
    while (true) {
      if (signal?.aborted || timeoutPhase) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith(":")) continue; // keep-alive: transport alive only, not model progress
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6);
        if (data === "[DONE]") { sawDone = true; continue; }
        try {
          const parsed = JSON.parse(data);
          const choice = parsed.choices?.[0];
          const delta = choice?.delta;
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          let semantic = false;
          if (delta?.content) { fullText += delta.content; semantic = true; }
          // Reasoning counts as activity for idle timing but never enters the answer.
          if (delta?.reasoning_content) semantic = true;
          if (delta?.tool_calls?.length) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!toolCallFragments.has(idx)) toolCallFragments.set(idx, { id: "", name: "", arguments: "" });
              const frag = toolCallFragments.get(idx)!;
              if (tc.id) frag.id = tc.id;
              if (tc.function?.name) frag.name += tc.function.name;
              if (tc.function?.arguments) frag.arguments += tc.function.arguments;
            }
            semantic = true;
          }
          if (parsed.usage) usage = toChatUsage(parsed.usage);
          if (semantic) {
            if (!sawAnyDelta) {
              sawAnyDelta = true;
              if (firstDeltaTimer) { clearTimeout(firstDeltaTimer); firstDeltaTimer = null; }
            }
            armIdle();
          }
        } catch { /* skip malformed line */ }
      }
    }
  } catch { /* reader.read rejected on caller abort; partial text retained below */ }
  finally {
    clearTimers();
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  const fragments = Array.from(toolCallFragments.values());
  const normalEnd = sawDone || finishReason !== "";
  // Execute tool calls only when the stream ended normally (not truncated) and every
  // argument fragment is complete JSON; half-streamed or truncated calls never execute.
  const toolsValid = normalEnd && finishReason !== "length" && fragments.length > 0
    && fragments.every((f) => { try { JSON.parse(f.arguments); return true; } catch { return false; } });
  const toolCalls = toolsValid ? fragments : [];
  const truncated = finishReason === "length";
  const incomplete = !normalEnd || timeoutPhase !== ""
    || finishReason === "aborted" || finishReason === "insufficient_system_resource"
    || (fragments.length > 0 && !toolsValid);
  return { text: fullText, toolCalls, finishReason, usage, truncated, incomplete, timeoutPhase };
}

function toChatUsage(raw: unknown): ChatUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    completion_tokens_details?: { reasoning_tokens?: unknown };
  };
  const promptTokens = Number(value.prompt_tokens);
  const completionTokens = Number(value.completion_tokens);
  if (!Number.isFinite(promptTokens) && !Number.isFinite(completionTokens)) return undefined;
  const totalTokens = Number(value.total_tokens);
  const reasoningTokens = Number(value.completion_tokens_details?.reasoning_tokens);
  return {
    promptTokens: Number.isFinite(promptTokens) ? promptTokens : 0,
    completionTokens: Number.isFinite(completionTokens) ? completionTokens : 0,
    ...(Number.isFinite(totalTokens) ? { totalTokens } : {}),
    ...(Number.isFinite(reasoningTokens) ? { reasoningTokens } : {}),
  };
}

/** Non-streaming completion with fallback (classifier-style small requests). */
export async function complete(request: ChatCompletionRequest): Promise<ChatResult> {
  const chain = resolveChain(request);
  let lastError = "";
  for (const entry of chain) {
    const outcome = await attemptModel(entry, buildBody(request, entry.model), request.signal, request.timeoutMs ?? 30_000);
    if (!outcome.response) {
      lastError = outcome.lastError;
      continue;
    }
    try {
      const json = await outcome.response.json();
      const msg = json.choices?.[0]?.message;
      // Never promote reasoning_content to the answer: empty content stays empty.
      const text = (msg?.content || "").trim();
      const toolCalls = Array.isArray(msg?.tool_calls)
        ? msg.tool_calls.map((tc: { id?: string; function?: { name?: string; arguments?: string } }) => ({
            id: tc.id || "",
            name: tc.function?.name || "",
            arguments: tc.function?.arguments || "",
          }))
        : [];
      return {
        text,
        toolCalls,
        modelUsed: entry.model,
        finishReason: json.choices?.[0]?.finish_reason || "",
        usage: toChatUsage(json.usage),
      };
    } catch (err) {
      lastError = `${entry.model} parse: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  throw new ModelGatewayError(`All models failed (last: ${lastError})`);
}

/** Streaming completion with fallback. The returned Response is an ok SSE stream. */
export async function streamChat(request: StreamingChatRequest): Promise<StreamingChatResult> {
  const chain = resolveChain(request);
  let lastError = "";
  for (const entry of chain) {
    const outcome = await attemptModel(entry, buildBody(request, entry.model), request.signal, request.timeoutMs ?? 30_000);
    if (!outcome.response) {
      lastError = outcome.lastError;
      // A caller abort must not fall through to the next model.
      if (request.signal?.aborted) break;
      continue;
    }
    return { response: outcome.response, text: "", toolCalls: [], modelUsed: entry.model, finishReason: "" };
  }
  throw new ModelGatewayError(`All models failed (last: ${lastError})`);
}
