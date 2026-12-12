import { resolveCanonicalApplication } from "@/lib/application-workflow";
import { mutateApplicationEntity } from "@/lib/server/application-entity-service";
import {
  isInvalidRedeem,
  issueWriteConfirmation,
  redeemLatestWriteConfirmation,
  redeemWriteConfirmation,
} from "@/lib/server/write-confirmation-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

/**
 * F-14：同一 Run 内模型可能在成功回执后继续重复保存同一轮面试。
 * 用 run + application + round 记账，重复调用直接返回 reused，不再落库；
 * 配合 endRunWhen 结束本轮，避免 135/191/68/90 字四次写入互相覆盖。
 */
const WRITES_BY_RUN = new Map<string, Map<string, { interviewId?: number; scheduledAt: string }>>();

function rememberWrite(runId: string, applicationId: number, round: number, value: { interviewId?: number; scheduledAt: string }) {
  const key = `${applicationId}:${round}`;
  const writes = WRITES_BY_RUN.get(runId) || new Map();
  writes.set(key, value);
  WRITES_BY_RUN.set(runId, writes);
  if (WRITES_BY_RUN.size > 500) {
    const oldest = WRITES_BY_RUN.keys().next().value;
    if (oldest) WRITES_BY_RUN.delete(oldest);
  }
}

function priorWrite(runId: string | undefined, applicationId: number, round: number) {
  if (!runId) return undefined;
  return WRITES_BY_RUN.get(runId)?.get(`${applicationId}:${round}`);
}

