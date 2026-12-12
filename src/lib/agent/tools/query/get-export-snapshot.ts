import { getDataRepositories } from "@/lib/data-repositories";
import { listApplicationComparison } from "@/lib/server/application-entity-service";
import { calculateOfferCash, normalizeOfferSnapshot } from "@/lib/offer-evaluation";
import type { OfferSnapshot } from "@/types";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try { return asRecord(JSON.parse(value)); } catch { return {}; }
  }
  return asRecord(value);
}

function numberValue(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * F-13：导出前的事实快照。模型不能再用对话里较早的报告号/金额拼决策包；
 * 这里一次性返回当前投递、Offer、latest_report_id、比较成员和现金流。
 */
async function handler(_params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.principal?.userId) {
    return { success: false, data: null, error: "仅支持服务端读取导出快照", errorCategory: "permanent" };
  }
  const userId = context.principal.userId;
  const repositories = getDataRepositories();
  const [applications, offers, comparison, reports] = await Promise.all([
    repositories.applications.list({ limit: 100 }, userId),
    repositories.offers.list(userId),
    listApplicationComparison(userId).catch(() => []),
    repositories.offerReports.list(userId),
  ]);
  const reportById = new Map(reports.map((row) => [Number(row.id), row]));
  const validReportIdsByOffer = new Map<number, number[]>();
  for (const row of reports) {
    const offerId = numberValue(row.offer_id);
    if (!offerId) continue;
    const ids = validReportIdsByOffer.get(offerId) || [];
    ids.push(Number(row.id));
    validReportIdsByOffer.set(offerId, ids);
  }

  const warnings: string[] = [];
  const offerSnapshots = await Promise.all(offers.map(async (row) => {
    const offerId = Number(row.id);
    const latestReportId = numberValue(row.latest_report_id);
    const latest = latestReportId ? await repositories.offerReports.get(latestReportId, userId) : undefined;
    const latestInvalid = Boolean(latest?.invalidated_at);
    const validIds = validReportIdsByOffer.get(offerId) || [];
    const fallbackReportId = latestInvalid ? [...validIds].sort((a, b) => b - a)[0] : undefined;
    if (latestInvalid) {
      warnings.push(`Offer #${offerId} 的 latest_report_id=#${latestReportId} 已作废；可用报告为 #${fallbackReportId ?? "无"}。导出必须使用有效报告。`);
    } else if (!latest) {
      warnings.push(`Offer #${offerId} 没有可读的 latest_report_id。`);
    }
    const report = latest && !latestInvalid ? latest : fallbackReportId ? reportById.get(fallbackReportId) : undefined;
    const snapshot = normalizeOfferSnapshot(parseJson(report?.offer_snapshot_json) as unknown as OfferSnapshot);
    const cash = calculateOfferCash({
      monthlySalary: snapshot.monthlySalary,
      monthsPerYear: snapshot.monthsPerYear,
      annualBonus: snapshot.annualBonus,
      annualBonusUnit: snapshot.annualBonusUnit,
      annualBonusIncludedInSalary: snapshot.annualBonusIncludedInSalary,
      bonusGuarantee: snapshot.bonusGuarantee,
    });
    return {
      offerId,
      applicationId: numberValue(row.application_id),
      company: String(row.company || snapshot.company || ""),
      role: String(row.role || snapshot.role || ""),
      monthlySalaryK: numberValue(row.monthly_salary),
      monthsPerYear: numberValue(row.months_per_year),
      annualBonus: numberValue(row.annual_bonus),
      annualBonusUnit: String(row.annual_bonus_unit || "unknown"),
      bonusGuarantee: String(row.bonus_guarantee || "unknown"),
      startDate: String(row.start_date || snapshot.startDate || ""),
      otherBenefits: String(row.other_benefits || ""),
      latestReportId,
      reportIdToUse: report ? Number(report.id) : null,
      latestReport: report ? {
        id: Number(report.id),
        overallScore: numberValue(report.overall_score),
        verdict: String(report.verdict || ""),
        createdAt: report.created_at ?? null,
        takeHome: parseJson(report.take_home_json),
      } : null,
      cash: { guaranteedAnnualK: cash.guaranteedAnnualK, variableBonusK: cash.variableBonusK },
    };
  }));

  const snapshot = {
    asOf: new Date().toISOString(),
    applications: applications.map((row) => ({
      id: Number(row.id),
      company: String(row.company || ""),
      role: String(row.role || ""),
      status: String(row.status || ""),
      notes: String(row.notes || ""),
      jdId: numberValue(row.jd_id),
      reportPath: String(row.report_path || ""),
      updatedAt: row.updated_at ?? null,
    })),
    offers: offerSnapshots,
    comparisonMembers: comparison,
    warnings,
  };

  const summary = [
    `导出快照 asOf=${snapshot.asOf}`,
    `投递：${snapshot.applications.map((app) => `#${app.id} ${app.company}-${app.role} ${app.status}`).join("；") || "无"}`,
    `Offer：${offerSnapshots.map((offer) => `#${offer.offerId} ${offer.company}-${offer.role} 报告#${offer.reportIdToUse ?? "无"} 确定年现金${offer.cash.guaranteedAnnualK}K`).join("；") || "无"}`,
    `比较成员：${snapshot.comparisonMembers.map((member) => `#${member.applicationId}/#${member.offerId}`).join("、") || "无"}`,
    warnings.length ? `警告：${warnings.join(" ")}` : "",
    "导出正文中的报告号、金额、状态、比较成员必须来自本回执；不得复用对话中的旧数字。",
  ].filter(Boolean).join("\n");

  return {
    success: true,
    data: snapshot,
    errorCategory: "ok",
    llmSummary: summary,
    uiPayload: { type: "export_snapshot", asOf: snapshot.asOf, warnings },
    rawData: snapshot,
  };
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `导出快照读取失败: ${result.error}`;
  const data = result.data as { asOf?: string } | null;
  return `已读取导出快照（asOf=${data?.asOf || ""}）。`;
}

export const getExportSnapshotTool: ToolDefinition = {
  name: "get_export_snapshot",
  description: "读取当前投递、Offer、latest_report_id、有效报告、比较成员和现金流的实时快照。导出决策包前必须调用，事实字段以本回执为准。",
  matchHints: ["导出", "决策包", "最终包", "报告号", "比较成员"],
  category: "query",
  parameters: {},
  handler,
  formatResult,
};
