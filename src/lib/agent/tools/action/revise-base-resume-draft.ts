import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import {
  BaseResumeDraftRevisionError,
  renderSectionDiff,
  reviseBaseResumeDraftForAgent,
} from "@/lib/server/revise-base-resume-draft-service";

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) return {
    success: false, data: null, error: "基础简历草稿修订须由 Worker 使用当前会话执行",
    errorCategory: "policy_denied", recoverable: false,
  };
  const sectionId = String(params.sectionId || "");
  const findText = String(params.findText || "");
  const replaceText = String(params.replaceText || "");
  if (!sectionId || !findText.trim()) return {
    success: false, data: null,
    error: "请提供要修订的板块（sectionId）和草稿中要替换的原句（findText，需逐字一致）",
    errorCategory: "need_user_input", recoverable: false,
  };
  try {
    const data = await reviseBaseResumeDraftForAgent(context.principal, {
      artifactId: typeof params.artifactId === "string" ? params.artifactId : undefined,
      sectionId,
      findText,
      replaceText,
      instruction: typeof params.instruction === "string" ? params.instruction : undefined,
    });
    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `已生成基础简历草稿新版本 artifactId=${data.artifactId}（上一版 ${data.previousArtifactId}，版本 ${data.previousBaseVersion}→${data.baseVersion}）。只改动了「${data.sectionId}」板块，其余板块逐字保留；正式简历未变化。\n\n修改 diff（- 原文 / + 新文）：\n${renderSectionDiff(data.diff)}`,
      uiPayload: { type: "resume_draft", artifactId: data.artifactId, version: data.baseVersion, readBackVerified: true },
      rawData: data,
    };
  } catch (error) {
    const needsInput = error instanceof BaseResumeDraftRevisionError;
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : "基础简历草稿修订失败",
      errorCategory: needsInput ? "need_user_input" : "transient",
      recoverable: !needsInput,
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `基础简历草稿修订失败: ${result.error}`;
  const data = result.data as { artifactId?: string; sectionId?: string } | null;
  return data?.artifactId ? `基础简历草稿新版本已生成：${data.artifactId}（修订 ${data.sectionId}）` : "基础简历草稿修订已生成";
}

export const reviseBaseResumeDraft: ToolDefinition = {
  name: "revise_base_resume_draft",
  description: "对已保存的基础简历草稿做局部精确修订：用 findText 定位草稿中的原句并替换为 replaceText，其余内容逐字保留，生成带 diff 的新草稿版本（base-vN），不修改正式简历、不自动应用。",
  matchHints: ["基础稿", "基础草稿", "修改草稿", "diff", "局部修订"],
  parameters: {
    artifactId: { type: "string", required: false, description: "源草稿 artifactId；不传则读取最新一份基础简历草稿" },
    sectionId: { type: "string", required: true, description: "要修订的板块：summary/education/experience/projects/skills" },
    findText: { type: "string", required: true, description: "草稿中要替换的原句，必须与草稿逐字一致且在板块中只出现一次" },
    replaceText: { type: "string", required: true, description: "替换后的句子（可含换行；不是修改指令、不是 diff 文本）" },
    instruction: { type: "string", required: false, description: "用户对此次修订的原始要求摘要，写入草稿审计记录" },
  },
  category: "action",
  handler,
  formatResult,
  toolCtxCap: 12_000,
  outcome: {
    followup: "【把 diff 完整展示给用户（- 原文 / + 新文），说明其余板块未改动、正式简历未变化、尚未应用；不要调用任何应用/提案工具。】",
  },
};
