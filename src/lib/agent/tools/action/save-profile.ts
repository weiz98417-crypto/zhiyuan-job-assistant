/**
 * save_profile：保存用户已审阅的定位草稿。
 *
 * 该工具声明 requiresUserConfirmation，运行时先打开 run gate；用户批准后
 * 才会用同一 draftHash 执行本 handler。拒绝则零写入。
 */
import type { ToolDefinition, ToolResult, ToolExecutionContext } from "../types";
import { commitPositioning, ProfileFactError } from "@/lib/server/profile-fact-service";

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.conversationId) {
    return { success: false, data: null, error: "请提供当前定位来源会话", errorCategory: "need_user_input", recoverable: true };
  }
  const draftHash = String(params.draftHash || "").trim();
  if (!draftHash) {
    return {
      success: false, data: null,
      error: "缺少待保存的定位草稿 draftHash，请先调用 preview_positioning",
      errorCategory: "need_user_input", recoverable: true,
    };
  }
  try {
    const result = await commitPositioning(context.principal, { conversationId: context.conversationId, draftHash });
    const summary = `定位已保存并读回：${result.role}（来源 ${result.preview.factIds.length} 条）。`;
    return {
      success: true,
      data: {
        done: true,
        readBackVerified: true,
        role: result.role,
        draftHash,
        factIds: result.factIds,
        summary,
      },
      llmSummary: summary,
      uiPayload: {
        type: "positioning_saved",
        readBackVerified: true,
        role: result.role,
        draftHash,
        summary: result.preview.summary,
        targetRoles: result.preview.targetRoles,
        factIds: result.preview.factIds,
      },
    };
  } catch (error) {
    const profileError = error instanceof ProfileFactError ? error : null;
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : String(error),
      errorCategory: profileError?.category || "permanent",
      recoverable: profileError?.category === "need_user_input",
    };
  }
}

export const saveProfile: ToolDefinition = {
  name: "save_profile",
  description: "保存用户已审阅的定位草稿（需要 draftHash）。运行时先弹出确认卡，用户批准后写入画像并独立读回；未经批准不得调用或重复调用。",
  parameters: {
    draftHash: { type: "string", required: true, description: "preview_positioning 返回的 draftHash，必须原样传入。" },
  },
  category: "action",
  handler,
  formatResult: (result: ToolResult) => result.success
    ? String((result.data as { summary?: string } | null)?.summary || "定位已保存并读回。")
    : `保存定位失败: ${result.error}`,
};
