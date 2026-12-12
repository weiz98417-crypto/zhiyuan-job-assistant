import type {
  Offer,
  OfferEvaluationModule,
  OfferEvaluationReport,
  OfferRiskLevel,
  OfferSnapshot,
  OfferVerdict,
} from "@/types";
import { formatOfferBonus, normalizeOfferBonusUnit, nullableOfferBoolean, nullableOfferNumber, offerEquityType } from "@/lib/offer-conditions";
import { extractStartDateFromOfferText, sanitizeOfferBenefits } from "@/lib/offer-benefits";

export const OFFER_MODEL_VERSION = "cn-single-offer-v3";

const MODULE_WEIGHTS: Record<string, number> = {
  completeness: 8,
  cash: 20,
  tax: 10,
  benefits: 12,
  contract: 15,
  workload: 12,
  bonus_equity: 8,
  city: 5,
  growth: 10,
  stability: 10,
};

function clampScore(score: number): number {
  if (Number.isNaN(score)) return 0;
  return Math.max(1, Math.min(5, Math.round(score * 10) / 10));
}

function riskLevel(score: number): OfferRiskLevel {
  if (score >= 4.3) return "low";
  if (score >= 3.6) return "medium";
  if (score >= 2.8) return "high";
  return "critical";
}

function normalizeText(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function toNumber(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeMonthlySalaryK(value: unknown): number {
  const n = toNumber(value, 0);
  if (!n) return 0;
  return n >= 1000 ? Math.round((n / 1000) * 10) / 10 : n;
}

function estimateNetIncome(offer: OfferSnapshot): OfferEvaluationReport["takeHomeEstimate"] {
  const monthlyGross = offer.monthlySalary * 1000;
  const socialBase = offer.socialInsuranceBaseK ? offer.socialInsuranceBaseK * 1000 : monthlyGross;
  const housingRate = (offer.housingFundRate ?? 7) / 100;
  const socialRate = offer.hasSocialInsurance === false ? 0 : 0.105;
  const monthlyDeduction = socialBase * (socialRate + housingRate);
  const annualGross = calculateOfferCash(offer).guaranteedAnnualK * 1000;
  const netMonthly = Math.max(0, monthlyGross - monthlyDeduction);
  const netAnnual = Math.max(0, annualGross - monthlyDeduction * 12);
  return {
    monthlyNetMin: Math.round(netMonthly * 0.92) / 1000,
    monthlyNetMax: Math.round(netMonthly * 0.98) / 1000,
    annualNetMin: Math.round(netAnnual * 0.92) / 1000,
    annualNetMax: Math.round(netAnnual * 0.98) / 1000,
    city: offer.location || "未明确",
    policyVersion: "generic-cn-estimate-v1-unverified",
    policyVerified: false,
    assumptions: [
      "按税前月薪估算到手",
      `城市：${offer.location || "未明确"}；估算规则 generic-cn-estimate-v1-unverified，未核验当地政策版本，不代表实际个税计算`,
      "扣除社保公积金后按 92%–98% 系数粗估；未逐档计算累进个税、奖金计税及当地上下限",
      offer.hasSocialInsurance === null ? "假设缴纳社保，个人费率 10.5%；录用材料未确认" : offer.hasSocialInsurance ? "社保个人费率按 10.5% 估算" : "按明确不缴社保计算",
      offer.housingFundRate === null ? "假设公积金个人比例 7%；录用材料未确认" : `按已提供公积金比例 ${offer.housingFundRate}% 计算`,
      offer.socialInsuranceBaseK ? `按提供的缴纳基数 ${offer.socialInsuranceBaseK}K 估算` : "假设缴纳基数等于税前月薪；当地上下限未计入",
      "年到手仅纳入确定现金，非保证奖金不计入",
      "未考虑专项附加扣除差异",
    ],
  };
}

function baseSnapshot(input: Offer | OfferSnapshot): OfferSnapshot {
  const maybeOffer = input as Offer & OfferSnapshot;
  return {
    offerId: maybeOffer.id ?? maybeOffer.offerId,
    company: maybeOffer.company || "未知公司",
    role: maybeOffer.role || "未知岗位",
    location: maybeOffer.location || "",
    level: maybeOffer.level || "",
    monthlySalary: normalizeMonthlySalaryK(maybeOffer.monthlySalary),
    monthsPerYear: toNumber(maybeOffer.monthsPerYear, 12) || 12,
    annualBonus: nullableOfferNumber(maybeOffer.annualBonus),
    annualBonusUnit: normalizeOfferBonusUnit(maybeOffer.annualBonusUnit),
    annualBonusIncludedInSalary: maybeOffer.annualBonusIncludedInSalary === true,
    hasSocialInsurance: nullableOfferBoolean(maybeOffer.hasSocialInsurance),
    socialInsuranceBaseType: maybeOffer.socialInsuranceBaseType || "unknown",
    socialInsuranceBaseK: toNumber(maybeOffer.socialInsuranceBaseK, 0) || undefined,
    housingFundRate: nullableOfferNumber(maybeOffer.housingFundRate),
    probationMonths: nullableOfferNumber(maybeOffer.probationMonths),
    startDate: normalizeText(maybeOffer.startDate) || extractStartDateFromOfferText(maybeOffer.otherBenefits),
    otherBenefits: sanitizeOfferBenefits(maybeOffer.otherBenefits),
    options: normalizeText(maybeOffer.options),
    employmentForm: maybeOffer.employmentForm || "unknown",
    employerName: normalizeText(maybeOffer.employerName),
    contractMonths: toNumber(maybeOffer.contractMonths, 0) || undefined,
    overtimePolicy: maybeOffer.overtimePolicy || "unknown",
    bonusGuarantee: maybeOffer.bonusGuarantee || "unknown",
    equityType: offerEquityType(normalizeText(maybeOffer.options), maybeOffer.equityType),
    equityVesting: normalizeText(maybeOffer.equityVesting),
    commuteMinutes: toNumber(maybeOffer.commuteMinutes, 0) || undefined,
    cityCostLevel: maybeOffer.cityCostLevel || "unknown",
    jobNature: normalizeText(maybeOffer.jobNature),
    applicationId: maybeOffer.applicationId,
    sourceLabel: maybeOffer.sourceLabel || "",
    evaluatedAt: new Date().toISOString(),
  };
}

function completenessModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const missingInfo = [];
  if (snapshot.hasSocialInsurance === null) missingInfo.push("社保缴纳情况");
  if (snapshot.housingFundRate === null) missingInfo.push("公积金比例");
  if (snapshot.probationMonths === null) missingInfo.push("试用期");
  if (!snapshot.location) missingInfo.push("城市/办公地点");
  if (!snapshot.employmentForm || snapshot.employmentForm === "unknown") missingInfo.push("用工形式");
  if (!snapshot.contractMonths) missingInfo.push("合同期限");
  if (!snapshot.overtimePolicy || snapshot.overtimePolicy === "unknown") missingInfo.push("加班与补偿方式");
  if (!snapshot.bonusGuarantee || snapshot.bonusGuarantee === "unknown") missingInfo.push("奖金兑现规则");
  if (!snapshot.employerName) missingInfo.push("用工主体名称");
  const required = [snapshot.company, snapshot.role, snapshot.monthlySalary > 0, snapshot.monthsPerYear > 0];
  const filledRequired = required.filter(Boolean).length;
  const optionalCompleteness = Math.max(0, 1 - missingInfo.length / 6);
  const score = clampScore(1.2 + filledRequired * 0.55 + optionalCompleteness * 1.6);
  return {
    id: "completeness",
    label: "信息完整度",
    score,
    weight: MODULE_WEIGHTS.completeness,
    confidence: 0.95,
    evidence: [snapshot.company, snapshot.role].filter(Boolean),
    risks: missingInfo.length ? ["关键信息缺失会影响后续谈判"] : [],
    missingInfo,
    notes: missingInfo.length ? "建议补充关键信息后再做终评" : "基础信息完整",
  };
}

function cashModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const cash = calculateOfferCash(snapshot);
  const annual = cash.guaranteedAnnualK;
  const score =
    annual >= 400 ? 5 :
    annual >= 300 ? 4.2 :
    annual >= 220 ? 3.6 :
    annual >= 150 ? 3.0 : 2.2;
  return {
    id: "cash",
    label: "现金收入",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.cash,
    confidence: 0.9,
    evidence: [`税前月薪 ${snapshot.monthlySalary}K`, `${snapshot.monthsPerYear} 薪`, `确定年现金 ${cash.guaranteedAnnualK}K`, `确定现金月均 ${calculateOfferMonthlyCashK(snapshot)}K`, snapshot.annualBonus === null ? "年终奖未明确" : snapshot.bonusGuarantee === "guaranteed" ? `保证奖金 ${formatOfferBonus(snapshot)}` : `非保证奖金 ${formatOfferBonus(snapshot)}（${cash.variableBonusK === null ? "金额待核对" : `${cash.variableBonusK}K`}），不计确定现金`, ...(snapshot.annualBonusIncludedInSalary ? ["奖金已含发薪月数，不重复计入"] : [])],
    risks: snapshot.annualBonus ? [] : ["总包高度依赖基础月薪"],
    missingInfo: snapshot.annualBonus && snapshot.annualBonusUnit === "unknown" ? ["奖金金额单位"] : [],
    notes: "按确定税前现金判断即时回报，非保证奖金分列",
  };
}

