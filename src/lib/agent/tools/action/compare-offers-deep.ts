import type { OfferEvaluationReport, OfferSnapshot } from "@/types";
import { calculateOfferCash, evaluateOfferSnapshot, formatOfferComparison, normalizeOfferSnapshot } from "@/lib/offer-evaluation";
import { formatOfferBonus, normalizeOfferBonusUnit, nullableOfferBoolean, nullableOfferNumber, offerBonusRangeFromText } from "@/lib/offer-conditions";
import {
  compareOffersForAgent,
  bindOfferComparisonSource,
  offerComparisonSnapshot,
  OfferAgentInputError,
  type OfferComparisonInput,
} from "@/lib/server/offer-agent-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

interface OfferData extends Partial<OfferSnapshot> {
  company: string;
  role: string;
  salary?: string;
  bonus?: string;
  equity?: string;
  location?: string;
  level?: string;
  benefits?: string;
  monthlySalary?: number;
  monthsPerYear?: number;
  annualBonus?: number | null;
  annualBonusUnit?: OfferSnapshot["annualBonusUnit"];
  hasSocialInsurance?: boolean | null;
  housingFundRate?: number | null;
  probationMonths?: number | null;
  bonusGuarantee?: OfferSnapshot["bonusGuarantee"];
  offerText?: string;
}

function apiPath(path: string): string {
  return typeof window === "undefined" ? `http://localhost:3000${path}` : path;
}

function numberParam(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function rowToSnapshot(row: Record<string, unknown>): OfferSnapshot {
  let benefits: Record<string, unknown> = {};
  try {
    const parsed = typeof row.benefits_json === "string" ? JSON.parse(row.benefits_json) : row.benefits_json;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) benefits = parsed as Record<string, unknown>;
  } catch {}
  return normalizeOfferSnapshot({
    offerId: Number(row.id),
    company: String(row.company || ""),
    role: String(row.role || ""),
    location: String(row.location || ""),
    level: String(row.level || ""),
    monthlySalary: numberParam(row.monthly_salary),
    monthsPerYear: numberParam(row.months_per_year, 12),
    annualBonus: nullableOfferNumber(row.annual_bonus),
    annualBonusUnit: normalizeOfferBonusUnit(row.annual_bonus_unit),
    annualBonusIncludedInSalary: nullableOfferBoolean(row.annual_bonus_included_in_salary) === true,
    socialInsuranceBaseType: (row.social_insurance_base_type || "unknown") as OfferSnapshot["socialInsuranceBaseType"],
    socialInsuranceBaseK: numberParam(row.social_insurance_base_k, 0) || undefined,
    hasSocialInsurance: nullableOfferBoolean(row.has_social_insurance),
    housingFundRate: nullableOfferNumber(row.housing_fund_rate),
    probationMonths: nullableOfferNumber(row.probation_months),
    probationPayRate: nullableOfferNumber(benefits.probationPayRate),
    sourceLabel: String(benefits.source || ""),
    sourceText: String(benefits.rawText || ""),
    otherBenefits: String(row.other_benefits || ""),
    options: String(row.options || ""),
    employmentForm: String(row.employment_form || "unknown") as OfferSnapshot["employmentForm"],
    overtimePolicy: String(row.overtime_policy || "unknown") as OfferSnapshot["overtimePolicy"],
    bonusGuarantee: String(row.bonus_guarantee || "unknown") as OfferSnapshot["bonusGuarantee"],
    cityCostLevel: String(row.city_cost_level || "unknown") as OfferSnapshot["cityCostLevel"],
    jobNature: String(row.job_nature || ""),
  });
}

