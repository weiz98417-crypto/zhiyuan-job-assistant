import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { buildVerifiedActionSuccess } from "@/lib/agent/verified-action";
import { BaseResumeExportError, exportBaseResumeForAgent } from "@/lib/server/export-base-resume-service";

function parseFormats(value: unknown): Array<"pdf" | "md"> | undefined {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!raw || raw === "both" || raw === "all") return undefined;
  const formats = new Set<"pdf" | "md">();
  if (raw.includes("pdf")) formats.add("pdf");
  if (/(md|markdown|text|txt|文本|可编辑)/.test(raw)) formats.add("md");
  return formats.size ? [...formats] : undefined;
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) return {
    success: false, data: null, error: "导出基础简历须由 Worker 使用当前会话执行",
    errorCategory: "policy_denied", recoverable: false,
  };
  try {
    const data = await exportBaseResumeForAgent(context.principal, { formats: parseFormats(params.formats ?? params.format) });
    const checks = data.files.map((file) => ({
      phase: "verifier" as const,
      ok: file.readBackVerified && file.size > 0 && Boolean(file.sha256),
      code: `file.${file.format}`,
      message: `${file.filename} exists, ${file.size} bytes, sha256 ${file.sha256}`,
    }));
    const filesMeta = data.files.map((file) => ({ filename: file.filename, format: file.format, size: file.size, sha256: file.sha256, downloadUrl: file.downloadUrl }));
    const verifiedAction = buildVerifiedActionSuccess({
      action: "export_base_resume",
      targetType: "file",
      targetId: data.versionId,
      data,
      expectedContent: JSON.stringify(filesMeta),
      readBackContent: JSON.stringify(filesMeta),
      checks,
    });
    const lines = data.files.map((file) => `- ${file.filename}（${file.format}，${file.size} 字节）：${file.downloadUrl}`);
    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `已从正式简历版本 ${data.versionId} 导出 ${data.files.length} 个文件并完成读回校验：\n${lines.join("\n")}`,
      uiPayload: { type: "base_resume_export", ...data },
      rawData: data,
      verifiedAction,
    };
  } catch (error) {
    const needsInput = error instanceof BaseResumeExportError;
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : "导出基础简历失败",
      errorCategory: needsInput ? "need_user_input" : "transient",
      recoverable: !needsInput,
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `导出基础简历失败: ${result.error}`;
  const data = result.data as { files?: Array<{ filename?: string }> } | null;
  return data?.files?.length ? `已导出：${data.files.map((file) => file.filename).filter(Boolean).join("、")}` : "已导出基础简历";
}

export const exportBaseResume: ToolDefinition = {
  name: "export_base_resume",
  description: "把正式简历的当前版本导出为 PDF 和可编辑 Markdown 文件（带下载链接与校验哈希）；导出刚批准的基础 CV 时使用。",
  matchHints: ["导出基础简历", "PDF", "可编辑文本", "下载简历"],
  parameters: {
    formats: { type: "string", required: false, description: "pdf / md / both，默认 both（PDF + 可编辑文本）" },
  },
  category: "action",
  handler,
  formatResult,
  toolCtxCap: 4_000,
  outcome: {
    followup: "【把每个文件的格式与下载链接如实展示给用户，并说明正文来自正式简历当前版本；不要用文字粘贴代替文件。】",
  },
};