async function resolveApplicationId(
  params: Record<string, unknown>,
  userId: string,
): Promise<{ id?: number; error?: string; candidates?: unknown[] }> {
  const rawId = Number(params.id || params.applicationId);
  if (Number.isFinite(rawId) && rawId > 0) return { id: rawId };
  const company = typeof params.company === "string" ? params.company.trim() : "";
  const role = typeof params.role === "string" ? params.role.trim() : "";
  const reportNum = Number(params.reportNum);
  const jdId = Number(params.jdId);
  if (!company && !role && !Number.isFinite(reportNum) && !Number.isFinite(jdId)) {
    return { error: "请提供投递记录 ID，或提供公司和岗位名称以定位要登记面试的申请。" };
  }
  // F2-01：复用规范化公司名 + 岗位的身份解析，优先主记录（如 offer），
  // 不再让原始字符串精确匹配选中历史重复建档。
  const ctx = await resolveCanonicalApplication({
    company: company || undefined,
    role: role || undefined,
    reportNum: Number.isFinite(reportNum) ? reportNum : undefined,
    jdId: Number.isFinite(jdId) ? jdId : undefined,
  }, userId);
  if (ctx.ambiguous) {
    return { error: "匹配到多条同级投递记录，请明确指定投递记录 ID。", candidates: ctx.candidates };
  }
  if (!ctx.application?.id) {
    return { error: "没有找到对应的投递追踪记录，请先核对公司和岗位名称或记录 ID。" };
  }
  return { id: Number(ctx.application.id) };
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal?.userId) {
    return { success: false, data: null, error: "仅支持服务端登录态保存面试安排", errorCategory: "permanent" };
  }
  let resolved: Awaited<ReturnType<typeof resolveApplicationId>> = {};
  let effective: Record<string, unknown> = {};
  try {
    resolved = await resolveApplicationId(params, context.principal.userId);
    if (!resolved.id) {
      return {
        success: false,
        data: resolved.candidates ? { candidates: resolved.candidates } : null,
        error: resolved.error || "缺少投递记录 ID",
        errorCategory: "need_user_input",
      };
    }
    const round = Number(params.round || 1);
    const totalRounds = params.totalRounds !== undefined && params.totalRounds !== null
      ? Number(params.totalRounds)
      : undefined;
    const scheduledAt = typeof params.scheduledAt === "string" ? params.scheduledAt.trim() : "";
    const contact = typeof params.contact === "string" ? params.contact.trim() : "";
    const location = typeof params.location === "string" ? params.location.trim() : "";
    const notes = typeof params.notes === "string" ? params.notes.trim() : "";
    effective = {
      round,
      ...(totalRounds !== undefined ? { totalRounds } : {}),
      scheduledAt,
      contact,
      location,
      notes,
      ...(params.interviewId !== undefined ? { interviewId: Number(params.interviewId) } : {}),
    };

    // 本轮已经成功保存过同一投递的同一轮次：不再落库，也不再让模型继续重试。
    // 显式传 interviewId 的编辑动作不走这条（那是用户要求改已有记录）。
    const prior = params.interviewId === undefined ? priorWrite(context.runId, resolved.id, round) : undefined;
    if (prior) {
      return {
        success: true,
        data: {
          reused: true,
          applicationId: resolved.id,
          round,
          ...(prior.interviewId ? { interviewId: prior.interviewId } : {}),
          scheduledAt: prior.scheduledAt,
        },
        errorCategory: "ok",
        llmSummary: `本轮已经保存过投递 #${resolved.id} 的第 ${round} 轮面试，本次重复调用未再写入；之前保存的结果仍然有效，不需要再次调用本工具。`,
      };
    }

    // F2-08：写前确认只能用服务端签发的凭据，并且本轮用户原话必须是明确确认。
    // 模型可以不携带 token：用户确认轮次由服务端取“本会话最新待确认”，避免
    // 依赖模型记忆（模型通常会在下一轮重新调用工具而忘记 token）。
    const confirmationToken = typeof params.confirmationToken === "string" ? params.confirmationToken.trim() : "";
    const redeemInput = {
      principal: context.principal,
      conversationId: context.conversationId,
      requestId: context.requestId,
      latestUserInput: context.latestUserInput,
      toolName: "save_application_interview",
    };
    let redeemed: Awaited<ReturnType<typeof redeemLatestWriteConfirmation>> | undefined = confirmationToken
      ? await redeemWriteConfirmation({ ...redeemInput, token: confirmationToken })
      : context.conversationId == null ? undefined : await redeemLatestWriteConfirmation(redeemInput);
    // 待确认写的是别的投递/轮次时不要误用，按新请求走守卫。
    if (redeemed && !isInvalidRedeem(redeemed)) {
      const frozen = redeemed.payload;
      if ((frozen.applicationId !== undefined && Number(frozen.applicationId) !== Number(resolved.id))
        || (frozen.round !== undefined && Number(frozen.round) !== Number(round))) {
        // 不是这次要写的对象：忽略旧待确认，按新请求走（守卫会按需重新签发）。
        redeemed = undefined;
      }
    }
    if (redeemed && isInvalidRedeem(redeemed) && redeemed.invalidReason !== "没有待确认的写入") {
      return {
        success: false,
        data: null,
        error: "还没有收到你的明确确认，所以这轮先不保存。确认后我就按这个时间写入。",
        errorCategory: "need_user_input",
        llmSummary: `写前确认未通过：${redeemed.invalidReason}。请向用户复述要写入的轮次与时间，等用户明确确认后重试；不要重复调用。`,
      };
    }
    if (redeemed && !isInvalidRedeem(redeemed)) {
      // 用签发时冻结的参数覆盖模型本轮参数，避免借确认之机改内容。
      const frozen = redeemed.payload;
      effective = {
        round: Number(frozen.round),
        ...(frozen.totalRounds !== undefined ? { totalRounds: Number(frozen.totalRounds) } : {}),
        scheduledAt: String(frozen.scheduledAt || ""),
        contact: String(frozen.contact || ""),
        location: String(frozen.location || ""),
        notes: String(frozen.notes || ""),
        ...(frozen.interviewId !== undefined ? { interviewId: Number(frozen.interviewId) } : {}),
      };
      if (frozen.applicationId !== undefined) resolved.id = Number(frozen.applicationId);
      effective = { ...effective, allowOutOfOrder: true, allowAfterOffer: true };
    }

    const result = await mutateApplicationEntity(context.principal.userId, {
      id: resolved.id,
      action: "save_interview",
      ...effective,
    });

    const app = result.data as Record<string, unknown>;
    const interviews = Array.isArray(app.interviews) ? app.interviews : [];
    const roundSummary = interviews
      .map((item) => {
        const row = item as Record<string, unknown>;
        return `第${row.round}轮(${row.date}${row.location ? ` / ${row.location}` : ""}${row.contact ? ` / ${row.contact}` : ""})`;
      })
      .join("；");

    // N-14：回执要明确备注是否真的写入，否则模型会凭猜测说“notes 没写进去”。
    const noteHint = effective.notes ? `，本轮备注已写入（${String(effective.notes).length} 字）` : "";
    const saved: ToolResult = {
      success: true,
      data: result,
      rawData: result,
      errorCategory: "ok",
      llmSummary: `已真实保存并回读投递 #${resolved.id}（${String(app.company || "")} - ${String(app.role || "")}）的第 ${effective.round} 轮面试安排（面试记录 ID ${result.entity.id}，时间 ${String(effective.scheduledAt || "")}${noteHint}，当前状态 ${String(app.status || "")}）。当前全部已保存轮次（共 ${interviews.length} 轮）：${roundSummary}。本轮写入已完成并读回校验，不要重复保存同一轮次。`,
      uiPayload: {
        type: "application_status_updated",
        readBackVerified: true,
        application: app,
        entity: result.entity,
      },
    };
    rememberWrite(context.runId, resolved.id, Number(effective.round), {
      interviewId: Number(result.entity.id) || undefined,
      scheduledAt: String(effective.scheduledAt || ""),
    });
    return saved;
  } catch (err) {
    const message = err instanceof Error ? err.message : "保存面试安排失败";
    const status = (err as { status?: number })?.status;
    const code = (err as { code?: string })?.code;
    if (status === 409 && (code === "interview_round_conflict" || code === "interview_after_offer") && resolved.id) {
      const issued = await issueWriteConfirmation({
        principal: context.principal,
        conversationId: context.conversationId,
        runId: context.runId,
        requestId: context.requestId,
        toolName: "save_application_interview",
        kind: code,
        payload: { applicationId: resolved.id, ...effective },
      });
      return {
        success: false,
        data: {
          confirmationToken: issued.token,
          confirmationKind: issued.kind,
          expiresAt: issued.expiresAt,
        },
        error: message,
        errorCategory: "need_user_input",
        llmSummary: `${message} 已签发服务端确认凭据（kind=${issued.kind}）。请把要写入的轮次与时间原样复述给用户并等待明确确认；用户确认后带 data.confirmationToken 重试，不要在同一轮自行重试。`,
      };
    }
    return {
      success: false,
      data: null,
      error: message,
      errorCategory: status === 400 || status === 404 || status === 409 ? "need_user_input" : "transient",
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `保存面试安排失败: ${result.error}`;
  return result.llmSummary || "已保存面试安排并完成回读校验。";
}

export const saveApplicationInterviewTool: ToolDefinition = {
  name: "save_application_interview",
  description: "为已登记的投递记录真实保存面试安排（轮次、含时区的 ISO 时间、联系人、地点/会议方式、备注与反馈），落库到 application_interviews 并跨页与投递追踪页同步。不同轮次独立保存；同一轮再次记录反馈会追加备注，不覆盖旧反馈（显式传 interviewId 编辑时才覆盖）。",
  matchHints: ["登记面试", "约了一面", "二面时间", "终面安排", "保存面试时间", "记录面试轮次"],
  parameters: {
    id: { type: "number", required: false, description: "投递记录 ID（优先提供）" },
    company: { type: "string", required: false, description: "公司名称（无 ID 时用于定位申请）" },
    role: { type: "string", required: false, description: "岗位名称（无 ID 时用于定位申请）" },
    reportNum: { type: "number", required: false, description: "关联报告编号（无 ID 时优先用它定位申请）" },
    jdId: { type: "number", required: false, description: "关联 JD ID（无 ID 时用于定位申请）" },
    round: { type: "number", required: true, description: "面试轮次（1=一面，2=二面，3=三面/终面）" },
    totalRounds: { type: "number", required: false, description: "预计总轮次（可选，须 >= round）" },
    scheduledAt: { type: "string", required: true, description: "含时区的 ISO-8601 时间，例如 2026-12-10T15:00:00+08:00" },
    contact: { type: "string", required: false, description: "联系人或面试官（如 HR 陈女士）" },
    location: { type: "string", required: false, description: "面试地点或线上会议方式（如 腾讯会议线上）" },
    notes: { type: "string", required: false, description: "面试备注、原始反馈或准备重点" },
    interviewId: { type: "number", required: false, description: "编辑已有某轮面试记录时的面试记录 ID" },
    confirmationToken: { type: "string", required: false, description: "仅当上一轮工具返回 need_user_input 且用户已明确确认时，原样带回该凭据重试；不得自行编造或跳过确认。" },
  },
  category: "action",
  outcome: {
    // F-14：同一轮次已经成功保存过时，重复调用的 reused 回执直接结束本轮，
    // 不再把 4 次“补反馈”写成一串覆盖。
    endRunWhen: (result) => Boolean((result.data as { reused?: boolean } | null)?.reused),
  },
  handler,
  formatResult,
};
