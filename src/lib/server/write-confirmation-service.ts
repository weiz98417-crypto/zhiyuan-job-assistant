import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { withPostgresClient } from "@/lib/postgres";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

/**
 * F2-08：写前确认必须由服务端签发，不能由模型传布尔值自证。
 *
 * 守卫触发时签发一个 token，绑定「当前请求轮次 + 工具 + 冻结参数」；
 * 只有在**后续轮次**、且用户原话是明确确认时才能兑换。模型即使拿到 token，
 * 也无法在同一轮或用户没有确认时绕过。确认过的写前问题也可以在下一轮由
 * 服务端直接按“最近一条待确认”兑换，不依赖模型是否记得 token。
 */
export type WriteConfirmationKind = "interview_round_conflict" | "interview_after_offer";

const CONFIRMATION_TTL_MS = 30 * 60 * 1000;

const REFUSAL = /(?:不要写|不用写|先不|暂不|取消|算了|别写|不确认|不是|不对|再想想|等一下)/;
const AFFIRMATION = /(?:确认|确定|是的|对的|没错|可以|同意|按|照|就是|保存|记上|写吧|没问题|ok)/i;

/** 用户原话是否构成对写前确认的明确同意（拒绝词优先）。 */
export function isAffirmativeUserConfirmation(text: unknown): boolean {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (REFUSAL.test(value)) return false;
  return AFFIRMATION.test(value);
}

export interface IssuedWriteConfirmation {
  token: string;
  kind: WriteConfirmationKind;
  expiresAt: string;
}

export async function issueWriteConfirmation(input: {
  principal: ExecutionPrincipal;
  conversationId?: number | null;
  runId: string;
  requestId?: string;
  toolName: string;
  kind: WriteConfirmationKind;
  payload: Record<string, unknown>;
}): Promise<IssuedWriteConfirmation> {
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString();
  await withPostgresClient(async (client) => {
    await client.query(
      `INSERT INTO agent_write_confirmations
         (id, user_id, conversation_id, run_id, request_id, tool_name, kind, payload_json, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
      [
        token,
        input.principal.userId,
        input.conversationId ?? null,
        input.runId,
        input.requestId ?? null,
        input.toolName,
        input.kind,
        input.payload,
        expiresAt,
      ],
    );
    // 同一会话里只保留最近一条待确认，避免旧问题被新 token 误兑换。
    await client.query(
      `UPDATE agent_write_confirmations
          SET status='cancelled'
        WHERE user_id=$1 AND conversation_id IS NOT DISTINCT FROM $2
          AND tool_name=$3 AND status='pending' AND id<>$4`,
      [input.principal.userId, input.conversationId ?? null, input.toolName, token],
    );
  });
  return { token, kind: input.kind, expiresAt };
}

export interface RedeemedWriteConfirmation {
  kind: WriteConfirmationKind;
  payload: Record<string, unknown>;
}

interface RedeemInput {
  principal: ExecutionPrincipal;
  conversationId?: number | null;
  requestId?: string;
  latestUserInput?: string;
  toolName: string;
}

function validateRow(row: Record<string, unknown>, input: RedeemInput): string | undefined {
  if (row.status !== "pending") return "确认凭据已被使用或已失效";
  if (new Date(row.expires_at as string).getTime() <= Date.now()) return "确认凭据已过期，请重新发起写入";
  if (input.conversationId != null && row.conversation_id != null
    && Number(row.conversation_id) !== Number(input.conversationId)) return "确认凭据属于其他会话";
  // 同一轮内签发、同一轮内兑换 = 模型自证，拒绝。
  if (row.request_id && input.requestId && String(row.request_id) === String(input.requestId)) {
    return "确认凭据尚未经过用户确认轮次";
  }
  if (!isAffirmativeUserConfirmation(input.latestUserInput)) {
    return "用户本轮消息不是明确确认，不能使用确认凭据";
  }
  return undefined;
}

async function consume(client: PoolClient, row: Record<string, unknown>): Promise<RedeemedWriteConfirmation> {
  await client.query(
    "UPDATE agent_write_confirmations SET status='consumed', consumed_at=now() WHERE id=$1",
    [row.id],
  );
  return {
    kind: row.kind as WriteConfirmationKind,
    payload: row.payload_json as Record<string, unknown>,
  };
}

export async function redeemWriteConfirmation(input: RedeemInput & { token: string }): Promise<RedeemedWriteConfirmation | { invalidReason: string }> {
  if (!input.token) return { invalidReason: "缺少确认凭据" };
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const row = (await client.query(
        `SELECT * FROM agent_write_confirmations
          WHERE id=$1 AND user_id=$2 AND tool_name=$3 FOR UPDATE`,
        [input.token, input.principal.userId, input.toolName],
      )).rows[0];
      const invalid = row ? validateRow(row, input) : "确认凭据不存在或不属于当前账户";
      if (invalid) {
        await client.query("ROLLBACK");
        return { invalidReason: invalid };
      }
      const redeemed = await consume(client, row);
      await client.query("COMMIT");
      return redeemed;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

/**
 * 用户确认轮次不依赖模型携带 token：兑换当前会话最新一条同工具待确认。
 * 仍然要求本轮用户原话是明确确认，且不是签发凭据的同一轮。
 */
export async function redeemLatestWriteConfirmation(input: RedeemInput): Promise<RedeemedWriteConfirmation | { invalidReason: string }> {
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const row = (await client.query(
        `SELECT * FROM agent_write_confirmations
          WHERE user_id=$1 AND conversation_id IS NOT DISTINCT FROM $2
            AND tool_name=$3 AND status='pending'
          ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [input.principal.userId, input.conversationId ?? null, input.toolName],
      )).rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return { invalidReason: "没有待确认的写入" };
      }
      const invalid = validateRow(row, input);
      if (invalid) {
        await client.query("ROLLBACK");
        return { invalidReason: invalid };
      }
      const redeemed = await consume(client, row);
      await client.query("COMMIT");
      return redeemed;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

export function isInvalidRedeem(
  value: RedeemedWriteConfirmation | { invalidReason: string },
): value is { invalidReason: string } {
  return (value as { invalidReason?: string }).invalidReason !== undefined;
}
