import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import {
  BaseResumeDraftReadError,
  readBaseResumeDraftForAgent,
} from "@/lib/server/read-base-resume-draft-service";

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) return {
    success: false, data: null, error: "基础简历草稿须由 Worker 使用当前会话执行",
    errorCategory: "policy_denied", recoverable: false,
  };
  try {
    const data = await readBaseResumeDraftForAgent(context.principal, {
      artifactId: typeof params.artifactId === "string" ? params.artifactId : undefined,
    });
    const body = data.drafts.map((draft) => `## ${draft.label}（${draft.sectionId}）
${draft.content}`).join("\n\n");
    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `基础简历草稿 artifactId=${data.artifactId}；baseVersion=${data.baseVersion || "未记录"}；baseHash=${data.baseHash || "未记录"}；共 ${data.drafts.length} 个板块。以下为草稿原文，请逐条引用板块原句做诊断：\n\n${body}`,
      uiPayload: { type: "resume_draft", artifactId: data.artifactId, version: data.baseVersion, hash: data.baseHash, readBackVerified: true },
      rawData: data,
    };
  } catch (error) {
    const needsInput = error instanceof BaseResumeDraftReadError;
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : "基础简历草稿读取失败",
      errorCategory: needsInput ? "need_user_input" : "transient",
      recoverable: !needsInput,
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `基础简历草稿读取失败: ${result.error}`;
  const data = result.data as { artifactId?: string; drafts?: unknown[] } | null;
  return data?.artifactId ? `已读取基础简历草稿 ${data.artifactId}（${data.drafts?.length || 0} 个板块）` : "已读取基础简历草稿";
}

export const readBaseResumeDraft: ToolDefinition = {
  name: "read_base_resume_draft",
  outcome: {
    followup: "【不要说明读取过程，直接基于草稿原文完成诊断；引用具体段落时标明板块名称。不要调用任何写入工具。】",
  },
  description: "读取用户已保存的基础简历草稿（默认最新一份），返回 artifactId、baseVersion 与各板块原文。诊断基础稿、引用板块原句时使用；只读，不修改正式简历。",
  matchHints: ["基础稿", "基础草稿", "基础简历", "草稿诊断", "base draft"],
  parameters: {
    artifactId: { type: "string", required: false, description: "草稿 artifactId；不传则读取该用户最新一份基础简历草稿" },
  },
  category: "query",
  handler,
  formatResult,
  toolCtxCap: 12_000,
};
