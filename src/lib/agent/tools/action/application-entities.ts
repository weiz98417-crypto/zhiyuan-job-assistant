import { createHash } from "node:crypto";
import { ApplicationInputError } from "@/lib/application-validation";
import { mutateApplicationEntity } from "@/lib/server/application-entity-service";
import { requestedReminderCount } from "@/lib/agent/task-operation";
import type { ErrorCategory, ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

type EntityPayload = {
  success?: boolean;
  data?: {
    id?: number;
    company?: string;
    role?: string;
    status?: string;
    interviews?: Array<{ id?: number; round?: number; date?: string; contact?: string; location?: string }>;
    reminders?: Array<{ id?: number; requestId?: string; title?: string; dueAt?: string; status?: string }>;
  };
  entity?: { id?: number };
  replayed?: boolean;
  preview?: boolean;
  action?: "save_interview" | "create_reminder";
  plan?: string;
  requestedReminderCount?: number;
  runReminderCount?: number;
  allRequestedRemindersPersisted?: boolean;
  error?: string;
};

function failure(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : "投递实体操作失败";
  const errorCategory: ErrorCategory = error instanceof ApplicationInputError
    ? error.status === 404 ? "permanent" : "need_user_input"
    : "transient";
  return { success: false, data: null, error: message, errorCategory };
}

function success(payload: EntityPayload, action: "save_interview" | "create_reminder", summary: string): ToolResult {
  return {
    success: true,
    data: payload,
    errorCategory: "ok",
    llmSummary: summary,
    uiPayload: { type: "application_context", action, readBackVerified: true, ...payload },
    rawData: payload,
  };
}

function waitsForPreview(result: ToolResult): boolean {
  return Boolean(result.data && typeof result.data === "object" && (result.data as { preview?: boolean }).preview === true);
}

function preview(action: "save_interview" | "create_reminder", params: Record<string, unknown>): ToolResult {
  const data = { preview: true, action, ...params };
  return {
    success: true,
    data,
    errorCategory: "ok",
    llmSummary: `保存前请确认${action === "save_interview" ? "面试安排" : "提醒与跟进计划"}：${JSON.stringify(params)}。回复“确认”后才会写入。`,
    uiPayload: { type: "application_context", action: `preview_${action}`, preview: true, readBackVerified: false, data: { ...params } },
    rawData: data,
    presentation: { visibility: "card" },
  };
}

async function saveInterviewHandler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal) return failure(new Error("请先登录后再登记面试安排"));
  if (params.confirmed !== true) return preview("save_interview", params);
  try {
    const payload = await mutateApplicationEntity(context.principal.userId, {
      ...params,
      action: "save_interview",
      source: "agent_chat",
    }) as EntityPayload;
    if (!payload.success) return failure(new Error(payload.error || "登记面试安排失败"));
    const app = payload.data || {};
    const interview = app.interviews?.find((item) => Number(item.id) === Number(payload.entity?.id));
    return success(payload, "save_interview", `已登记面试安排：${app.company || ""} - ${app.role || ""}，第 ${interview?.round || params.round || ""} 轮，${interview?.date || params.scheduledAt || ""}，联系人 ${interview?.contact || params.contact || "未提供"}，地点 ${interview?.location || params.location || "未提供"}。`);
  } catch (error) {
    return failure(error);
  }
}

