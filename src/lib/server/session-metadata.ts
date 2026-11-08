import { withPostgresClient } from "@/lib/postgres";
import { hasDurableInterviewCheckpoint } from "@/lib/server/browser-session-mutation";

export class SessionMetadataError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export async function mutateSessionMetadata(id: number, userId: string, mutation: Record<string, unknown>) {
  const columns: Record<string, string> = { title: "title", pinned: "pinned", memoryDigest: "memory_digest", interviewState: "interview_state_json", agentState: "agent_state_json" };
  const fields = Object.keys(mutation);
  if (fields.some((field) => !Object.hasOwn(columns, field) && !["deleted", "deletionToken"].includes(field))) {
    throw new SessionMetadataError(400, "Unknown session field");
  }
  if (mutation.deleted !== undefined && (typeof mutation.deleted !== "boolean" || fields.some((field) => !["deleted", "deletionToken"].includes(field)))) {
    throw new SessionMetadataError(400, "Invalid deletion request");
  }
  if (mutation.pinned !== undefined && typeof mutation.pinned !== "boolean") throw new SessionMetadataError(400, "Invalid pinned value");
  if (mutation.title !== undefined && (typeof mutation.title !== "string" || !mutation.title.trim() || mutation.title.length > 200)) throw new SessionMetadataError(400, "Invalid title");
  if (mutation.deleted === false && (typeof mutation.deletionToken !== "string" || mutation.deletionToken.length > 80)) throw new SessionMetadataError(400, "Deletion receipt required");
  if (mutation.deleted === undefined && ("deletionToken" in mutation || fields.length === 0)) throw new SessionMetadataError(400, "No fields to update");
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const row = (await client.query("SELECT deleted_at, deleted_at::text AS deletion_token, interview_state_json, agent_state_json FROM sessions WHERE id=$1 AND user_id=$2 FOR UPDATE", [id, userId])).rows[0];
      if (!row) throw new SessionMetadataError(404, "Session not found");
      let data: { deletionToken: string; undoUntil: string } | undefined;
      if (mutation.deleted === false) {
        if (!row.deleted_at || row.deletion_token !== mutation.deletionToken) throw new SessionMetadataError(409, "删除状态已变化，请刷新对话列表。");
        const restored = await client.query("UPDATE sessions SET deleted_at=NULL, updated_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND clock_timestamp() < deleted_at + interval '5 seconds' RETURNING id", [id, userId]);
        if (!restored.rowCount) throw new SessionMetadataError(409, "撤回窗口已结束。");
      } else if (mutation.deleted === true) {
        if (!row.deleted_at) await client.query("UPDATE sessions SET deleted_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=$1 AND user_id=$2", [id, userId]);
        const receipt = (await client.query("SELECT deleted_at::text AS token, deleted_at + interval '5 seconds' AS until FROM sessions WHERE id=$1 AND user_id=$2", [id, userId])).rows[0];
        data = { deletionToken: receipt.token, undoUntil: new Date(receipt.until).toISOString() };
      } else {
        if (row.deleted_at) throw new SessionMetadataError(404, "Session not found");
        if (("interviewState" in mutation || "agentState" in mutation) && hasDurableInterviewCheckpoint(row.interview_state_json)) throw new SessionMetadataError(422, "本场面试已经开始，状态与执行凭据只由面试引擎维护。");
        const values: unknown[] = [];
        const assignments = fields.map((field) => {
          const json = field === "interviewState" || field === "agentState";
          let value = mutation[field];
          if (field === "agentState") {
            const incoming = typeof value === "string" ? JSON.parse(value) : value as Record<string, unknown>;
            const { serverGuidedSession: ignored, ...clientState } = incoming;
            void ignored;
            value = { ...clientState, ...(row.agent_state_json?.serverGuidedSession ? { serverGuidedSession: row.agent_state_json.serverGuidedSession } : {}) };
          }
          values.push(json ? JSON.stringify(value) : value);
          return `${columns[field]}=$${values.length}${json ? "::jsonb" : ""}`;
        });
        values.push(id, userId);
        await client.query(`UPDATE sessions SET ${assignments.join(",")}, updated_at=clock_timestamp() WHERE id=$${values.length - 1} AND user_id=$${values.length}`, values);
      }
      await client.query("COMMIT");
      return data;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
