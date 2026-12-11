import { resolveCanonicalApplication } from "@/lib/application-workflow";
import { mutateApplicationEntity } from "@/lib/server/application-entity-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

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
  try {
    const resolved = await resolveApplicationId(params, context.principal.userId);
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

    const result = await mutateApplicationEntity(context.principal.userId, {
      id: resolved.id,
      action: "save_interview",
      round,
      ...(totalRounds !== undefined ? { totalRounds } : {}),
      scheduledAt,
      contact,
      location,
      notes,
      ...(params.interviewId !== undefined ? { interviewId: Number(params.interviewId) } : {}),
      ...(params.allowOutOfOrder === true ? { allowOutOfOrder: true } : {}),
      ...(params.allowAfterOffer === true ? { allowAfterOffer: true } : {}),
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
    const noteHint = notes ? `，本轮备注已写入（${notes.length} 字）` : "";
    return {
      success: true,
      data: result,
      rawData: result,
      errorCategory: "ok",
      llmSummary: `已真实保存并回读投递 #${resolved.id}（${String(app.company || "")} - ${String(app.role || "")}）的第 ${round} 轮面试安排（面试记录 ID ${result.entity.id}，时间 ${scheduledAt}${noteHint}，当前状态 ${String(app.status || "")}）。当前全部已保存轮次（共 ${interviews.length} 轮）：${roundSummary}。本轮写入已完成并读回校验，不要重复保存同一轮次。`,
      uiPayload: {
        type: "application_status_updated",
        readBackVerified: true,
        application: app,
        entity: result.entity,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "保存面试安排失败";
    const status = (err as { status?: number })?.status;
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
    allowOutOfOrder: { type: "boolean", required: false, description: "用户已确认轮次时间与已有记录不一致时传 true；否则服务端会先返回 need_user_input 要求确认。" },
    allowAfterOffer: { type: "boolean", required: false, description: "投递已是 offer 阶段、用户确认仍要新增面试轮次时传 true；否则服务端会先返回 need_user_input。" },
  },
  category: "action",
  handler,
  formatResult,
};
