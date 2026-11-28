export function formatOfferReportModelContext(summary: string, report: unknown): string {
  if (!report || typeof report !== "object" || Array.isArray(report)) return summary;
  return `${summary}\n\n完整 Offer 报告结构化数据（未知项保持 null/unknown，不得补默认值）：\n${JSON.stringify(report)}`;
}
