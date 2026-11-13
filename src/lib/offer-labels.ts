import type { Offer } from "@/types";

/** 票32 F13：Offer 详情不直显原始枚举；缺值统一为「未明确」。 */
export const OFFER_EMPLOYMENT_FORM_LABELS: Record<NonNullable<Offer["employmentForm"]>, string> = {
  direct_hire: "正式直聘",
  dispatch: "劳务派遣",
  outsourcing: "外包",
  intern: "实习",
  contractor: "合同工/独立顾问",
  unknown: "未明确",
};

export const OFFER_OVERTIME_POLICY_LABELS: Record<NonNullable<Offer["overtimePolicy"]>, string> = {
  none: "基本不加班",
  occasional: "偶尔加班",
  common: "经常加班",
  intense: "高强度加班",
  unknown: "未明确",
};

export const OFFER_BONUS_GUARANTEE_LABELS: Record<NonNullable<Offer["bonusGuarantee"]>, string> = {
  guaranteed: "有保底",
  partial: "部分保底",
  uncertain: "不确定",
  none: "无保底",
  unknown: "未明确",
};

export function offerEmploymentFormLabel(value?: Offer["employmentForm"]): string {
  return (value && OFFER_EMPLOYMENT_FORM_LABELS[value]) || "未明确";
}

export function offerOvertimePolicyLabel(value?: Offer["overtimePolicy"]): string {
  return (value && OFFER_OVERTIME_POLICY_LABELS[value]) || "未明确";
}

export function offerBonusGuaranteeLabel(value?: Offer["bonusGuarantee"]): string {
  return (value && OFFER_BONUS_GUARANTEE_LABELS[value]) || "未明确";
}
