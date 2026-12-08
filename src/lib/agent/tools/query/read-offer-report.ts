import type { OfferEvaluationReport, OfferSnapshot } from "@/types";
import { formatOfferCashSummary } from "@/lib/offer-evaluation";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

function apiPath(path: string): string {
  return typeof window === "undefined" ? `http://localhost:3000${path}` : path;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

async function listSavedOffers(context?: ToolExecutionContext): Promise<ToolResult> {
  let offers: Record<string, unknown>[] = [];
  let reports: Record<string, unknown>[] = [];
  if (context?.principal) {
    const readService = getAgentReadService();
    [offers, reports] = await Promise.all([
      readService.listOffers(context.principal),
      readService.listOfferReports(context.principal),
    ]);
  } else {
    const res = await fetch(apiPath("/api/offers"));
    if (!res.ok) {
      return { success: false, data: null, error: `读取 Offer 列表失败: HTTP ${res.status}`, errorCategory: "permanent" };
    }
    const json = await res.json().catch(() => ({}));
    offers = Array.isArray(json.data) ? json.data : [];
  }

  const latestReportByOffer = new Map<number, Record<string, unknown>>();
  for (const r of reports) {
    const oid = Number(r.offer_id || 0);
    if (oid > 0 && !latestReportByOffer.has(oid)) latestReportByOffer.set(oid, r);
  }

  const items = offers.map((o) => {
    const oid = Number(o.id);
    const report = latestReportByOffer.get(oid);
    const reportId = Number(o.latest_report_id || report?.id || 0) || undefined;
    return {
      offerId: oid,
      applicationId: o.application_id ? Number(o.application_id) : undefined,
      company: String(o.company || ""),
      role: String(o.role || ""),
      monthlySalaryK: o.monthly_salary !== undefined ? Number(o.monthly_salary) : undefined,
      monthsPerYear: o.months_per_year !== undefined ? Number(o.months_per_year) : undefined,
      latestReportId: reportId,
      overallScore: report?.overall_score !== undefined ? Number(report.overall_score) : undefined,
      verdict: report?.verdict ? String(report.verdict) : undefined,
    };
  });

  const summaryLines = items.map((item) =>
    `Offer #${item.offerId}（${item.company} - ${item.role}` +
    `${item.applicationId ? `，关联投递 #${item.applicationId}` : ""}` +
    `${item.latestReportId ? `，最新报告 offerReportId=${item.latestReportId}` : "，暂无评估报告"}` +
    `${item.overallScore !== undefined ? `，评分 ${item.overallScore}/5` : ""}）`,
  );

  return {
    success: true,
    data: { offers: items },
    errorCategory: "ok",
    llmSummary: items.length
      ? `已找到 ${items.length} 份已保存 Offer：${summaryLines.join("；")}。后续调用 evaluate_offer / compare_offers_deep / generate_offer_hr_question_list / generate_offer_negotiation_strategy 时请严格使用上述 offerId 与 offerReportId，切勿与 applicationId 混淆。`
      : "当前暂无已保存的 Offer 记录。请先提供 Offer 原文或关键待遇并调用 evaluate_offer。",
    uiPayload: { type: "offer_list", count: items.length, offers: items },
    rawData: { offers: items },
  };
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  const reportId = Number(params.offerReportId || params.reportId || 0);
  if (!Number.isFinite(reportId) || reportId <= 0) {
    return listSavedOffers(context);
  }

  const res = context?.principal
    ? undefined
    : await fetch(apiPath(`/api/offer-reports/${reportId}`));
  if (res && !res.ok) {
      return {
        success: false,
        data: null,
        error: `读取 Offer 报告失败: HTTP ${res.status}`,
        errorCategory: "permanent",
      };
  }
  const directReport = context?.principal
    ? await getAgentReadService().getOfferReport(context.principal, reportId)
    : undefined;
  const json = context?.principal
    ? { success: Boolean(directReport), data: directReport }
    : await res!.json();
  if (!json.success || !json.data) {
    return {
      success: false,
      data: null,
      error: "未找到 Offer 报告",
      errorCategory: "need_user_input",
    };
  }

  const row = json.data as Record<string, unknown>;
  const snapshot = parseJson<Partial<OfferSnapshot>>(row.offer_snapshot_json, {});
  const report: Partial<OfferEvaluationReport> = {
    id: Number(row.id),
    reportType: (row.report_type as "single" | "comparison") || "single",
    modelVersion: String(row.model_version || ""),
    offerId: Number(row.offer_id || 0) || undefined,
    company: snapshot.company || "",
    role: snapshot.role || "",
    overallScore: Number(row.overall_score || 0),
    verdict: row.verdict as OfferEvaluationReport["verdict"],
    summary: String(row.summary || ""),
    modules: parseJson(row.modules_json, []),
    redFlags: parseJson(row.red_flags_json, []),
    missingInfo: parseJson(row.missing_info_json, []),
    negotiationLevers: parseJson(row.negotiation_levers_json, []),
    hrQuestions: parseJson(row.hr_questions_json, []),
    assumptions: parseJson(row.assumptions_json, []),
    takeHomeEstimate: parseJson(row.take_home_json, undefined),
    offerSnapshot: snapshot as OfferSnapshot,
    createdAt: String(row.created_at || ""),
  };

  return {
    success: true,
    data: report,
    errorCategory: "ok",
    llmSummary: `已读取 Offer 报告 #${report.id}：${report.summary || `${report.company} ${report.role}，评分 ${report.overallScore}/5`}。${snapshot.monthlySalary !== undefined ? formatOfferCashSummary(snapshot as OfferSnapshot) : "现金资料不足"}。红旗：${report.redFlags?.slice(0, 3).join("；") || "暂无"}。缺失信息：${report.missingInfo?.slice(0, 3).join("；") || "暂无"}。`,
    uiPayload: {
      type: "offer_report",
      reportId: report.id,
      offerId: report.offerId,
      company: report.company,
      role: report.role,
      overallScore: report.overallScore,
      verdict: report.verdict,
    },
    rawData: report,
  };
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `读取 Offer 报告失败：${result.error}`;
  return result.llmSummary || "已读取 Offer 报告";
}

export const readOfferReport: ToolDefinition = {
  name: "read_offer_report",
  description: "读取已保存的单个 Offer 评估报告；若不传 offerReportId，则列出当前用户全部已保存的 Offer 及对应 offerId、applicationId 和 latestReportId。",
  matchHints: ["读取offer报告", "已有报告", "刚才的offer", "这个offer报告", "有哪些offer"],
  parameters: {
    offerReportId: { type: "number", required: false, description: "Offer 报告 ID；不传则列出所有已保存 Offer 与对应报告编号。" },
  },
  category: "query",
  toolCtxCap: 1500,
  handler,
  formatResult,
};