function inferSocialInsuranceBaseType(snapshot: OfferSnapshot): NonNullable<OfferSnapshot["socialInsuranceBaseType"]> {
  if (snapshot.socialInsuranceBaseType && snapshot.socialInsuranceBaseType !== "unknown") {
    return snapshot.socialInsuranceBaseType;
  }

  if (snapshot.socialInsuranceBaseK && snapshot.monthlySalary) {
    return snapshot.socialInsuranceBaseK >= snapshot.monthlySalary * 0.9 ? "full_salary" : "minimum_base";
  }

  const text = `${snapshot.otherBenefits || ""} ${snapshot.sourceLabel || ""}`.toLowerCase();
  if (/full\s*-?\s*(salary|base)|actual\s+salary|全额|足额|按实际工资|按工资全额/.test(text)) {
    return "full_salary";
  }
  if (/minimum\s*-?\s*base|lowest\s*-?\s*base|low\s*-?\s*base|最低|下限|最低基数|低基数/.test(text)) {
    return "minimum_base";
  }
  return "unknown";
}

function taxModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const baseType = inferSocialInsuranceBaseType(snapshot);
  const fullBase = snapshot.hasSocialInsurance === true && baseType === "full_salary" && (snapshot.housingFundRate ?? 0) >= 10;
  const minimumBase = snapshot.hasSocialInsurance && baseType === "minimum_base";
  const lowFundRate = snapshot.hasSocialInsurance === true && snapshot.housingFundRate !== null && snapshot.housingFundRate > 0 && snapshot.housingFundRate < 7;
  const risks = [];
  if (snapshot.hasSocialInsurance === false) risks.push("明确不缴纳社保");
  if (minimumBase) risks.push("社保/公积金按最低基数或低基数缴纳");
  if (snapshot.hasSocialInsurance && baseType === "unknown") risks.push("社保/公积金缴纳基数未明确");
  if (lowFundRate) risks.push("公积金比例偏低");
  const missingInfo = [
    ...(snapshot.hasSocialInsurance === null ? ["社保缴纳情况"] : []),
    ...(snapshot.hasSocialInsurance !== false && baseType === "unknown" ? ["社保缴纳基数"] : []),
    ...(snapshot.housingFundRate === null ? ["公积金比例"] : []),
  ];
  const score = fullBase ? 4.6 : minimumBase ? 3.1 : snapshot.hasSocialInsurance ? 3.6 : 2.6;
  return {
    id: "tax",
    label: "社保与税后",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.tax,
    confidence: fullBase ? 0.84 : baseType === "unknown" ? 0.62 : 0.74,
    evidence: [
      snapshot.hasSocialInsurance === null ? "社保缴纳情况未明确" : snapshot.hasSocialInsurance ? "缴纳社保" : "明确不缴纳社保",
      `缴纳基数：${baseType === "full_salary" ? "按实际薪资" : baseType === "minimum_base" ? "最低/低基数" : "未明确"}`,
      snapshot.housingFundRate === null ? "公积金比例未明确" : `公积金 ${snapshot.housingFundRate}%`,
    ],
    risks,
    missingInfo,
    notes: fullBase ? "社保公积金相对健康" : "需重点确认缴费基数和城市口径",
  };
}

function benefitsModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const directHire = snapshot.employmentForm === "direct_hire";
  const score = directHire ? 4.5 : snapshot.employmentForm === "intern" ? 3.0 : 2.4;
  const risks = [];
  if (!directHire) risks.push("用工形式存在合规或稳定性风险");
  if (!snapshot.contractMonths) risks.push("合同期限未明确");
  return {
    id: "benefits",
    label: "合同与福利",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.benefits,
    confidence: 0.84,
    evidence: [snapshot.employmentForm || "unknown", snapshot.otherBenefits || "无额外福利描述"],
    risks,
    missingInfo: snapshot.contractMonths ? [] : ["合同期限", "主体公司是否一致"],
    notes: directHire ? "劳动关系更清晰" : "需要重点核对主体和福利落地",
  };
}

function contractModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const riskDown =
    (snapshot.probationMonths ?? 0) > 6 ? 1 :
    (snapshot.probationMonths ?? 0) > 3 ? 0.5 : 0;
  const score = clampScore((snapshot.contractMonths ? 4.5 : 3.2) - riskDown);
  const risks = [];
  if (snapshot.probationMonths !== null && snapshot.probationMonths > 3) risks.push("试用期偏长");
  if (snapshot.contractMonths && snapshot.contractMonths < 12) risks.push("合同期限偏短");
  return {
    id: "contract",
    label: "试用期与合同",
    score,
    weight: MODULE_WEIGHTS.contract,
    confidence: 0.8,
    evidence: [snapshot.probationMonths === null ? "试用期未明确" : `试用期 ${snapshot.probationMonths} 个月`, snapshot.contractMonths ? `合同 ${snapshot.contractMonths} 个月` : "未提供合同期限"],
    risks,
    missingInfo: [...(snapshot.contractMonths ? [] : ["合同期限"]), ...(snapshot.probationMonths === null ? ["试用期"] : [])],
    notes: "关注试用期、续签和违约条款",
  };
}

function workloadModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const policyScore =
    snapshot.overtimePolicy === "none" ? 4.8 :
    snapshot.overtimePolicy === "occasional" ? 4.0 :
    snapshot.overtimePolicy === "common" ? 3.0 :
    snapshot.overtimePolicy === "intense" ? 2.2 : 3.2;
  const commutePenalty = snapshot.commuteMinutes && snapshot.commuteMinutes > 60 ? 0.4 : 0;
  const score = clampScore(policyScore - commutePenalty);
  const risks = [];
  if (snapshot.overtimePolicy === "intense") risks.push("加班强度高");
  if (snapshot.commuteMinutes && snapshot.commuteMinutes > 60) risks.push("通勤压力较大");
  return {
    id: "workload",
    label: "工时与生活",
    score,
    weight: MODULE_WEIGHTS.workload,
    confidence: 0.74,
    evidence: [snapshot.overtimePolicy || "unknown", snapshot.commuteMinutes ? `通勤 ${snapshot.commuteMinutes} 分钟` : "未提供通勤信息"],
    risks,
    missingInfo: snapshot.overtimePolicy === "unknown" ? ["加班与补偿方式"] : [],
    notes: "把工作强度和生活成本一起算",
  };
}

function bonusEquityModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const equityAbsent = snapshot.equityType === "none";
  const equityHasValue = !equityAbsent && ((!!snapshot.options && !/^(?:unknown|未知|未明确|待确认|未提供)$/i.test(snapshot.options.trim())) || (!!snapshot.equityType && snapshot.equityType !== "unknown"));
  let score = snapshot.bonusGuarantee === "guaranteed" ? 4.5 : snapshot.bonusGuarantee === "partial" ? 3.7 : 3.0;
  if (equityHasValue) score += 0.3;
  if (snapshot.bonusGuarantee === "none") score -= 0.7;
  const risks = [];
  if (snapshot.bonusGuarantee === "uncertain" || snapshot.bonusGuarantee === "unknown") risks.push("年终/提成兑现不确定");
  if (equityHasValue && !snapshot.equityVesting) risks.push("股权归属与行权条款不清");
  return {
    id: "bonus_equity",
    label: "奖金与股权",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.bonus_equity,
    confidence: 0.7,
    evidence: [snapshot.bonusGuarantee || "unknown", equityAbsent ? "明确无股权" : snapshot.options || (snapshot.equityType === "unknown" ? "股权条件未明确" : snapshot.equityType) || "股权条件未明确"],
    risks,
    missingInfo: [
      ...(snapshot.bonusGuarantee === "unknown" ? ["奖金兑现规则"] : []),
      ...(equityHasValue && !snapshot.equityVesting ? ["股权归属/行权安排"] : []),
      ...(!equityHasValue && !equityAbsent ? ["股权条件"] : []),
    ],
    notes: "关注口头承诺是否可落地",
  };
}

function cityModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const score =
    snapshot.cityCostLevel === "low" ? 4.6 :
    snapshot.cityCostLevel === "medium" ? 4.0 :
    snapshot.cityCostLevel === "high" ? 3.2 :
    snapshot.cityCostLevel === "very_high" ? 2.6 : 3.3;
  const risks = [];
  if (snapshot.cityCostLevel === "very_high") risks.push("城市生活成本高");
  return {
    id: "city",
    label: "城市与通勤",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.city,
    confidence: 0.66,
    evidence: [
      ...(snapshot.location ? [`办公地：${snapshot.location}`] : []),
      ...(snapshot.cityCostLevel && snapshot.cityCostLevel !== "unknown" ? [`生活成本档位：${snapshot.cityCostLevel}`] : []),
    ],
    risks,
    missingInfo: snapshot.cityCostLevel === "unknown"
      ? [snapshot.location ? "城市生活成本档位未提供（办公地已明确）" : "城市/办公地点与生活成本评估"]
      : [],
    notes: "只做相对评价，不做绝对生活成本预测",
  };
}

function growthModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const score =
    snapshot.jobNature?.includes("核心") ? 4.5 :
    snapshot.jobNature?.includes("平台") ? 4.2 :
    snapshot.jobNature ? 3.6 : 3.2;
  return {
    id: "growth",
    label: "成长价值",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.growth,
    confidence: 0.63,
    evidence: [snapshot.jobNature || "未提供业务描述"],
    risks: snapshot.jobNature ? [] : ["岗位成长信息不足"],
    missingInfo: snapshot.jobNature ? [] : ["业务定位", "团队职责"],
    notes: "更看重项目可迁移价值和履历含金量",
  };
}

function stabilityModule(snapshot: OfferSnapshot): OfferEvaluationModule {
  const score =
    snapshot.employmentForm === "direct_hire" ? 4.3 :
    snapshot.employmentForm === "intern" ? 3.5 :
    3.0;
  const risks = [];
  if (snapshot.employmentForm === "dispatch" || snapshot.employmentForm === "outsourcing") risks.push("稳定性与归属感偏弱");
  return {
    id: "stability",
    label: "稳定性",
    score: clampScore(score),
    weight: MODULE_WEIGHTS.stability,
    confidence: 0.7,
    evidence: [snapshot.employmentForm || "unknown", snapshot.employerName || "未提供主体公司"],
    risks,
    missingInfo: snapshot.employerName ? [] : ["用工主体名称"],
    notes: "关注公司阶段、团队 HC 和主体一致性",
  };
}

export function normalizeOfferSnapshot(input: Offer | OfferSnapshot): OfferSnapshot {
  return baseSnapshot(input);
}

export function calculateOfferCash(offer: Pick<OfferSnapshot, "monthlySalary" | "monthsPerYear" | "annualBonus" | "annualBonusUnit" | "annualBonusIncludedInSalary" | "bonusGuarantee">): {
  guaranteedAnnualK: number;
  variableBonusK: number | null;
} {
  const bonus = nullableOfferNumber(offer.annualBonus);
  const bonusCash = bonus === 0 ? 0 : bonus === null || bonus < 0 ? null
    : offer.annualBonusUnit === "cny" ? bonus / 1000
      : offer.annualBonusUnit === "months" ? offer.monthlySalary * bonus : null;
  const baseAnnualK = offer.monthlySalary * offer.monthsPerYear;
  const includedBonusK = offer.annualBonusIncludedInSalary === true ? bonusCash ?? 0 : 0;
  return {
    guaranteedAnnualK: baseAnnualK - includedBonusK + (offer.bonusGuarantee === "guaranteed" ? bonusCash ?? 0 : 0),
    variableBonusK: bonusCash === null ? null : offer.bonusGuarantee === "guaranteed" ? 0 : bonusCash,
  };
}

export function formatOfferCashSummary(offer: OfferSnapshot | Offer): string {
  const cash = calculateOfferCash(offer);
  return `确定年现金 ${cash.guaranteedAnnualK}K，确定现金月均 ${calculateOfferMonthlyCashK(offer)}K；非保证奖金 ${cash.variableBonusK === null ? "未明确" : `${cash.variableBonusK}K`}${offer.annualBonusIncludedInSalary ? "；奖金已含发薪月数，不重复计入" : ""}`;
}

