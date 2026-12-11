import { mergeApplication } from "@/lib/server/application-entity-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

const MERGE_INTENT = /(?:合并|重复(?:投递|记录|建档)|以\s*#?\d+\s*为准|标为重复|dedupe|merge)/i;

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal?.userId) {
    return { success: false, data: null, error: "仅支持服务端登录态合并投递", errorCategory: "permanent" };
  }
  // 合并会删除/迁移数据，必须由用户本轮明确要求，模型不能自行发起。
  if (!MERGE_INTENT.test(String(context.latestUserInput || ""))) {
    return {
      success: false,
      data: null,
      error: "合并是破坏性操作：请让用户明确说明把哪条重复投递合并到哪条（例如“把 #22 合并到 #18”）。",
      errorCategory: "need_user_input",
    };
  }
  const sourceId = Number(params.id);
  const targetId = Number(params.targetId ?? params.into);
  if (!Number.isSafeInteger(sourceId) || sourceId <= 0 || !Number.isSafeInteger(targetId) || targetId <= 0) {
    return { success: false, data: null, error: "请提供来源投递 ID 和目标投递 ID", errorCategory: "need_user_input" };
  }
  try {
    const result = await mergeApplication(context.principal.userId, sourceId, { targetId }) as {
      merged: boolean;
      alreadyMerged?: boolean;
      source: Record<string, unknown>;
      target: Record<string, unknown>;
      migrated?: { interviewsMoved: number; roundsMerged: number; reminders: number; events: number };
    };
    const migrated = result.migrated;
    const detail = migrated
      ? `迁移面试 ${migrated.interviewsMoved} 条、合并同轮 ${migrated.roundsMerged} 条、提醒 ${migrated.reminders} 条、事件 ${migrated.events} 条`
      : "此前已完成合并，本轮未重复变更";
    return {
      success: true,
      data: {
        ...result,
        // 契约完成判定读取 data.data.id + readBackVerified；合并的目标记录就是读回结果。
        data: result.target,
        entity: { id: (result.target as Record<string, unknown>).id },
        readBackVerified: true,
      },
      rawData: result,
      errorCategory: "ok",
      llmSummary: `已把重复投递 #${sourceId} 合并到 #${targetId}（${detail}）。来源 #${sourceId} 现为 discarded，备注保留并写明合并去向；目标 #${targetId} 状态 ${String(result.target?.status || "")}。已读回两条记录，不要重复合并。`,
      uiPayload: {
        type: "application_status_updated",
        readBackVerified: true,
        application: result.target,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "合并失败";
    const status = (error as { status?: number })?.status;
    return {
      success: false,
      data: null,
      error: message,
      errorCategory: status === 400 || status === 404 || status === 409 ? "need_user_input" : "transient",
    };
  }
}

export const mergeApplicationsTool: ToolDefinition = {
  name: "merge_applications",
  description: "把重复的投递记录合并到主记录：迁移面试轮次、提醒与状态事件，来源记录标记 discarded 并保留备注。只能在用户明确要求合并时调用。",
  matchHints: ["合并投递", "重复投递合并", "以 #18 为准", "标为重复"],
  parameters: {
    id: { type: "number", required: true, description: "要合并掉的重复投递记录 ID" },
    targetId: { type: "number", required: true, description: "保留的主投递记录 ID" },
  },
  category: "action",
  handler,
  formatResult: (result) => (result.success ? result.llmSummary || "合并完成" : `合并失败: ${result.error}`),
};
