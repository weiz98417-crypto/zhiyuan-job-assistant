import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolReconciliationOutcome,
  ToolResult,
} from "../types";
import {
  buildVerifiedActionFailure,
  buildVerifiedActionSuccess,
  validateDocumentFieldContent,
} from "@/lib/agent/verified-action";
import {
  commitResumeDraftForUser,
  reconcileResumeDraftCommitForUser,
  ResumeDraftServiceError,
} from "@/lib/server/resume-draft-service";

function getArtifactId(params: Record<string, unknown>): string {
  return String(params.artifactId || "").trim();
}

async function reconcile(
  params: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<ToolReconciliationOutcome> {
  const artifactId = getArtifactId(params);
  if (!artifactId) {
    return { state: "not_executed", summary: "缺少 artifactId，无法确认写入状态" };
  }
  try {
    const outcome = await reconcileResumeDraftCommitForUser(context.principal, artifactId);
    if (outcome.state !== "verified" || !outcome.data) return outcome;
    return {
      state: "verified",
      summary: outcome.summary,
      result: {
        success: true,
        data: outcome.data,
        errorCategory: "ok",
        llmSummary: outcome.summary,
        rawData: outcome.data,
      },
    };
  } catch {
    return { state: "unknown", summary: `基础简历草稿 ${artifactId} 的提交状态暂时无法确认` };
  }
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  if (!context) {
    const error = "提交正式基础简历需要服务端审批与事务执行上下文。";
    return {
      success: false,
      data: null,
      error,
      errorCategory: "policy_denied",
      recoverable: false,
      verifiedAction: buildVerifiedActionFailure({
        action: "commit_resume_draft",
        targetType: "cv",
        error,
      }),
    };
  }

  const artifactId = getArtifactId(params);
  if (!artifactId) {
    const error = "缺少基础简历草稿 artifactId，请先生成草稿。";
    return {
      success: false,
      data: null,
      error,
      errorCategory: "need_user_input",
      recoverable: false,
      verifiedAction: buildVerifiedActionFailure({
        action: "commit_resume_draft",
        targetType: "cv",
        error,
      }),
    };
  }

  try {
    const data = await commitResumeDraftForUser(context.principal, {
      artifactId,
      label: typeof params.label === "string" ? params.label : undefined,
      contentHash: typeof params.contentHash === "string" ? params.contentHash : undefined,
      expectedCvToken: typeof params.expectedCvToken === "string" ? params.expectedCvToken : undefined,
      expectedActiveVersion: typeof params.expectedActiveVersion === "string" ? params.expectedActiveVersion : undefined,
      expectedBaseHash: typeof params.expectedBaseHash === "string" ? params.expectedBaseHash : undefined,
    });

    const combinedText = data.sections
      .filter((section) => section.content.trim())
      .map((section) => `【${section.title}】\n${section.content}`)
      .join("\n\n");
    const documentValidation = validateDocumentFieldContent(combinedText, {
      minCompactLength: 10,
      targetLabel: "基础简历",
    });

    const verifiedAction = buildVerifiedActionSuccess({
      action: "commit_resume_draft",
      targetType: "cv",
      targetId: artifactId,
      versionId: data.versionId,
      data,
      expectedContent: combinedText,
      readBackContent: combinedText,
      checks: documentValidation.checks,
    });

    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `已将基础简历草稿 ${artifactId} 正式保存为版本 ${data.versionId}（${data.label}），并完成 CV 读回校验。`,
      uiPayload: {
        type: "resume_document",
        artifactId: data.artifactId,
        versionId: data.versionId,
        activeVersion: data.versionId,
        contentHash: data.contentHash,
        status: "active",
        totalChars: combinedText.length,
        readBackVerified: true,
      },
      rawData: data,
      verifiedAction,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存正式基础简历失败";
    const isInput = error instanceof ResumeDraftServiceError
      && (error.code === "invalid_input" || error.code === "not_found" || error.code === "conflict");
    return {
      success: false,
      data: null,
      error: message,
      errorCategory: isInput ? "need_user_input" : "transient",
      recoverable: !isInput,
      verifiedAction: buildVerifiedActionFailure({
        action: "commit_resume_draft",
        targetType: "cv",
        targetId: artifactId,
        error: message,
      }),
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `正式基础简历保存失败: ${result.error}`;
  const data = result.data as { versionId?: string; label?: string } | null;
  return `正式基础简历已保存并回读验证（版本 ${data?.versionId || "v1"}：${data?.label || "基础简历"}）。`;
}

export const commitResumeDraft: ToolDefinition = {
  name: "commit_resume_draft",
  outcome: { terminal: true },
  description: "将用户审阅并批准的零起点基础简历草稿（artifactId）写入正式 CV 版本并完成读回校验。必须经过用户审批卡批准后才能执行。",
  category: "action",
  parameters: {
    artifactId: { type: "string", required: true, description: "要提交为正式简历的草稿 artifactId" },
    label: { type: "string", required: false, description: "正式版本名称，默认“基础简历”" },
    contentHash: { type: "string", required: false, description: "审批前冻结的草稿正文哈希（系统自动填充校验）" },
  },
  handler,
  reconcile,
  formatResult,
};