async function createReminderHandler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal) return failure(new Error("请先登录后再登记提醒"));
  if (params.confirmed !== true) return preview("create_reminder", params);
  try {
    const dueAt = typeof params.dueAt === "string" && Number.isFinite(Date.parse(params.dueAt))
      ? new Date(params.dueAt).toISOString()
      : params.dueAt;
    const title = typeof params.title === "string" ? params.title.trim() : params.title;
    const requestHash = createHash("sha256").update([
      context.requestId || context.runId,
      "create_reminder",
      String(params.id),
      String(dueAt),
      String(title),
    ].join("\u0000")).digest("hex");
    const requestId = `${context.runId}:r:${requestHash.slice(0, 28)}`;
    const payload = await mutateApplicationEntity(context.principal.userId, {
      ...params,
      action: "create_reminder",
      dueAt,
      title,
      requestId,
      source: "agent_chat",
    }) as EntityPayload;
    if (!payload.success) return failure(new Error(payload.error || "登记提醒失败"));
    const app = payload.data || {};
    const expectedCount = requestedReminderCount(String(context.taskContract?.target || "")) || 1;
    const requestPrefix = `${context.runId}:r:`;
    const runReminderCount = app.reminders?.filter((reminder) => reminder.requestId?.startsWith(requestPrefix)).length || 0;
    const verifiedPayload: EntityPayload = {
      ...payload,
      plan: typeof params.plan === "string" ? params.plan : undefined,
      requestedReminderCount: expectedCount,
      runReminderCount,
      allRequestedRemindersPersisted: runReminderCount >= expectedCount,
    };
    return success(verifiedPayload, "create_reminder", `已登记提醒：${app.company || ""} - ${app.role || ""}，${dueAt}，${title}。该提醒仅作为持久化待办，系统不会自动发送通知。`);
  } catch (error) {
    return failure(error);
  }
}

export const saveInterviewTool: ToolDefinition = {
  name: "save_interview",
  description: "登记某条投递记录的面试轮次、时间、联系人和地点。首次调用先返回字段预览并等待用户确认；用户确认后以 confirmed=true 写入并返回持久化读回。必须使用明确申请 ID；时间必须带时区。",
  matchHints: ["登记面试", "记录面试日程", "保存首轮面试", "添加面试安排"],
  parameters: {
    id: { type: "number", required: true, description: "投递记录 ID" },
    round: { type: "number", required: true, description: "面试轮次" },
    scheduledAt: { type: "string", required: true, description: "面试时间，必须包含时区" },
    totalRounds: { type: "number", required: false, description: "总轮次" },
    contact: { type: "string", required: false, description: "联系人" },
    location: { type: "string", required: false, description: "面试方式或地点" },
    notes: { type: "string", required: false, description: "面试通知原文或备注" },
    confirmed: { type: "boolean", required: false, description: "用户已审阅预览字段后传 true；首次调用省略或传 false" },
  },
  category: "action",
  handler: saveInterviewHandler,
  outcome: { waitsForUser: waitsForPreview, terminalResponse: (result) => result.llmSummary },
  formatResult: (result) => result.success ? String(result.llmSummary || "面试安排已登记") : `登记面试失败: ${result.error || "未知错误"}`,
};

export const createReminderTool: ToolDefinition = {
  name: "create_reminder",
  description: "为某条投递记录登记未来提醒待办和可选跟进计划。首次调用先返回时间/计划预览并等待用户确认；确认后以 confirmed=true 写入并返回持久化读回。仅登记待办，不代表自动通知或发送消息。",
  matchHints: ["创建提醒", "添加跟进提醒", "设置面试提醒", "登记跟进计划"],
  parameters: {
    id: { type: "number", required: true, description: "投递记录 ID" },
    dueAt: { type: "string", required: true, description: "提醒时间，必须晚于当前时间并包含时区" },
    title: { type: "string", required: true, description: "提醒内容" },
    plan: { type: "string", required: false, description: "用户要求跟进计划时必须提供，写入 reminder_created 事件 metadata" },
    confirmed: { type: "boolean", required: false, description: "用户已审阅预览时间/计划后传 true；首次调用省略或传 false" },
  },
  category: "action",
  handler: createReminderHandler,
  outcome: { waitsForUser: waitsForPreview, terminalResponse: (result) => result.llmSummary },
  formatResult: (result) => result.success ? String(result.llmSummary || "提醒已登记") : `登记提醒失败: ${result.error || "未知错误"}`,
};