function offerToSnapshot(value: unknown, index: number): OfferSnapshot {
  if (typeof value === "string" || !value || typeof value !== "object" || Array.isArray(value)) return offerComparisonSnapshot(value, index);
  const o = value as OfferData;
  if (o.offerText) return offerComparisonSnapshot(o as unknown as Record<string, unknown>, index);
  return normalizeOfferSnapshot({
    ...o,
    company: o.company || "未知公司",
    role: o.role || "未知岗位",
    location: o.location || "",
    level: o.level || "",
    monthlySalary: o.monthlySalary || 0,
    monthsPerYear: o.monthsPerYear || 12,
    annualBonus: nullableOfferNumber(o.annualBonus),
    annualBonusUnit: normalizeOfferBonusUnit(o.annualBonusUnit),
    hasSocialInsurance: nullableOfferBoolean(o.hasSocialInsurance),
    housingFundRate: nullableOfferNumber(o.housingFundRate),
    probationMonths: nullableOfferNumber(o.probationMonths),
    bonusGuarantee: o.bonusGuarantee || "unknown",
    otherBenefits: o.benefits || "",
    options: o.equity || "",
  });
}

async function fetchOffersByIds(offerIds: number[]): Promise<OfferSnapshot[]> {
  const fetched: OfferSnapshot[] = [];
  for (const id of offerIds) {
    const res = await fetch(apiPath(`/api/offers/${id}`));
    if (!res.ok) continue;
    const json = await res.json();
    if (json.success && json.data) fetched.push(rowToSnapshot(json.data as Record<string, unknown>));
  }
  return fetched;
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  if (context?.taskContract?.target) params = bindOfferComparisonSource(params as OfferComparisonInput, context.taskContract.target);
  if (context) {
    try {
      const { reports, ranking } = await compareOffersForAgent(
        context.principal,
        params as OfferComparisonInput,
      );
      const response = sourcedComparisonResponse(reports, context.taskContract?.target);
      return {
        success: true,
        data: { reports, ranking, response },
        errorCategory: "ok",
        llmSummary: `${response || ""}\n\n${comparisonSummary(reports, ranking)}`,
        uiPayload: {
          type: "offer_comparison",
          offers: reports.map((report) => ({
            offerId: report.offerId,
            company: report.company,
            role: report.role,
            overallScore: report.overallScore,
            verdict: report.verdict,
            redFlags: report.redFlags.slice(0, 3),
          })),
          winner: ranking[0]?.company,
        },
        rawData: { reports, ranking },
      };
    } catch (error) {
      const needsInput = error instanceof OfferAgentInputError;
      return {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : "Offer 对比失败",
        errorCategory: needsInput ? "need_user_input" : "transient",
        recoverable: !needsInput,
      };
    }
  }
  const offers = (params.offers as OfferData[]) || [];
  const offerIds = Array.isArray(params.offerIds) ? (params.offerIds as unknown[]).map((v) => Number(v)).filter(Number.isFinite) : [];

  let snapshots: OfferSnapshot[] = [];
  if (offerIds.length > 0) snapshots = await fetchOffersByIds(offerIds);
  if (snapshots.length === 0 && Array.isArray(offers)) {
    try { snapshots = offers.map(offerToSnapshot); }
    catch (error) {
      return { success: false, data: null, error: error instanceof Error ? error.message : "Offer 条款格式无效", errorCategory: "need_user_input", recoverable: false };
    }
  }

  if (snapshots.length < 2) {
    return {
      success: false,
      data: null,
      error: "Offer 对比至少需要 2 个 offer。单个 offer 请调用 evaluate_offer。",
      errorCategory: "need_user_input",
      llmSummary: "对比失败：至少需要两个可解析 Offer。单个 Offer 应改用 evaluate_offer。",
    };
  }

  const reports: OfferEvaluationReport[] = snapshots.map(evaluateOfferSnapshot);
  const ranking = [...reports].sort((a, b) => b.overallScore - a.overallScore);

  return {
    success: true,
    data: { reports, ranking, response: sourcedComparisonResponse(reports) },
    errorCategory: "ok",
    llmSummary: comparisonSummary(reports, ranking),
    uiPayload: {
      type: "offer_comparison",
      offers: reports.map((r) => ({
        offerId: r.offerId,
        company: r.company,
        role: r.role,
        overallScore: r.overallScore,
        verdict: r.verdict,
        redFlags: r.redFlags.slice(0, 3),
      })),
      winner: ranking[0]?.company,
    },
    rawData: { reports, ranking },
  };
}

