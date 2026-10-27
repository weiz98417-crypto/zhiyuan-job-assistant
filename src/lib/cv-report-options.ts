import { normalizeReportBlocks, normalizeReportScores, parseJsonValue } from "@/lib/report-normalize";
import type { EvaluationReport } from "@/types";

export async function loadCvTargetReports(): Promise<EvaluationReport[]> {
  const response = await fetch("/api/data/reports", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok || !result.success || !Array.isArray(result.data)) throw new Error("目标报告加载失败，请刷新重试");
  return result.data.map((row: Record<string, unknown>) => {
    const blocks = parseJsonValue(row.blocks_json, {});
    return {
      id: Number(row.id), reportNum: Number(row.report_num), date: String(row.date || ""),
      company: String(row.company || ""), role: String(row.role || ""), archetype: String(row.archetype || ""),
      overallScore: Number(row.overall_score), legitimacy: String(row.legitimacy || ""),
      blocks: normalizeReportBlocks(blocks), scores: normalizeReportScores(blocks),
      keywords: parseJsonValue<string[]>(row.keywords_json, []),
      createdAt: new Date(String(row.created_at || row.date)),
    };
  });
}
