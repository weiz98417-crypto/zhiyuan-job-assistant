import { createHash } from "node:crypto";
import { getApplicationContext } from "@/lib/application-workflow";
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
  if (!company && !role) {
    return { error: "请提供投递记录 ID，或提供公司和岗位名称以定位要设置提醒的申请。" };
  }
  const ctx = await getApplicationContext({ company: company || undefined, role: role || undefined }, userId);
  if (ctx.ambiguous) {
    return { error: "匹配到多条投递记录，请明确指定投递记录 ID。", candidates: ctx.candidates };
  }
  if (!ctx.application?.id) {
    return { error: "没有找到对应的投递追踪记录，请先核对公司和岗位名称或记录 ID。" };
  }
  return { id: Number(ctx.application.id) };
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal?.userId) {
    return { success: false, data: null, error: "仅支持服务端登录态管理跟进提醒", errorCategory: "permanent" };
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
    const action = params.action === "cancel_reminder" ? "cancel_reminder" : "create_reminder";
    const dueAt = typeof params.dueAt === "string" ? params.dueAt.trim() : "";
    const title = typeof params.title === "string" ? params.title.trim() : "";
    const requestId = typeof params.requestId === "string" && params.requestId.trim()
      ? params.requestId.trim()
      : `rem_${createHash("sha256").update(`${context.runId}:${resolved.id}:${dueAt}:${title}`).digest("hex").slice(0, 20)}`;

    const result = await mutateApplicationEntity(context.principal.userId, {
      id: resolved.id,
      action,
      ...(action === "cancel_reminder"
        ? { reminderId: Number(params.reminderId) }
        : { dueAt, title, requestId }),
    });

    const app = result.data as Record<string, unknown>;
    const reminders = Array.isArray(app.reminders) ? app.reminders : [];
    return {
      success: true,
      data: result,
      rawData: result,
      errorCategory: "ok",
      llmSummary: action === "cancel_reminder"
        ? `已取消投递 #${resolved.id} 的提醒 #${result.entity.id}，并完成回读校验。`
        : `已真实落库并回读投递 #${resolved.id}（${String(app.company || "")} - ${String(app.role || "")}）的提醒（提醒 ID ${result.entity.id}，时间 ${dueAt}，内容：${title}）。当前该申请共有 ${reminders.length} 条提醒记录，在投递追踪页同步可见。`,
      uiPayload: {
        type: "application_context",
        readBackVerified: true,
        application: app,
        entity: result.entity,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "管理跟进提醒失败";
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
  if (!result.success) return `提醒操作失败: ${result.error}`;
  return result.llmSummary || "已完成提醒操作并回读校验。";
}

export const manageApplicationReminderTool: ToolDefinition = {
  name: "manage_application_reminder",
  description: "为投递记录真实创建或取消跟进/面试提醒（落库到 application_reminders 并跨页同步）。提醒时间必须晚于当前时间且带时区。",
  matchHints: ["设置提醒", "建一个提醒", "跟进提醒", "面试前提醒", "取消提醒"],
  parameters: {
    id: { type: "number", required: false, description: "投递记录 ID（优先提供）" },
    company: { type: "string", required: false, description: "公司名称（无 ID 时用于定位申请）" },
    role: { type: "string", required: false, description: "岗位名称（无 ID 时用于定位申请）" },
    action: { type: "string", required: false, description: "create_reminder（默认）或 cancel_reminder" },
    dueAt: { type: "string", required: false, description: "提醒时间（含时区的 ISO-8601，例如 2026-12-10T13:00:00+08:00），create_reminder 时必填" },
    title: { type: "string", required: false, description: "提醒标题/内容，create_reminder 时必填" },
    reminderId: { type: "number", required: false, description: "cancel_reminder 时必填的提醒 ID" },
    requestId: { type: "string", required: false, description: "幂等请求号（可选，默认由系统生成）" },
  },
  category: "action",
  handler,
  formatResult,
};
