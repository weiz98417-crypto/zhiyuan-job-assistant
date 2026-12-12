import type { OfferEvaluationReport, OfferSnapshot } from "@/types";
import { compareOfferPolarity, evaluateOfferSnapshot, formatOfferComparison, normalizeOfferSnapshot } from "@/lib/offer-evaluation";
import { normalizeOfferBonusUnit, nullableOfferBoolean, nullableOfferNumber } from "@/lib/offer-conditions";
import {
  compareOffersForAgent,
  OfferAgentInputError,
  type OfferComparisonInput,
} from "@/lib/server/offer-agent-service";
import { withAgentToolWriteScope } from "@/lib/server/agent-write-authorization";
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
}

function apiPath(path: string): string {
  return typeof window === "undefined" ? `http://localhost:3000${path}` : path;
}

function numberParam(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function rowToSnapshot(row: Record<string, unknown>): OfferSnapshot {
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
    otherBenefits: String(row.other_benefits || ""),
    options: String(row.options || ""),
    employmentForm: String(row.employment_form || "unknown") as OfferSnapshot["employmentForm"],
    overtimePolicy: String(row.overtime_policy || "unknown") as OfferSnapshot["overtimePolicy"],
    bonusGuarantee: String(row.bonus_guarantee || "unknown") as OfferSnapshot["bonusGuarantee"],
    cityCostLevel: String(row.city_cost_level || "unknown") as OfferSnapshot["cityCostLevel"],
    jobNature: String(row.job_nature || ""),
  });
}

function offerToSnapshot(o: OfferData): OfferSnapshot {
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
  if (context) {
    try {
      const runCompare = () => compareOffersForAgent(
        context.principal,
        params as OfferComparisonInput,
      );
      const { reports, ranking, comparisonSavedApplicationIds = [], comparisonSkippedOffers = [] } = params.saveToComparison === true
        ? await withAgentToolWriteScope(context, "compare_offers_deep", params, runCompare)
        : await runCompare();
      const savedNote = comparisonSavedApplicationIds.length
        ? `已将投递 ${comparisonSavedApplicationIds.map((id) => `#${id}`).join("、")} 加入 Offer 对比列表。`
        : "";
      const skippedNote = comparisonSkippedOffers.length
        ? `以下 Offer 未加入对比：${comparisonSkippedOffers.map((item) => `${item.company} ${item.role}（${item.reason}）`).join("；")}。`
        : "";
      const polarity = comparisonPolarity(reports);
      return {
        success: true,
        data: { reports, ranking, comparisonSavedApplicationIds, comparisonSkippedOffers, polarity },
        errorCategory: "ok",
        llmSummary: `${savedNote}${skippedNote}${comparisonSummary(reports, ranking)}${polarityText(polarity)}`,
        uiPayload: {
          type: "offer_comparison",
          comparisonSavedApplicationIds,
          comparisonSkippedOffers,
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
        rawData: { reports, ranking, comparisonSavedApplicationIds, comparisonSkippedOffers },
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
  if (snapshots.length === 0 && Array.isArray(offers)) snapshots = offers.map(offerToSnapshot);

  if (snapshots.length < 2) {
    return {
      success: false,
      data: null,
      error: "Offer 对比至少需要 2 个 offer。单个 offer 请调用 evaluate_offer。",
      errorCategory: "need_user_input",
      llmSummary: "对比失败：至少需要两个可解析 Offer。单个 Offer 应改用 evaluate_offer。",
    };
  }

  const reports: OfferEvaluationReport[] = snapshots.map((snapshot) => evaluateOfferSnapshot(snapshot));
  const ranking = [...reports].sort((a, b) => b.overallScore - a.overallScore);

  const polarity = comparisonPolarity(reports);
  return {
    success: true,
    data: { reports, ranking, polarity },
    errorCategory: "ok",
    llmSummary: `${comparisonSummary(reports, ranking)}${polarityText(polarity)}`,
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

interface ComparisonPolarityRow {
  left: string;
  against: string;
  dimensions: ReturnType<typeof compareOfferPolarity>;
}

function comparisonPolarity(reports: OfferEvaluationReport[]): ComparisonPolarityRow[] {
  const first = reports[0];
  if (!first?.offerSnapshot) return [];
  return reports.slice(1).filter((report) => report.offerSnapshot).map((report) => ({
    left: first.company,
    against: report.company,
    dimensions: compareOfferPolarity({
      left: first.offerSnapshot!,
      right: report.offerSnapshot!,
      leftEstimate: first.takeHomeEstimate,
      rightEstimate: report.takeHomeEstimate,
      leftScore: first.overallScore,
      rightScore: report.overallScore,
    }),
  }));
}

function polarityText(rows: ComparisonPolarityRow[]): string {
  if (!rows.length) return "";
  const lines = rows.map((row) => `${row.left} vs ${row.against}：${row.dimensions.map((dimension) => {
    const winner = dimension.better === "left" ? row.left : dimension.better === "right" ? row.against : dimension.better === "equal" ? "持平" : "方向未知";
    return `${dimension.label}优势方=${winner}（${row.left} ${dimension.left} vs ${row.against} ${dimension.right}）`;
  }).join("；")}`).join("。");
  return `。结构化方向（必须以此为准，禁止把劣势写成加分）：${lines}。`;
}

function comparisonSummary(reports: OfferEvaluationReport[], ranking: OfferEvaluationReport[]): string {
  const first = reports[0];
  const differences = first?.offerSnapshot ? reports.slice(1).filter(report => report.offerSnapshot).map(report => formatOfferComparison(first.offerSnapshot, report.offerSnapshot, first.takeHomeEstimate, report.takeHomeEstimate)) : [];
  return `Offer 对比完成：${ranking.map((report, index) => `${index + 1}. ${report.company} ${report.overallScore}/5`).join("；")}。${differences.join("；")}。到手差额仅为估算区间及其假设下的结果；直接引用工具数值。请只给用户摘要和取舍逻辑，不要输出完整报告。`;
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `Offer 对比失败：${result.error}`;
  return result.llmSummary || "Offer 对比完成";
}

export const compareOffersDeep: ToolDefinition = {
  name: "compare_offers_deep",
  description: "深度对比 2 个或更多 Offer。只有用户明确说'对比/比较/选哪个/和另一个 offer 比'时调用。单个 Offer 的评估必须使用 evaluate_offer。",
  matchHints: ["对比", "比较", "选哪个", "两个offer", "2个offer", "多个offer", "和另一个offer比"],
  parameters: {
    offers: { type: "array", required: false, description: "Offer 列表；至少 2 个。" },
    offerIds: { type: "array", required: false, description: "已保存 Offer 的 ID 列表（offers.id，非投递记录 ID）；至少 2 个。" },
    saveToComparison: { type: "boolean", required: false, description: "是否把关联投递记录的 Offer 加入工作台对比列表（/compare）；仅对比不保存时传 false。" },
  },
  category: "action",
  toolCtxCap: 900,
  handler,
  formatResult,
};