export function calculateOfferMonthlyCashK(offer: OfferSnapshot | Offer): number {
  return Math.round(calculateOfferCash(offer).guaranteedAnnualK / 12 * 1000) / 1000;
}

export function formatOfferComparison(
  left: Offer | OfferSnapshot,
  right: Offer | OfferSnapshot,
  leftEstimate?: OfferEvaluationReport["takeHomeEstimate"],
  rightEstimate?: OfferEvaluationReport["takeHomeEstimate"],
): string {
  const annualDifference = Math.round((calculateOfferCash(left).guaranteedAnnualK - calculateOfferCash(right).guaranteedAnnualK) * 100000) / 100;
  const figures = [leftEstimate?.monthlyNetMin, leftEstimate?.monthlyNetMax, rightEstimate?.monthlyNetMin, rightEstimate?.monthlyNetMax];
  const netDifference = figures.every(value => typeof value === "number" && Number.isFinite(value))
    ? `${Math.round((leftEstimate!.monthlyNetMin - rightEstimate!.monthlyNetMax) * 1000)}–${Math.round((leftEstimate!.monthlyNetMax - rightEstimate!.monthlyNetMin) * 1000)} 元`
    : "资料不足";
  return `${left.company} − ${right.company}：确定年现金差额 ${annualDifference} 元；月到手估算差额 ${netDifference}`;
}

export interface OfferPolarityDimension {
  dimension: "guaranteed_cash" | "monthly_net" | "work_schedule" | "overall_score";
  label: string;
  left: string;
  right: string;
  better: "left" | "right" | "equal" | "unknown";
  higherIsBetter: boolean;
}

/**
 * H-01：比较方向必须由工具给出结构化极性，而不是让模型自由写“加分/减分”。
 * 维度：确定年现金、月到手估算、工作制（越低越好）、综合评分。
 */
export function compareOfferPolarity(input: {
  left: Offer | OfferSnapshot;
  right: Offer | OfferSnapshot;
  leftEstimate?: OfferEvaluationReport["takeHomeEstimate"];
  rightEstimate?: OfferEvaluationReport["takeHomeEstimate"];
  leftScore?: number;
  rightScore?: number;
}): OfferPolarityDimension[] {
  const { left, right, leftEstimate, rightEstimate, leftScore, rightScore } = input;
  const cashLeft = calculateOfferCash(left).guaranteedAnnualK;
  const cashRight = calculateOfferCash(right).guaranteedAnnualK;
  const cashDiff = Math.round((cashLeft - cashRight) * 100) / 100;
  const netLeft = leftEstimate ? (leftEstimate.monthlyNetMin + leftEstimate.monthlyNetMax) / 2 : undefined;
  const netRight = rightEstimate ? (rightEstimate.monthlyNetMin + rightEstimate.monthlyNetMax) / 2 : undefined;
  const overtimeRank: Record<string, number | undefined> = {
    none: 0, occasional: 1, common: 2, intense: 3, unknown: undefined,
  };
  const overtimeLeft = overtimeRank[String(left.overtimePolicy || "unknown")];
  const overtimeRight = overtimeRank[String(right.overtimePolicy || "unknown")];
  const direction = (a: number | undefined, b: number | undefined, higherIsBetter = true): OfferPolarityDimension["better"] => {
    if (a === undefined || b === undefined) return "unknown";
    if (a === b) return "equal";
    return (a > b) === higherIsBetter ? "left" : "right";
  };
  return [
    {
      dimension: "guaranteed_cash",
      label: "确定年现金",
      left: `${cashLeft}K`,
      right: `${cashRight}K`,
      better: direction(cashLeft, cashRight),
      higherIsBetter: true,
    },
    {
      dimension: "monthly_net",
      label: "月到手估算",
      left: netLeft === undefined ? "资料不足" : `${Math.round(netLeft * 1000)} 元`,
      right: netRight === undefined ? "资料不足" : `${Math.round(netRight * 1000)} 元`,
      better: direction(netLeft, netRight),
      higherIsBetter: true,
    },
    {
      dimension: "work_schedule",
      label: "工作制",
      left: String(left.overtimePolicy || "unknown"),
      right: String(right.overtimePolicy || "unknown"),
      better: direction(overtimeLeft, overtimeRight, false),
      higherIsBetter: false,
    },
    {
      dimension: "overall_score",
      label: "综合评分",
      left: leftScore === undefined ? "未知" : `${leftScore}/5`,
      right: rightScore === undefined ? "未知" : `${rightScore}/5`,
      better: direction(leftScore, rightScore),
      higherIsBetter: true,
    },
  ];
}

