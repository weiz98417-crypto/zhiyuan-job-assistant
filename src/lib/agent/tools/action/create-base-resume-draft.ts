import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import {
  BaseResumeDraftInputError,
  createBaseResumeDraftForAgent,
} from "@/lib/server/base-resume-draft-service";

async function handler(_params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) return {
    success: false, data: null, error: "基础简历草稿须由 Worker 使用当前会话执行",
    errorCategory: "policy_denied", recoverable: false,
  };
  try {
    const data = await createBaseResumeDraftForAgent(context.principal, {
      conversationId: context.conversationId ?? null,
      requestKey: context.requestId || `${context.runId}:base_cv`,
      signal: context.signal,
    });
    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `已生成可恢复的基础简历草稿 artifactId=${data.artifactId}，共 ${data.draftIds.length} 个板块；草稿未应用到正式简历，等待用户审阅。`,
      uiPayload: { type: "resume_draft", ...data },
      rawData: data,
    };
  } catch (error) {
    const needsInput = error instanceof BaseResumeDraftInputError;
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : "基础简历草稿生成失败",
      errorCategory: needsInput ? "need_user_input" : "transient",
      recoverable: !needsInput,
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `基础简历草稿生成失败: ${result.error}`;
  const data = result.data as { artifactId?: string; draftIds?: string[] } | null;
  return data?.artifactId ? `基础简历草稿已生成：${data.artifactId}（${data.draftIds?.length || 0} 个板块）` : "基础简历草稿已生成";
}

export const createBaseResumeDraft: ToolDefinition = {
  name: "create_base_resume_draft",
  description: "从已确认的画像字段和本会话联系方式生成第一份通用基础简历草稿，不需要 JD；只创建可恢复草稿，不覆盖正式简历，不自动应用。",
  parameters: {},
  category: "action",
  handler,
  formatResult,
  toolCtxCap: 4_000,
};
