export function nullableOfferNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseProbationPayRate(text: string): number | null {
  const patterns = [
    /工资比例\s*从\s*\d{1,3}(?:\.\d+)?%\s*改为\s*(\d{1,3}(?:\.\d+)?)\s*%/i,
    /试用期\s*\/?\s*转正均\s*(\d{1,3}(?:\.\d+)?)\s*%/i,
    /试用期[^。；;\n]{0,40}?(\d{1,3}(?:\.\d+)?)\s*%/i,
  ];
  for (const pattern of patterns) {
    const value = Number(text.match(pattern)?.[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 100) return value;
  }
  return null;
}

export function nullableOfferBoolean(value: unknown): boolean | null {
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false") return false;
  return null;
}

export function offerSocialInsuranceFromText(text: string, explicitValue: unknown): boolean | null {
  const explicit = nullableOfferBoolean(explicitValue);
  if (explicit !== null) return explicit;
  if (/无社保|没有社保|不缴社保|不交社保|不缴纳社保|不提供五险一金/.test(text)) return false;
  if (/(?:未明确|未确认|不确定|未知)[^\n。；;]{0,15}(?:社保|五险一金)/.test(text)) return null;
  if (/缴纳(?:五险一金|社保)|提供五险一金|有社保/.test(text)) return true;
  return null;
}

export function offerBonusGuaranteeFromText(text: string): "guaranteed" | "uncertain" | "none" | "unknown" {
  const uncertainty = "(?:不(?:保证|保底|一定|是保证)|没(?:有)?(?:保证|保底)|无保证|未保证|非保证|视绩效|浮动|不确定)";
  const bonus = "(?:奖金|年终)";
  const clause = "[^\\n。；;]{0,30}";
  if (new RegExp(bonus + clause + uncertainty + "|" + uncertainty + clause + bonus).test(text)) return "uncertain";
  if (/(?:是否|能否|未(?:明确|确认|说明))[^\n。；;]{0,12}(?:保证|保底)|(?:保证|保底)[^\n。；;]{0,12}(?:未明确|未确认|待确认|未知)/.test(text)) return "unknown";
  if (/(?:奖金|年终)[^\n。；;]{0,30}(?:保证|保底)|(?:保证|保底)[^\n。；;]{0,30}(?:奖金|年终)/.test(text)) return "guaranteed";
  if (/(?:明确)?(?:无|没有|不发放|不提供)(?:额外)?(?:年终奖|年终(?!奖)|奖金)(?!(?:的)?(?:相关)?(?:信息|消息|说明|记录|条款))/.test(text)) return "none";
  return "unknown";
}

export function offerBonusRangeFromText(text: string): { min: number; max: number; unit: "months" | "cny" } | null {
  const match = text.match(/(?:奖金|年终奖?)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:到|至|[-–—~～])\s*(\d+(?:\.\d+)?)\s*(个月|月|万元|万|元|CNY|RMB|[kK])/i);
  if (!match) return null;
  const multiplier = /万/.test(match[3]) ? 10000 : /k/i.test(match[3]) ? 1000 : 1;
  const min = Number(match[1]) * multiplier;
  const max = Number(match[2]) * multiplier;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return null;
  return { min, max, unit: /月/.test(match[3]) ? "months" : "cny" };
}

export function normalizeOfferBonusUnit(value: unknown): "months" | "cny" | "unknown" {
  return value === "months" || value === "cny" ? value : "unknown";
}

export function parseOfferBonus(text: string, params: Record<string, unknown>) {
  const terms = text.replace(/(?:^|[\n，,])\s*(?:公司|岗位|职位|城市|company|role)\s*[:：][^\n，,。；;]*/gi, "");
  const clauses = terms.split(/[\n。；;]/).filter(clause => /奖金|年终/.test(clause));
  const source = clauses.join("；");
  const guarantee = offerBonusGuaranteeFromText(source);
  const amount = source.match(/(?:奖金|年终奖?)\s*[:：]?\s*(?:额外|固定|保证|保底|为|是|人民币|￥|¥)*\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(万元|万|元|CNY|RMB|[kK])(?!\w)/);
  const months = source.match(/(?:奖金|年终奖?)\s*[:：]?\s*(?:额外|固定|保证|保底|为|是)*\s*(\d+(?:\.\d+)?)\s*(?:个)?月/)
    || source.match(/(?:额外|固定|保证|保底|为|是)*\s*(\d+(?:\.\d+)?)\s*(?:个)?月\s*(?:奖金|年终奖?)/);
  const quantifiedBonuses = source.match(/(?:奖金|年终奖?)\s*[:：]?\s*(?:额外|固定|保证|保底|为|是|人民币|￥|¥)*\s*\d+(?:,\d{3})*(?:\.\d+)?\s*(?:万元|万|元|CNY|RMB|[kK]|(?:个)?月)/g) || [];
  if (quantifiedBonuses.length > 1) throw new OfferTermsInputError("检测到多笔奖金，请分别确认金额、单位、是否保证及是否已含发薪月数；确认后再计算，避免混用条件");
  if (guarantee === "none" && !amount && !months) return { annualBonus: 0, annualBonusUnit: "cny" as const, bonusGuarantee: guarantee, annualBonusIncludedInSalary: false };
  const knownUnit = amount ? "cny" : months ? "months" : text.trim() ? "unknown" : normalizeOfferBonusUnit(params.annualBonusUnit);
  const parsedAmount = amount ? Number(amount[1].replaceAll(",", "")) * (/万/.test(amount[2]) ? 10000 : /k/i.test(amount[2]) ? 1000 : 1) : months ? Number(months[1]) : text.trim() ? null : nullableOfferNumber(params.annualBonus);
  const explicitUnknown = !amount && !months && /(?:奖金|年终)[^\n。；;]{0,10}(?:未明确|未知|未说明|未确定|待定)/.test(source);
  return {
    annualBonus: explicitUnknown ? null : parsedAmount,
    annualBonusUnit: explicitUnknown ? "unknown" as const : knownUnit,
    annualBonusIncludedInSalary: text.trim() ? bonusIncludedInSalary(source) : params.annualBonusIncludedInSalary === true,
    bonusGuarantee: text.trim() ? guarantee : (params.bonusGuarantee || "unknown") as "guaranteed" | "partial" | "uncertain" | "none" | "unknown",
  };
}