export function renderOfferReportMarkdown(report: OfferEvaluationReport): string {
  return [
    `# ${report.company} Offer 评估报告`, "",
    `综合评分：${report.overallScore}/5`, `结论：${report.summary}`, "",
    "## 模块评分",
    ...report.modules.flatMap(module => [`### ${module.label} ${module.score}/5`, module.notes, ...module.evidence.map(value => `- ${value}`)]), "",
    "## 主要风险", ...(report.redFlags.length ? report.redFlags.map(value => `- ${value}`) : ["- 暂无明显红旗"]), "",
    "## 缺失信息", ...(report.missingInfo.length ? report.missingInfo.map(value => `- ${value}`) : ["- 暂无"]), "",
    "## 谈判杠杆", ...report.negotiationLevers.map(value => `- ${value}`), "",
    "## 税后估算与计算假设",
    ...(report.takeHomeEstimate ? [
      `月到手约 ${report.takeHomeEstimate.monthlyNetMin}–${report.takeHomeEstimate.monthlyNetMax}K；确定现金年到手约 ${report.takeHomeEstimate.annualNetMin}–${report.takeHomeEstimate.annualNetMax}K`,
      ...report.takeHomeEstimate.assumptions.map(value => `- ${value}`),
    ] : []),
    ...report.assumptions.map(value => `- ${value}`),
  ].join("\n");
}

export interface OfferEvaluationOptions {
  /** 用户明确表达的个人底线（goals.dealBreakers）。底线是硬约束，不参与加权平均。 */
  dealBreakers?: readonly string[];
}

interface DealBreakerConflict {
  breaker: string;
  reason: string;
}

