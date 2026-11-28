import { OfferTermsInputError } from "@/lib/offer-conditions";
import {
  previewOfferDecisionForUser,
  recordOfferDecisionForUser,
  type OfferDecisionInput,
} from "@/lib/server/offer-decision-service";
import type { ToolDefinition, ToolExecutionContext, ToolParameter, ToolResult } from "../types";

const parameters: Record<string, ToolParameter> = {
  offerId: { type: "number", required: true, description: "用户选择的已保存 Offer ID。" },
  choice: { type: "string", required: true, description: "决策语义，当前仅支持 select（选择意向，不代表接受 Offer）。" },
  reason: { type: "string", required: true, description: "用户本人的选择理由。" },
  pendingConditions: { type: "array", required: true, description: "仍需书面核实的条件列表。" },
};

async function previewHandler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal) return { success: false, data: null, error: "缺少用户身份", errorCategory: "policy_denied" };
  try {
    const preview = await previewOfferDecisionForUser(context.principal, params as OfferDecisionInput);
    return {
      success: true,
      data: preview,
      rawData: preview,
      errorCategory: "ok",
      llmSummary: `Offer 决策预览：选择 ${preview.company} ${preview.offerVersion}（报告 #${preview.offerReportId}），待核实 ${preview.pendingConditions.join("、")}。仅记录选择意向，未接受 Offer、未入职、未联系 HR。请让用户点击预览卡“确认记录此选择”，不要手输 previewHash。`,
      uiPayload: { type: "offer_decision_preview", ...preview },
    };
  } catch (error) {
    if (error instanceof OfferTermsInputError) return { success: false, data: null, error: error.message, errorCategory: "need_user_input", recoverable: false };
    throw error;
  }
}

async function recordHandler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal) return { success: false, data: null, error: "缺少用户身份", errorCategory: "policy_denied" };
  try {
    const recorded = await recordOfferDecisionForUser(context.principal, params as OfferDecisionInput, context);
    return {
      success: true,
      data: recorded,
      rawData: recorded,
      errorCategory: "ok",
      llmSummary: `已记录并读回 Offer 决策事件 #${recorded.eventId}：选择 ${recorded.company} ${recorded.offerVersion}，待核实 ${recorded.pendingConditions.join("、")}。申请状态仍为 ${recorded.applicationStatus}；未接受 Offer、未入职、未联系 HR。`,
      uiPayload: { type: "offer_decision_recorded", ...recorded },
    };
  } catch (error) {
    if (error instanceof OfferTermsInputError) return { success: false, data: null, error: error.message, errorCategory: "need_user_input", recoverable: false };
    return { success: false, data: null, error: error instanceof Error ? error.message : "Offer 决策记录失败", errorCategory: "transient", recoverable: true };
  }
}

export const previewOfferDecision: ToolDefinition = {
  name: "preview_offer_decision",
  description: "只读预览用户对某个 Offer 版本的选择意向、理由和未决条件；不得写入，也不得把意向说成已接受 Offer。",
  matchHints: ["记录选择", "选择A", "决定选A", "决策预览"],
  parameters,
  category: "query",
  toolCtxCap: 4_000,
  handler: previewHandler,
  formatResult: (result) => result.llmSummary || (result.success ? "Offer 决策预览已生成" : `Offer 决策预览失败：${result.error}`),
};

export const recordOfferDecision: ToolDefinition = {
  name: "record_offer_decision",
  description: "用户明确确认 preview_offer_decision 的精确 previewHash 后，仅记录一条选择意向事件并独立读回；不改变申请状态、不接受 Offer、不入职、不联系 HR。",
  matchHints: ["确认记录选择", "保存决策", "记录这个决定"],
  parameters: {
    ...parameters,
    previewHash: { type: "string", required: true, description: "最近一次决策预览返回的 previewHash。" },
    confirmed: { type: "boolean", required: true, description: "用户已审阅并明确确认时必须为 true。" },
  },
  category: "action",
  toolCtxCap: 4_000,
  handler: recordHandler,
  formatResult: (result) => result.llmSummary || (result.success ? "Offer 决策已记录" : `Offer 决策记录失败：${result.error}`),
};