function bonusIncludedInSalary(text: string): boolean {
  return text.split(/[\n，,。；;]/).some(clause => {
    if (/(?:不|未|没有|尚未|不一定)[^\n。；;]{0,6}(?:包含|含|计入)|是否|能否|未知|未确认|未明确/.test(clause)) return false;
    return /(?:包含|含|计入)(?:在)?\s*\d+(?:\.\d+)?\s*薪(?:内|中)?|\d+(?:\.\d+)?\s*薪[^\n。；;]{0,10}(?:已含|包含)(?:年终|奖金)/.test(clause);
  });
}

export type OfferEmploymentForm = "direct_hire" | "outsourcing" | "dispatch" | "intern" | "contractor" | "unknown";

export function offerEmploymentFromText(text: string): OfferEmploymentForm {
  const confirmed = text.split(/[\n，,。；;]/).filter(clause => !/(?:是否|能否|未确认|未明确|未知|不确定)/.test(clause)).map(clause => clause.replace(/(?:非|不是|不属于?|没有|不采用|不走|不保证)\s*(?:劳务)?(?:正式直聘|正式录用|外包|派遣|直签|直聘|正式员工|实习生)/g, ""));
  const source = confirmed.join("；");
  if (/外包/.test(source)) return "outsourcing";
  if (/派遣/.test(source)) return "dispatch";
  if (/(?:用工|雇佣|合同|岗位)[^\n。；;]{0,10}实习|实习生/.test(source)) return "intern";
  if (/独立承包|自由职业合同/.test(source)) return "contractor";
  if (/正式直聘|直聘|直签|直接雇佣|正式员工|正式录用|与公司直接签订劳动合同/.test(source)) return "direct_hire";
  return "unknown";
}

/** Normalize a model-provided employment form before falling back to text parsing. */
export function normalizeOfferEmploymentForm(value: unknown): OfferEmploymentForm | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  const lowered = text.toLowerCase();
  if (/^(?:direct_hire|directhire|direct hire|direct)$/.test(lowered) || /正式直聘|直聘|直签|正式员工|正式录用/.test(text)) return "direct_hire";
  if (/^(?:outsourcing|outsource)$/.test(lowered) || /外包/.test(text)) return "outsourcing";
  if (/^(?:dispatch|dispatched)$/.test(lowered) || /派遣/.test(text)) return "dispatch";
  if (/^(?:intern|internship)$/.test(lowered) || /实习/.test(text)) return "intern";
  if (/^(?:contractor|freelance)$/.test(lowered) || /独立承包|自由职业/.test(text)) return "contractor";
  return null;
}

/** Only explicit benefit clauses belong in otherBenefits — never the whole offer text. */
export function offerOtherBenefitsFromText(text: string): string {
  const clauses = text.split(/[。；;\n]/)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .filter((clause) => /(福利|补贴|补助|餐补|交通补|房补|体检|团建|年假|带薪|弹性|班车|下午茶|股票|期权|股权)/.test(clause))
    .filter((clause) => !/^(?:无|没有|不含|不提供)|(?:没有|无)(?:任何)?(?:福利|补贴|股票|期权)/.test(clause) || /(?<!没)有|提供|包含|享受/.test(clause));
  return clauses.join("；").slice(0, 300);
}

export function offerEquityType(text: string, type?: unknown): string {
  if (/不是没有|并非没有/.test(text)) return /RSU/i.test(text) ? "RSU" : "unknown";
  if (/^(?:none|无|没有)$/i.test(text.trim())) return "none";
  if (/(?:未明确|未说明|未知|待确认)[^\n，。；;]{0,12}(?:股票|股权|期权|RSU)/i.test(text)) return "unknown";
  if (/(?:无|没有|不提供|不授予)(?:任何)?(?:股票|股权|期权|RSU)/i.test(text) || /^(?:none|无|没有|无股权|无股票)$/i.test(String(type || ""))) return "none";
  return typeof type === "string" && type.trim() ? type.trim() : "unknown";
}

export function formatOfferBonus(offer: { annualBonus?: number | null; annualBonusUnit?: string }): string {
  const value = nullableOfferNumber(offer.annualBonus);
  if (value === null) return "未明确";
  if (value === 0) return "0";
  return offer.annualBonusUnit === "cny" ? `${value} 元` : offer.annualBonusUnit === "months" ? `${value} 个月` : `${value}（单位待核对）`;
}

export class OfferTermsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfferAgentInputError";
  }
}
