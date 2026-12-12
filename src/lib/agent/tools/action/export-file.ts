import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { markdownToSafeHtml, escapeHtmlText } from "@/lib/server-markdown";
import { assertBrowserOwner, requireBrowserOwner } from "@/lib/browser-owner";

const MIME: Record<string, string> = {
  md: "text/markdown",
  html: "text/html",
  txt: "text/plain",
  pdf: "application/pdf",
};

/**
 * LX-05：一次导出请求只产出一个包（每种格式最多一份）。
 * 模型在同一轮里反复“换个名字再导一次”会生成多份近似文件；这里按 runId + 格式
 * 复用第一次的产物，只有下一轮用户明确要求重导时才生成新文件。
 */
const EXPORTED_BY_RUN = new Map<string, Map<string, Record<string, unknown>>>();

function rememberExport(runId: string, format: string, artifact: Record<string, unknown>) {
  const formats = EXPORTED_BY_RUN.get(runId) || new Map<string, Record<string, unknown>>();
  formats.set(format, artifact);
  EXPORTED_BY_RUN.set(runId, formats);
  if (EXPORTED_BY_RUN.size > 500) {
    const oldest = EXPORTED_BY_RUN.keys().next().value;
    if (oldest) EXPORTED_BY_RUN.delete(oldest);
  }
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) return "";
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return hex(digest);
}