function sourcedComparisonResponse(reports: OfferEvaluationReport[], userText = ""): string | null {
  if (!reports.length || reports.some(report => !report.offerSnapshot)) return null;
  const details = reports.map(report => {
    const snapshot = report.offerSnapshot;
    const source = snapshot.sourceText || snapshot.sourceLabel || "";
    const base = Math.round(snapshot.monthlySalary * snapshot.monthsPerYear * 1000);
    const salary = Math.round(snapshot.monthlySalary * 1000);
    const probationRate = snapshot.probationPayRate !== null && snapshot.probationPayRate !== undefined
      ? String(snapshot.probationPayRate)
      : source.match(/试用期工资\s*(?:为|是|按)?\s*(\d+(?:\.\d+)?)\s*%/)?.[1];
    const rate = probationRate ? Number(probationRate) / 100 : null;
    const reduction = rate !== null ? Math.round(salary * (1 - rate)) : null;
    const range = offerBonusRangeFromText(source);
    const multiplier = range?.unit === "months" ? salary : 1;
    const bonus = range ? `${range.min * multiplier}–${range.max * multiplier} 元；${snapshot.bonusGuarantee === "guaranteed" ? "保证范围的兑现条件仍需核实" : "非保证，不计入确定收入"}`
      : snapshot.annualBonus === null ? "未知，不等于 0；不补造金额" : `${formatOfferBonus(snapshot)}；${snapshot.bonusGuarantee === "guaranteed" ? "保证发放" : "非保证，不计入确定收入"}`;
    const firstYear = reduction === 0 ? `试用期工资 ${salary} 元（100%），按所给基本工资和月数为 ${base} 元，入职当年是否按足月发放另核实。`
      : reduction !== null ? `试用期工资 ${Math.round(salary * rate!)} 元（${probationRate}%），每个试用期月少 ${reduction} 元。${snapshot.probationMonths === null ? `时长未知，首年基本工资只能写为 ${base} − ${reduction} × 试用期月数，不能把 ${base} 元当作首年保证收入。` : `若完整经历 ${snapshot.probationMonths} 个月试用期并按 ${snapshot.monthsPerYear} 个月发薪，基本工资为 ${base - reduction * snapshot.probationMonths} 元。`}`
        : "试用期工资比例未明确，名义全年基本工资不能直接当作首年保证收入。";
    return `### ${snapshot.company} · ${snapshot.location || "地点未明确"} · ${snapshot.role}\n- 税前转正月薪 ${salary} 元；按 ${snapshot.monthsPerYear} 个月全薪计算的名义全年基本工资 ${base} 元。\n- ${firstYear}\n- 年终奖：${bonus}。\n- 社保${snapshot.hasSocialInsurance === null ? "缴纳情况未知" : snapshot.hasSocialInsurance ? "确认缴纳" : "明确不缴纳"}；公积金${snapshot.housingFundRate === null ? "比例未知" : `比例 ${snapshot.housingFundRate}%`}；用工形式${snapshot.employmentForm === "unknown" ? "未知" : snapshot.employmentForm}；工作制与加班补偿${snapshot.overtimePolicy === "unknown" ? "未知" : "需依据原文另核实"}。`;
  });
  const constraints = userText.split(/[。；;\n]/).filter(clause => /我的底线|我(?:希望|优先)|(?:杭州|宁波|北京|上海|深圳|广州|成都|南京|苏州|武汉)优先|(?:不能|不)接受/.test(clause));
  return ["以下比较按已提供条款计算，名义全年基本工资与首年保证收入分开。", ...details,
    "税后到手差额未计算：两份材料的社保、公积金比例与基数及税务条件未核实。城市生活成本、房租和通勤没有来源，不据此判断哪份购买力更高。",
    "请向 HR 核实：试用期时长及工资基数、入职当年工资与奖金折算、奖金保证性和兑现条件、社保公积金基数与双方比例、合同主体和用工形式、实际工作制与加班频率及补偿。",
    ...(constraints.length ? [`你的条件原文：${constraints.join("；")}。按这些条件逐项核对；未知项尚不能判定符合。`] : []),
    "金额比较不代替岗位方向取舍，最终选择由你决定。本轮未保存或提交。"].join("\n\n");
}

