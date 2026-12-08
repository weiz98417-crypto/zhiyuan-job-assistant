import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";
import { inspectDocumentImages } from "@/lib/server-image-intake";
import { fetchJDTextFromUrl } from "@/lib/server/durable-jd-evaluation";
import { SaveJdInputError, saveJdForUser, type SaveJdResult } from "@/lib/server/jd-save-service";

function normalizeHttpUrl(value: unknown): string | undefined {
  const raw = String(value || "").trim();
  return /^https?:\/\//i.test(raw) ? raw : undefined;
}

async function resolveJdText(principal: ExecutionPrincipal, params: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; sourceUrl?: string }> {
  const text = String(params.jd_text || params.text || "").trim();
  const validUrl = normalizeHttpUrl(params.source_url) || normalizeHttpUrl(params.jd_url);
  if (text) return { text, sourceUrl: validUrl };
  if (validUrl) return { text: await fetchJDTextFromUrl(validUrl, signal), sourceUrl: validUrl };
  const images = Array.isArray(params.images) ? params.images.filter((item): item is string => typeof item === "string").slice(0, 5) : [];
  if (images.length > 0) {
    const intake = await inspectDocumentImages(images, { preferredDocumentType: "jd", signal });
    const structured = intake.structured && typeof intake.structured === "object" ? intake.structured as Record<string, unknown> : {};
    return { text: String(structured.body || intake.extractedText || "").trim() };
  }
  const latest = (await getAgentReadService().listJds(principal))[0];
  return { text: String(latest?.body || "").trim(), sourceUrl: latest?.sourceUrl || undefined };
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) {
    return { success: false, data: null, error: "JD 入库需要服务端任务审批，请通过 Agent 对话或 JD 管理页保存。", errorCategory: "policy_denied", recoverable: false };
  }
  try {
    const resolved = await resolveJdText(context.principal, params, context.signal);
    if (resolved.text.trim().length < 50) {
      return {
        success: false,
        data: null,
        error: "缺少可保存的 JD 正文。请粘贴 JD 文字、提供公开链接或上传清晰截图。",
        errorCategory: "need_user_input",
        recoverable: false,
        llmSummary: "请向用户要 JD 正文/链接/截图；只保存不评估，不生成报告。",
      };
    }
    const saved = await saveJdForUser(context.principal, {
      jdText: resolved.text,
      company: typeof params.company === "string" ? params.company : undefined,
      role: typeof params.role === "string" ? params.role : undefined,
      sourceUrl: resolved.sourceUrl,
      sourceType: resolved.sourceUrl ? "url" : "paste",
    });
    return {
      success: true,
      data: saved,
      errorCategory: "ok",
      llmSummary: `已${saved.created ? "保存" : "确认"} JD 到 JD 库：${saved.company || "公司未识别"} - ${saved.role || "岗位未识别"}（JD #${saved.jdId}），已读回校验；本次未生成评估报告。`,
      uiPayload: { type: "jd_saved", ...saved },
      rawData: saved,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "JD 保存失败";
    const needsInput = error instanceof SaveJdInputError;
    return { success: false, data: null, error: message, errorCategory: needsInput ? "need_user_input" : "transient", recoverable: !needsInput };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `保存 JD 失败: ${result.error}`;
  const data = result.data as SaveJdResult | null;
  if (!data) return "JD 已保存";
  return `已保存 JD #${data.jdId}：${data.company || "公司未识别"} - ${data.role || "岗位未识别"}（${data.bodyLength} 字），已读回校验，未生成评估报告。`;
}

export const saveJdTool: ToolDefinition = {
  name: "save_jd",
  description: "只把 JD 正文保存到 JD 库，不生成评估报告。用户明确说“只保存/不评估”时使用；需要至少 50 字正文。",
  matchHints: ["只保存这个JD", "把JD存到库", "JD入库", "先不评估，保存JD"],
  parameters: {
    jd_text: { type: "string", required: false, description: "完整 JD 正文；用户已在本轮粘贴时填写" },
    jd_url: { type: "string", required: false, description: "公开 JD 链接（仅 http/https）" },
    company: { type: "string", required: false, description: "公司名称；未提供时从正文提取" },
    role: { type: "string", required: false, description: "岗位名称；未提供时从正文提取" },
    source_url: { type: "string", required: false, description: "JD 来源链接" },
    images: { type: "array", required: false, description: "JD 截图 data URI；仅 Agent 确认链内部使用" },
  },
  category: "action",
  outcome: { terminal: true },
  handler,
  formatResult,
};
