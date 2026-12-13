import { getDataRepositories } from "@/lib/data-repositories";
import { getDatabaseDriver, isPostgresConfigured, withPostgresClient } from "@/lib/postgres";
import { readSessionRowsWithDurableMessages } from "@/lib/agent/runtime/session-api-readback";

export interface ProfileSignalCaptureContext {
  content: string;
  priorUserContent: string[];
  /** 目标轮次之后发生的用户输入（撤回/重新授权按时间在目标轮次之后生效）。 */
  laterUserContent?: string[];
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
  // 后续轮次可能解除或重新施加禁令。把它们一并交给策略层按时间折叠：
  // 后续明确授权会清掉更早的禁令；后续禁令会覆盖更早的允许。
  const laterUserContent = inputs.slice(targetIndex + 1)
    .map((input) => readPayload(input.content_json))
    .filter((payload) => payload.persistInConversation && payload.content.trim())
    .map((payload) => payload.content);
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
    laterUserContent,
  };
}
