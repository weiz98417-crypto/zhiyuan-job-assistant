import type { ToolExecutionContext, ToolResult } from "../types";
import { runProfileSop } from "@/lib/server/profile-sop-service";

export const GUIDE_ACTIONS = new Set(["reset"]);
export const ALL_PROFILE_SOP_ACTIONS = new Set([...GUIDE_ACTIONS, "complete"]);

export async function executeProfileSop(
  params: Record<string, unknown>,
  context: ToolExecutionContext | undefined,
  allowedActions: Set<string>,
): Promise<ToolResult> {
  if (!context) return {
    success: false, data: null, error: "定位引导与确认须由 Worker 使用当前会话执行",
    errorCategory: "policy_denied", recoverable: false,
  };
  const action = typeof params.action === "string" ? params.action : "start";
  if (!allowedActions.has(action)) {
    return {
      success: false, data: null,
      error: action === "complete"
        ? "保存画像请先 preview_positioning 生成草稿，再用 save_profile 保存。"
        : "guide_profile 只负责开始或重置定位；记录事实请用 save_profile_facts。",
      errorCategory: "policy_denied", recoverable: false,
    };
  }
  try {
    const data = await runProfileSop(context.principal, {
      action,
      answer: typeof params.answer === "string" ? params.answer : undefined,
      conversationId: context.conversationId,
    });
    return { success: true, data, errorCategory: "ok", rawData: data };
  } catch (error) {
    const message = error instanceof Error ? error.message : "画像 SOP 执行失败";
    const needsInput = /请提供|请明确|请先|来源证据|当前用户原文|Unknown action/.test(message);
    const denied = /不属于|来源不一致|来源会话不存在/.test(message);
    return {
      success: false, data: null, error: message,
      errorCategory: needsInput ? "need_user_input" : denied ? "policy_denied" : "permanent",
      recoverable: false,
    };
  }
}

export function formatProfileSopResult(result: ToolResult): string {
  if (!result.success) return `操作失败: ${result.error}`;
  const data = result.data as Record<string, unknown> | null;
  if (!data) return "操作完成";
  if (data.reset) return "定位引导已重新开始；原有画像未变更。";
  if (data.done) return `画像保存完成。${data.summary || ""}`;
  return String(data.prompt || "定位引导已开始。");
}

export const profileGuideOutcome = {
  waitsForUser: (result: ToolResult) => {
    const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {};
    return data.done !== true && typeof data.prompt === "string" && data.prompt.trim().length > 0;
  },
  waitResponse: (result: ToolResult) => {
    const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {};
    return typeof data.prompt === "string" ? data.prompt : undefined;
  },
};
