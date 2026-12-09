import { normalizeReportBlocks, normalizeReportScores, parseJsonValue } from "@/lib/report-normalize";
import type { EvaluationReport } from "@/types";

const EMPTY_SCORES = { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, g: "" };

interface SavedJdOption {
  id?: number;
  company?: string;
  role?: string;
  body?: string;
  reportId?: number | null;
  createdAt?: string;
}

/**
 * 定向目标的唯一约束是“有一个已保存的 JD”。报告只是额外的匹配证据；
 * 没有报告的 JD 也必须能选（F-26），否则用户会被困在“先评估才能定向”的循环里。
 */
export async function loadCvTargetReports(): Promise<EvaluationReport[]> {
  const [reportResponse, jdResponse] = await Promise.all([
    fetch("/api/data/reports", { cache: "no-store" }),
    fetch("/api/data/jds", { cache: "no-store" }).catch(() => undefined),
  ]);
  const result = await reportResponse.json();
  if (!reportResponse.ok || !result.success || !Array.isArray(result.data)) throw new Error("目标报告加载失败，请刷新重试");
  const reports: EvaluationReport[] = result.data.map((row: Record<string, unknown>) => {
    const blocks = parseJsonValue(row.blocks_json, {});
    return {
      id: Number(row.id), reportNum: Number(row.report_num), date: String(row.date || ""),
      company: String(row.company || ""), role: String(row.role || ""), archetype: String(row.archetype || ""),
      overallScore: Number(row.overall_score), legitimacy: String(row.legitimacy || ""),
      blocks: normalizeReportBlocks(blocks), scores: normalizeReportScores(blocks),
      keywords: parseJsonValue<string[]>(row.keywords_json, []),
      createdAt: new Date(String(row.created_at || row.date)),
      reportStatus: "evaluated",
    };
  });
  try {
    const jdJson = jdResponse ? await jdResponse.json() : null;
    const jds: SavedJdOption[] = jdResponse?.ok && jdJson?.success && Array.isArray(jdJson.data) ? jdJson.data : [];
    const reportNums = new Set(reports.map((report) => report.reportNum).filter((num) => Number.isFinite(num) && num > 0));
    const reportJdIds = new Set(reports.map((report) => report.jdId).filter((id): id is number => typeof id === "number"));
    for (const jd of jds) {
      const jdId = Number(jd.id);
      if (!Number.isFinite(jdId) || jdId <= 0) continue;
      const reportId = Number(jd.reportId);
      if (reportJdIds.has(jdId) || (Number.isFinite(reportId) && reportId > 0 && reportNums.has(reportId))) continue;
      if (!String(jd.body || "").trim() || !String(jd.company || "").trim()) continue;
      reports.push({
        id: -jdId,
        reportNum: Number.isFinite(reportId) && reportId > 0 ? reportId : 0,
        company: String(jd.company || ""),
        role: String(jd.role || ""),
        date: String(jd.createdAt || ""),
        archetype: "",
        overallScore: 0,
        legitimacy: "",
        blocks: { a: "", b: "", c: "", d: "", e: "", f: "", g: "" },
        scores: { ...EMPTY_SCORES },
        keywords: [],
        createdAt: new Date(String(jd.createdAt || Date.now())),
        jdId,
        jdBody: String(jd.body || ""),
        reportStatus: "unevaluated",
      });
    }
  } catch {
    // The JD library is optional; report-backed targets still work.
  }
  return reports;
}
