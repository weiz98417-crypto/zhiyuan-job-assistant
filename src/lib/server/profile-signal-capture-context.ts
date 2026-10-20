import { getDataRepositories } from "@/lib/data-repositories";
import { getDatabaseDriver, isPostgresConfigured, withPostgresClient } from "@/lib/postgres";
import { readSessionRowsWithDurableMessages } from "@/lib/agent/runtime/session-api-readback";
import { resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";

export interface ProfileSignalCaptureContext {
  content: string;
  priorUserContent: string[];
}

export async function loadProfileSignalCaptureContext(userId: string, conversationId: number, runId: string, requestId: string): Promise<ProfileSignalCaptureContext | null> {
  if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) return null;
  const session = await getDataRepositories().sessions.get(conversationId, userId);
  if (!session || session.deleted_at) return null;
  const inputs = await withPostgresClient(async (client) => {
    const result = await client.query<{ run_id: string; request_id: string; content_json: unknown; created_at: Date | string }>(`
      SELECT input.run_id, input.request_id, input.content_json, input.created_at
      FROM agent_run_inputs input
      JOIN agent_runs run ON run.id = input.run_id AND run.user_id = input.user_id
      WHERE input.user_id = $1 AND run.session_id = $2 AND input.status IN ('pending', 'consumed') AND input.input_type = 'turn'
      ORDER BY input.id
    `, [userId, conversationId]);
    return result.rows;
  });
  const targetIndex = inputs.findIndex((input) => input.run_id === runId && input.request_id === requestId);
  const target = inputs[targetIndex];
  if (!target) return null;
  const readPayload = (raw: unknown): { content: string; persistInConversation: boolean } => {
    const parsed = typeof raw === "string" ? JSON.parse(raw) as Record<string, unknown> : raw as Record<string, unknown> | null;
    return {
      content: typeof parsed?.content === "string" ? parsed.content : "",
      persistInConversation: parsed?.persistInConversation !== false,
    };
  };
  const targetPayload = readPayload(target.content_json);
  if (!targetPayload.persistInConversation || !targetPayload.content.trim()) return null;
  if (inputs.slice(targetIndex + 1).some((input) => {
    const payload = readPayload(input.content_json);
    return payload.persistInConversation && resolveProfileSignalCapturePolicy(payload.content).reason === "personal_capture_forbidden";
  })) return null;
  const content = targetPayload.content;
  const [durableSession] = await readSessionRowsWithDurableMessages([session], userId);
  const rawMessages = durableSession.messages_json;
  const messages = typeof rawMessages === "string" ? JSON.parse(rawMessages) as unknown : rawMessages;
  if (!Array.isArray(messages)) throw new Error("Profile capture requires a valid session transcript");
  const transcriptUserContent = messages.flatMap((message: unknown) => {
    if (!message || typeof message !== "object") return [];
    const record = message as Record<string, unknown>;
    if (record.role !== "user" || typeof record.content !== "string" || record.persistInConversation === false) return [];
    if (inputs.some((input) => readPayload(input.content_json).content === record.content)) return [];
    const timestamp = typeof record.timestamp === "string" ? new Date(record.timestamp).getTime() : NaN;
    const targetTimestamp = new Date(target.created_at).getTime();
    if (Number.isFinite(timestamp) && Number.isFinite(targetTimestamp) && timestamp > targetTimestamp) return [];
    return [record.content];
  });
  return {
    content,
    priorUserContent: [
      ...transcriptUserContent,
      ...inputs.slice(0, targetIndex).map((input) => readPayload(input.content_json)).filter((payload) => payload.persistInConversation).map((payload) => payload.content),
    ],
  };
}
