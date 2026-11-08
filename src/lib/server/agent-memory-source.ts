import { getDataRepositories } from "@/lib/data-repositories";
import { withPostgresClient } from "@/lib/postgres";
import { permitsProfileSignalCapture, resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";
import { loadProfileSignalCaptureContext } from "@/lib/server/profile-signal-capture-context";
import { acquireProfileCaptureScope } from "@/lib/server/profile-capture-lifecycle";

export interface AgentMemorySourceRequest {
  sourceType?: string;
  sourceId?: string | number;
  runId?: string;
  requestId?: string;
}

const ENTITY_SOURCES = {
  cv: ["cv_data", "user_id"],
  reference_resume: ["reference_resumes", "id"],
  jd: ["jds", "id"],
  jd_report: ["reports", "report_num"],
  offer: ["offers", "id"],
  offer_report: ["offer_reports", "id"],
  story: ["stories", "id"],
  profile: ["profiles", "user_id"],
} as const;

function materialText(value: unknown, path = "document"): string {
  if (typeof value === "string") return `[${path}]\n${value}`;
  if (value && typeof value === "object") {
    return Object.entries(value).map(([key, item]) => materialText(item, `${path}.${key}`)).join("\n\n");
  }
  return `[${path}]\n${String(value ?? "")}`;
}

export async function acquireAgentMemoryCaptureScope(userId: string, input: AgentMemorySourceRequest): Promise<() => Promise<void>> {
  if (input.sourceType === "session") return acquireProfileCaptureScope(userId, Number(input.sourceId));
  if (input.sourceType === "profile_signal") {
    const id = Number(input.sourceId);
    if (!Number.isSafeInteger(id) || id <= 0) return async () => undefined;
    const signal = await getDataRepositories().signals.get(id, userId);
    if (signal?.session_id) return acquireProfileCaptureScope(userId, Number(signal.session_id));
  }
  return async () => undefined;
}

export async function loadAgentMemorySource(userId: string, input: AgentMemorySourceRequest): Promise<{ text: string; personal: boolean; captureScope?: Record<string, unknown> } | null> {
  const sourceId = String(input.sourceId ?? "").trim();
  if (!sourceId || !input.sourceType) return null;
  if (input.sourceType === "session") {
    const sessionId = Number(sourceId);
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0 || !input.runId || !input.requestId) return null;
    const context = await loadProfileSignalCaptureContext(userId, sessionId, input.runId, input.requestId);
    return context && resolveProfileSignalCapturePolicy(context.content, context.priorUserContent).allowedWriteDomains.includes("memory_candidate")
      ? { text: context.content, personal: true, captureScope: {
        ...resolveProfileSignalCapturePolicy(context.content, context.priorUserContent),
        ownerId: userId, conversationId: sessionId, runId: input.runId, requestId: input.requestId,
      } } : null;
  }
  if (input.sourceType === "profile_signal") {
    const id = Number(sourceId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const signal = await getDataRepositories().signals.get(id, userId);
    if (!signal) return null;
    const content = typeof signal.content_json === "string" ? JSON.parse(signal.content_json) as Record<string, unknown> : signal.content_json as Record<string, unknown>;
    if (content.status !== "confirmed") return null;
    const scope = content.captureScope as Record<string, unknown> | undefined;
    if (signal.session_id) {
      if (!scope || scope.ownerId !== userId || scope.version !== "profile-capture/v1"
        || scope.conversationId !== Number(signal.session_id) || typeof scope.runId !== "string" || typeof scope.requestId !== "string") return null;
      const context = await loadProfileSignalCaptureContext(userId, Number(signal.session_id), scope.runId, scope.requestId);
      if (!context || !resolveProfileSignalCapturePolicy(context.content, context.priorUserContent).allowedWriteDomains.includes("memory_candidate")) return null;
    }
    const text = typeof content.evidence === "string" ? content.evidence : "";
    return text && permitsProfileSignalCapture(text) ? { text, personal: true, captureScope: scope } : null;
  }
  const source = Object.hasOwn(ENTITY_SOURCES, input.sourceType)
    ? ENTITY_SOURCES[input.sourceType as keyof typeof ENTITY_SOURCES] : null;
  if (!source) return null;
  const [table, key] = source;
  if (key === "user_id" && sourceId !== userId) return null;
  if (key !== "user_id" && !/^[1-9]\d*$/.test(sourceId)) return null;
  const row = await withPostgresClient(async (client) => (await client.query(
    `SELECT to_jsonb(source) AS record FROM ${table} source WHERE source.user_id=$1 AND source.${key}::text=$2`,
    [userId, sourceId],
  )).rows[0]?.record as Record<string, unknown> | undefined);
  if (!row || row.deleted_at) return null;
  const { user_id: ownerId, created_at: createdAt, updated_at: updatedAt, ...material } = row;
  void ownerId;
  void createdAt;
  void updatedAt;
  return { text: materialText(material), personal: false };
}