function comparisonSummary(reports: OfferEvaluationReport[], ranking: OfferEvaluationReport[]): string {
  const first = reports[0];
  const differences = first?.offerSnapshot ? reports.slice(1).filter(report => report.offerSnapshot).map(report => formatOfferComparison(first.offerSnapshot, report.offerSnapshot, first.takeHomeEstimate, report.takeHomeEstimate)) : [];
  const sourcedTerms = reports.filter(report => report.offerSnapshot?.sourceLabel).map(report => {
    const snapshot = report.offerSnapshot;
    const source = snapshot.sourceText || snapshot.sourceLabel || "";
    const range = offerBonusRangeFromText(source);
    const multiplier = range?.unit === "months" ? snapshot.monthlySalary * 1000 : 1;
    const bonus = range ? `奖金范围 ${range.min * multiplier}–${range.max * multiplier} 元（${snapshot.bonusGuarantee === "guaranteed" ? "保证范围的具体兑现条件待确认" : "非保证，不计确定收入"}）`
      : snapshot.annualBonus === null ? "年终奖未明确" : `${snapshot.bonusGuarantee === "guaranteed" ? "保证" : "非保证"}奖金 ${formatOfferBonus(snapshot)}`;
    const probation = source.match(/试用期工资\s*(\d+(?:\.\d+)?)\s*%/)?.[1];
    const probationTerms = probation ? `试用期工资 ${probation}%；试用期${snapshot.probationMonths === null ? "时长未知" : `${snapshot.probationMonths}个月`}` : "试用期工资比例未明确";
    const firstYear = probation && Number(probation) === 100 ? "" : "，名义全年现金未扣试用期折薪，不能无条件当作首年保证收入";
    return `${snapshot.company}：名义全年现金 ${calculateOfferCash(snapshot).guaranteedAnnualK * 1000} 元；${bonus}；${probationTerms}${firstYear}`;
  });
  const differenceSummary = differences.join("；").replaceAll("确定年现金差额", sourcedTerms.length ? "名义全年现金差额" : "确定年现金差额");
  return `Offer 对比完成：${ranking.map((report, index) => `${index + 1}. ${report.company} ${report.overallScore}/5`).join("；")}。${sourcedTerms.join("；")}。${differenceSummary}。到手差额仅为估算区间及其假设下的结果，未知福利保持未知；直接引用工具数值。请只给用户摘要和取舍逻辑，不要输出完整报告。`;
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `Offer 对比失败：${result.error}`;
  return result.llmSummary || "Offer 对比完成";
}

export const compareOffersDeep: ToolDefinition = {
  name: "compare_offers_deep",
  outcome: { terminal: true, terminalResponse: result => {
    const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {};
    return typeof data.response === "string" && data.response ? data.response : result.llmSummary;
  } },
  description: "深度对比 2 个或更多 Offer。只有用户明确说'对比/比较/选哪个/和另一个 offer 比'时调用。单个 Offer 的评估必须使用 evaluate_offer。",
  matchHints: ["对比", "比较", "选哪个", "两个offer", "2个offer", "多个offer", "和另一个offer比"],
  parameters: {
    offers: { type: "array", required: false, description: "至少2份Offer，每项为包含完整offerText原文的对象，也接受完整条款文字；未知字段不要补值。" },
    offerIds: { type: "array", required: false, description: "已保存 Offer 的 ID 列表；至少 2 个。" },
  },
  category: "action",
  toolCtxCap: 8_000,
  handler,
  formatResult,
};