function salaryFloorFromBreaker(text: string): number | null {
  const match = text.match(/(?:低于|不少于|至少|底线|最低)\s*(?:月薪|薪资)?\s*(\d+(?:\.\d+)?)\s*([kK千万])?/)
    || text.match(/(\d+(?:\.\d+)?)\s*[kK]\s*(?:以下|起|底线)/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  const value = unit === "万" ? amount * 10_000 : unit === "千" || /k/i.test(unit || "") ? amount * 1_000 : amount;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function detectDealBreakerConflicts(snapshot: OfferSnapshot, dealBreakers: readonly string[]): DealBreakerConflict[] {
  const conflicts: DealBreakerConflict[] = [];
  for (const raw of dealBreakers) {
    const breaker = String(raw || "").trim();
    if (!breaker) continue;
    // 996 与 大小周 是不同工作制：Offer 只写大小周时，不能把用户的 996 底线
    // 也算作命中（N-18）。单独判断，不用同一个正则兜底。
    if (/(?:996|007)/.test(breaker)) {
      if (snapshot.overtimePolicy === "intense") conflicts.push({ breaker, reason: "工作制为 996/007" });
    } else if (/(?:大小周|单休|每周六)/.test(breaker)) {
      if (["common", "intense"].includes(snapshot.overtimePolicy || "")) {
        conflicts.push({ breaker, reason: `工作制为 ${snapshot.overtimePolicy}` });
      }
    }
    if (/(?:外包|劳务派遣|派遣)/.test(breaker) && snapshot.employmentForm && snapshot.employmentForm !== "direct_hire") {
      conflicts.push({ breaker, reason: `雇佣形式为 ${snapshot.employmentForm}` });
    }
    if (/纯销售/.test(breaker) && /销售/.test(snapshot.role || "")) {
      conflicts.push({ breaker, reason: "岗位职责偏向纯销售" });
    }
    if (/纯取数/.test(breaker) && /取数/.test(snapshot.role || "")) {
      conflicts.push({ breaker, reason: "岗位职责偏向纯取数" });
    }
    const floor = salaryFloorFromBreaker(breaker);
    if (floor !== null && snapshot.monthlySalary !== null && snapshot.monthlySalary < floor) {
      conflicts.push({ breaker, reason: `月薪 ${snapshot.monthlySalary} 低于底线 ${floor}` });
    }
  }
  return conflicts;
}

export function evaluateOfferSnapshot(input: Offer | OfferSnapshot, options: OfferEvaluationOptions = {}): OfferEvaluationReport {
  const snapshot = baseSnapshot(input);
  const modules = [
    completenessModule(snapshot),
    cashModule(snapshot),
    taxModule(snapshot),
    benefitsModule(snapshot),
    contractModule(snapshot),
    workloadModule(snapshot),
    bonusEquityModule(snapshot),
    cityModule(snapshot),
    growthModule(snapshot),
    stabilityModule(snapshot),
  ];

  const totalWeight = modules.reduce((sum, m) => sum + m.weight, 0);
  const weightedScore =
    modules.reduce((sum, m) => sum + m.score * m.weight, 0) / Math.max(totalWeight, 1);

  const dealBreakerConflicts = detectDealBreakerConflicts(snapshot, options.dealBreakers || []);
  const redFlags = [
    ...modules.flatMap((m) => m.risks),
    ...dealBreakerConflicts.map((conflict) => `触发个人底线：${conflict.breaker}（${conflict.reason}）`),
  ];
  const missingInfo = Array.from(new Set(modules.flatMap((m) => m.missingInfo)));
  const missingPenalty =
    missingInfo.length >= 8 ? 0.6 :
    missingInfo.length >= 5 ? 0.4 :
    missingInfo.length >= 3 ? 0.25 : 0;
  const overallScore = clampScore(weightedScore - missingPenalty);

  // A deal-breaker is a hard constraint: the user's non-negotiable cannot be
  // outvoted by a high weighted score (F-19).
  const verdict: OfferVerdict = dealBreakerConflicts.length > 0 ? "decline" :
    overallScore >= 4.3 && redFlags.length === 0 ? "accept" :
    overallScore >= 3.8 ? "accept_after_negotiation" :
    overallScore >= 3.1 ? "proceed_cautiously" :
    "decline";

  const summary = [
    `综合评分 ${overallScore}/5`,
    verdict === "accept" ? "建议接受" : verdict === "accept_after_negotiation" ? "建议谈判后接受" : verdict === "proceed_cautiously" ? "建议谨慎推进" : "不建议直接接受",
    dealBreakerConflicts.length
      ? `命中个人底线：${dealBreakerConflicts.map((conflict) => conflict.breaker).join("；")}`
      : redFlags.length ? `主要风险：${redFlags.slice(0, 3).join("；")}` : "未发现明显硬伤",
  ].join("；");

  const hrQuestions = [
    ...(missingInfo.includes("社保缴纳基数") ? ["社保和公积金按什么基数缴纳？"] : []),
    ...(missingInfo.includes("社保缴纳情况") ? ["是否缴纳社保？请在录用材料中明确。"] : []),
    ...(missingInfo.includes("公积金比例") ? ["公积金个人和公司缴存比例分别是多少？"] : []),
    ...(missingInfo.includes("试用期") ? ["试用期为多久，试用期薪资及转正条件是什么？"] : []),
    ...(missingInfo.includes("奖金兑现规则") ? ["年终奖/绩效奖金的发放规则和历史兑现情况是什么？"] : []),
    ...(missingInfo.includes("合同期限") ? ["合同期限和续签规则是怎样的？"] : []),
  ];

  const negotiationLevers = [
    ...(snapshot.housingFundRate !== null && snapshot.housingFundRate < 12 ? ["争取更高公积金比例"] : []),
    ...(snapshot.bonusGuarantee !== "guaranteed" ? ["争取明确奖金保底或书面确认"] : []),
    ...(snapshot.employmentForm && snapshot.employmentForm !== "direct_hire" ? ["确认主体并争取正式劳动关系"] : []),
  ];

  return {
    reportType: "single",
    modelVersion: OFFER_MODEL_VERSION,
    offerId: snapshot.offerId,
    company: snapshot.company,
    role: snapshot.role,
    overallScore,
    verdict,
    summary,
    assumptions: [
      "评分用于求职决策，不等同法律意见",
      "税后和社保仅按常见中国场景估算",
      "未明确字段按保守风险处理",
    ],
    redFlags,
    missingInfo,
    negotiationLevers,
    hrQuestions,
    modules,
    takeHomeEstimate: estimateNetIncome(snapshot),
    offerSnapshot: snapshot,
    createdAt: new Date().toISOString(),
  };
}