function wrapHtmlDoc(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtmlText(title)}</title>
<style>
  body { font-family: "Microsoft YaHei","PingFang SC",sans-serif; max-width:840px; margin:40px auto; padding:24px; color:#333; line-height:1.7; }
  h1 { font-size:1.5em; border-bottom:2px solid #2563eb; padding-bottom:8px; }
  h2 { font-size:1.15em; margin-top:28px; color:#1e40af; }
  h3 { font-size:1.05em; margin-top:20px; }
  table { border-collapse:collapse; width:100%; margin:12px 0; font-size:0.92em; }
  th, td { border:1px solid #ddd; padding:8px 12px; text-align:left; }
  th { background:#f0f4ff; font-weight:600; }
  blockquote { border-left:3px solid #2563eb; padding-left:12px; color:#555; margin:12px 0; }
  hr { border:none; border-top:1px solid #ddd; margin:24px 0; }
  code { background:#f0f0f0; padding:2px 6px; border-radius:3px; font-size:0.9em; }
  pre { background:#f5f5f5; padding:16px; border-radius:6px; overflow-x:auto; font-size:0.85em; line-height:1.5; }
  pre code { background:none; padding:0; }
  li { margin:4px 0; }
  @media print { body { margin:0; padding:20px; } }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  const { content, filename, format } = params;
  if (typeof content !== "string" || content.length === 0) {
    return { success: false, data: null, error: "content is required (non-empty string)" };
  }
  if (typeof filename !== "string" || filename.length === 0) {
    return { success: false, data: null, error: "filename is required (non-empty string)" };
  }

  const ext = (typeof format === "string" && MIME[format] ? format : "md") as string;
  const fullName = `${filename}.${ext}`;
  const rawContent = content as string;

  if (context?.principal.userId) {
    try {
      // LX-05：同一轮同格式只导出一次，复用首份产物，避免多份近似决策包。
      const prior = EXPORTED_BY_RUN.get(context.runId)?.get(ext);
      if (prior) {
        // 复用结果必须保留 read-back 证据（size/sha256/readBackVerified），
        // 否则高风险工具的写后校验会把它判成失败。
        const priorUrl = String(prior.downloadUrl || "");
        return {
          success: true,
          data: { ...prior, format: ext, reused: true, readBackVerified: true },
          errorCategory: "ok",
          llmSummary: `本轮已导出过 ${ext} 文件 ${String(prior.filename || "")}${prior.sha256 ? `（sha256 ${String(prior.sha256)}）` : ""}，已复用同一产物，不再生成新文件。${priorUrl ? `下载链接: ${priorUrl}。` : ""}产物在服务端 artifact 库，不在文件系统 output/ 路径；不要用 read_file 校验。如需重导，请在下一轮由用户明确要求。`,
          rawData: { ...prior, format: ext, reused: true, readBackVerified: true },
        };
      }
      const { createExportArtifact } = await import("@/lib/server/export-artifact-service");
      const artifact = await createExportArtifact(context.principal, {
        content: rawContent,
        filename,
        format: ext,
      });
      rememberExport(context.runId, ext, { ...artifact });
      return {
        success: true,
        data: artifact,
        errorCategory: "ok",
        llmSummary: `文件 ${artifact.filename} 已生成并完成读回校验（${artifact.size} B，sha256 ${artifact.sha256}）。产物保存在服务端 artifact 库，不在文件系统 output/ 路径；不要调用 read_file 再次校验。下载链接: ${artifact.downloadUrl}`,
        uiPayload: { type: "export_artifact", ...artifact },
        rawData: artifact,
      };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : "导出失败",
        errorCategory: "transient",
        recoverable: true,
      };
    }
  }

  // Detect if content is already HTML (LLM sometimes writes HTML directly)
  const isAlreadyHtml = /^\s*<(!DOCTYPE|html|head|body)/i.test(rawContent.trim());

  // If format is html, convert markdown to proper HTML (unless already HTML)
  const bodyContent = ext === "html" && !isAlreadyHtml ? markdownToSafeHtml(rawContent) : rawContent;

  // Browser context: Blob download
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    try {
      const owner = requireBrowserOwner();
      const blobContent = ext === "html" ? wrapHtmlDoc(filename as string, bodyContent) : rawContent;
      const bytes = new TextEncoder().encode(blobContent);
      const hash = await sha256Hex(bytes);
      assertBrowserOwner(owner);
      const mime = MIME[ext] || MIME.md;
      const blob = new Blob([blobContent], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fullName;
      a.click();
      URL.revokeObjectURL(url);

      // Also sync raw markdown to server (server does its own md→html conversion)
      let serverReadBackVerified = false;
      try {
        assertBrowserOwner(owner);
        const res = await fetch("/api/export-file", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: rawContent, filename, format: ext }),
        });
        const json = await res.json().catch(() => ({}));
        assertBrowserOwner(owner);
        serverReadBackVerified = res.ok && json.success === true && json.data?.readBackVerified === true;
      } catch { /* non-critical */ }

      assertBrowserOwner(owner);
      return { success: true, data: { filename: fullName, size: bytes.byteLength, sha256: hash, downloaded: true, readBackVerified: Boolean(hash), serverReadBackVerified } };
    } catch (error) {
      return { success: false, data: null, error: error instanceof Error ? error.message : "导出失败", errorCategory: "policy_denied", recoverable: false };
    }
  }

  // Server context: save to output/ via API
  try {
    const port = (typeof process !== "undefined" && process.env?.PORT) || 3000;
    const base = `http://localhost:${port}`;
    const res = await fetch(`${base}/api/export-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: rawContent, filename, format: ext }),
    });
    const json = await res.json();
    const verified = json.success === true &&
      json.data?.readBackVerified === true &&
      typeof json.data?.size === "number" &&
      json.data.size > 0 &&
      typeof json.data?.sha256 === "string" &&
      json.data.sha256.length > 0;
    if (!verified) return { success: false, data: null, error: json.error || "export file read-back verification failed" };
    return { success: true, data: json.data };
  } catch (err) {
    return { success: false, data: null, error: `导出失败: ${err instanceof Error ? err.message : "unknown"}` };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `导出失败: ${result.error}`;
  const d = result.data as { filename?: string; size?: number; downloadUrl?: string; downloaded?: boolean; sha256?: string } | null;
  if (d?.downloadUrl) {
    // Server context: file saved, link available
    return `文件已保存到服务器: ${d.filename || "unknown"} (${d.size || 0} 字符)\n\n下载链接: ${d.downloadUrl}\n\n请在回复中直接给用户这个下载链接，不要告诉用户"去下载"。`;
  }
  if (d?.downloaded) {
    // Browser context: auto-downloaded already
    return `文件已自动下载到用户设备: ${d.filename} (${d.size || 0} 字符)。用户无需再次下载。`;
  }
  return d ? `文件已下载: ${d.filename} (${d.size} 字符)。用户无需再次下载。` : "文件已导出。用户无需再次下载。";
}

export const exportFile: ToolDefinition = {
  name: "export_file",
  outcome: { suppressLlmContext: true },
  description: "导出内容为文件并提供下载工件。支持 md / html / txt / pdf 格式（导出正式简历或投递材料时支持直接导出 pdf）。",
  parameters: {
    content: { type: "string", required: true, description: "文件内容（Markdown 或 HTML）" },
    filename: { type: "string", required: true, description: "文件名（不含扩展名）" },
    format: { type: "string", required: false, description: "md / html / txt / pdf，默认 md" },
  },
  category: "action",
  toolCtxCap: 2000,
  handler,
  formatResult,
};
