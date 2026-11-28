import { applyOfferCorrectionForUser, previewOfferCorrectionForUser, type OfferCorrectionInput } from "@/lib/server/offer-correction-service";
import { OfferTermsInputError } from "@/lib/offer-conditions";
import type { ToolDefinition, ToolExecutionContext, ToolParameter, ToolResult } from "../types";

const parameters: Record<string, ToolParameter> = {
  offerId: { type: "number", required: true, description: "要更正的已保存 Offer ID。" },
  sourceLabel: { type: "string", required: true, description: "更正来源版本，例如 A-CORRECTION-v2；必须高于当前版本。" },
  sourceText: { type: "string", required: true, description: "用户提供的合成更正原文，用于保留来源和 hash。" },
  probationPayRate: { type: "number", required: false, description: "更正后的试用期薪资百分数，例如100。" },
  monthlySalary: { type: "number", required: false, description: "更正后的税前基本月薪，单位 K；不提供时保持现值。" },
};

async function previewHandler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal) return { success: false, data: null, error: "缺少用户身份", errorCategory: "policy_denied" };
  try {
    const preview = await previewOfferCorrectionForUser(context.principal, params as OfferCorrectionInput);
    return {
      success: true,
      data: preview,
      rawData: preview,
      errorCategory: "ok",
      llmSummary: `Offer #${preview.offerId} 更正预览：${preview.previousVersion} → ${proposedVersionLabel(preview)}。首12个月固定 ${preview.current.firstYearFixedK}K → ${preview.proposed.firstYearFixedK}K；常态固定 ${preview.current.guaranteedAnnualK}K → ${preview.proposed.guaranteedAnnualK}K。旧报告 #${preview.staleReportId ?? "无"} 将在应用后标陈旧。`,
      uiPayload: {
        type: "offer_correction_preview",
        offerId: preview.offerId,
        applicationId: preview.applicationId,
        company: preview.company,
        role: preview.role,
        previousVersion: preview.previousVersion,
        proposedVersion: preview.proposedVersion,
        sourceLabel: preview.sourceLabel,
        sourceHash: preview.sourceHash,
        previewHash: preview.previewHash,
        changes: preview.changes,
        current: preview.current,
        proposed: preview.proposed,
        staleReportId: preview.staleReportId,
        readBackVerified: false,
      },
    };
  } catch (error) {
    if (error instanceof OfferTermsInputError) return { success: false, data: null, error: error.message, errorCategory: "need_user_input", recoverable: false };
    throw error;
  }
}

async function applyHandler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal) return { success: false, data: null, error: "缺少用户身份", errorCategory: "policy_denied" };
  try {
    const applied = await applyOfferCorrectionForUser(context.principal, params as OfferCorrectionInput, context);
    return {
      success: true,
      data: applied,
      rawData: applied,
      errorCategory: "ok",
      llmSummary: `Offer #${applied.offerId} 已从 ${applied.previousVersion} 更正为 ${applied.proposedVersion}，读回校验通过；v1原文与更正来源已保留，旧报告 #${applied.staleReportId ?? "无"} 已不再是最新报告。`,
      uiPayload: {
        type: "offer_correction_applied",
        offerId: applied.offerId,
        applicationId: applied.applicationId,
        company: applied.company,
        role: applied.role,
        previousVersion: applied.previousVersion,
        proposedVersion: applied.proposedVersion,
        sourceLabel: applied.sourceLabel,
        sourceHash: applied.sourceHash,
        changes: applied.changes,
        current: applied.current,
        proposed: applied.proposed,
        staleReportId: applied.staleReportId,
        readBackVerified: true,
      },
    };
  } catch (error) {
    if (error instanceof OfferTermsInputError) return { success: false, data: null, error: error.message, errorCategory: "need_user_input", recoverable: false };
    return { success: false, data: null, error: error instanceof Error ? error.message : "Offer 更正失败", errorCategory: "transient", recoverable: true };
  }
}

function proposedVersionLabel(preview: { changes: Array<{ label: string; to: number }> }): string {
  return preview.changes.map((change) => `${change.label}=${change.to}`).join("、");
}

export const previewOfferCorrection: ToolDefinition = {
  name: "preview_offer_correction",
  description: "只读预览已保存 Offer 的局部更正，展示新旧字段、版本、来源 hash 与现金影响；不得写入。",
  matchHints: ["更正offer", "offer更正", "预览offer修改"],
  parameters,
  category: "query",
  toolCtxCap: 4_000,
  handler: previewHandler,
  formatResult: (result) => result.llmSummary || (result.success ? "更正预览已生成" : `更正预览失败：${result.error}`),
};

export const applyOfferCorrection: ToolDefinition = {
  name: "apply_offer_correction",
  description: "用户明确确认 preview_offer_correction 的精确 previewHash 后，应用局部更正、保留历史版本与来源、将旧报告标陈旧并读回。",
  matchHints: ["确认更正offer", "应用offer更正"],
  parameters: {
    ...parameters,
    previewHash: { type: "string", required: true, description: "最近一次更正预览返回的 previewHash。" },
    confirmed: { type: "boolean", required: true, description: "用户已审阅并明确确认时必须为 true。" },
  },
  category: "action",
  toolCtxCap: 4_000,
  handler: applyHandler,
  formatResult: (result) => result.llmSummary || (result.success ? "Offer 更正已应用" : `Offer 更正失败：${result.error}`),
};
