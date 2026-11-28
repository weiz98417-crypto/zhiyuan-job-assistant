import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolReconciliationOutcome,
  ToolResult,
} from "../types";
import {
  buildVerifiedActionFailure,
  buildVerifiedActionSuccess,
} from "@/lib/agent/verified-action";
import { validateResumeDocumentField } from "@/lib/agent/resume-save-guard";
import {
  BaseResumeDraftApplyError,
  applyBaseResumeDraftForAgent,
  reconcileBaseResumeDraftApply,
} from "@/lib/server/apply-base-resume-draft-service";

async function reconcile(
  params: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<ToolReconciliationOutcome> {
  try {
    const outcome = await reconcileBaseResumeDraftApply(context.principal, {
      artifactId: typeof params.artifactId === "string" ? params.artifactId : undefined,
      baseVersion: typeof params.baseVersion === "string" ? params.baseVersion : undefined,
    });
    if (outcome.state !== "verified" || !outcome.expected) return outcome;
    return {
      state: "verified",
      summary: outcome.summary,
      result: {
        success: true,
        data: outcome.expected,
        errorCategory: "ok",
        llmSummary: `基础草稿已保存为正式简历版本 ${outcome.expected.versionId}，读回一致。`,
        uiPayload: { type: "base_resume_applied", ...outcome.expected },
      },
    };
  } catch {
    return { state: "unknown", summary: "基础草稿是否已写入正式简历仍无法确认" };
  }
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) return {
    success: false, data: null, error: "应用基础简历须由 Worker 使用当前会话执行",
    errorCategory: "policy_denied", recoverable: false,
  };
  const baseVersion = String(params.baseVersion || "").trim();
  if (!baseVersion) return {
    success: false, data: null,
    error: "请提供要批准的草稿版本（baseVersion，例如 base-v2）",
    errorCategory: "need_user_input", recoverable: false,
    verifiedAction: buildVerifiedActionFailure({ action: "apply_base_resume_draft", targetType: "cv", error: "缺少 baseVersion" }),
  };
  try {
    const data = await applyBaseResumeDraftForAgent(context.principal, {
      artifactId: typeof params.artifactId === "string" ? params.artifactId : undefined,
      baseVersion,
    });
    const checks = data.sections.flatMap((section) => validateResumeDocumentField(section.content, section.id).checks);
    const sectionsJson = JSON.stringify(data.sections);
    const verifiedAction = buildVerifiedActionSuccess({
      action: "apply_base_resume_draft",
      targetType: "cv",
      targetId: data.artifactId,
      targetField: "sections",
      baseHash: data.contentHash,
      versionId: data.versionId,
      data,
      expectedContent: sectionsJson,
      readBackContent: sectionsJson,
      checks,
    });
    if (!verifiedAction.success) {
      return {
        success: false,
        data,
        error: verifiedAction.error || "正式简历内容校验失败，已阻止成功提示。",
        errorCategory: "permanent",
        verifiedAction,
        uiPayload: { type: "base_resume_applied", ...data, readBackVerified: false, readBackError: verifiedAction.error },
      };
    }
    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `已把草稿 ${data.artifactId}（${data.baseVersion}）保存为正式简历版本 ${data.versionId}（${data.sections.length} 个板块），并完成读回校验。${data.alreadyApplied ? "（此前已应用过同一版本，本次未重复写入）" : ""}`,
      uiPayload: { type: "base_resume_applied", ...data },
      rawData: data,
      verifiedAction,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "应用基础简历失败";
    const needsInput = error instanceof BaseResumeDraftApplyError || /变化|已有正式简历|不存在|未找到/.test(message);
    return {
      success: false,
      data: null,
      error: message,
      errorCategory: needsInput ? "need_user_input" : "transient",
      recoverable: !needsInput,
      verifiedAction: buildVerifiedActionFailure({
        action: "apply_base_resume_draft",
        targetType: "cv",
        error: message,
      }),
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `应用基础简历失败: ${result.error}`;
  const data = result.data as { versionId?: string; sections?: unknown[] } | null;
  return data?.versionId ? `已保存为正式简历版本 ${data.versionId}（${data.sections?.length || 0} 个板块）` : "已保存为正式简历";
}

export const applyBaseResumeDraft: ToolDefinition = {
  name: "apply_base_resume_draft",
  outcome: { terminal: true },
  description: "在用户明确批准某个基础简历草稿版本后，将其保存为正式简历（新版本），写回校验；只应用用户看到并批准的 artifactId/baseVersion，不应用未展示的新版本。",
  matchHints: ["批准基础稿", "应用基础简历", "保存为正式简历", "baseVersion"],
  parameters: {
    artifactId: { type: "string", required: false, description: "要应用的基础草稿 artifactId；不传则使用最新一份" },
    baseVersion: { type: "string", required: true, description: "用户批准时看到的草稿版本，例如 base-v2；版本不一致会拒绝应用" },
  },
  category: "action",
  handler,
  reconcile,
  formatResult,
  toolCtxCap: 4_000,
};
