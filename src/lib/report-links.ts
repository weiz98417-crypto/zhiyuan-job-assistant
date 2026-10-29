import { validReportNumber } from "@/lib/report-content";

export function reportDetailUrl(reportNum: number): string {
  if (!validReportNumber(String(reportNum))) throw new Error("报告编号无效");
  return `/evaluate/reports?report=${reportNum}`;
}

export function resolveReportDetailUrl(storedPath: string): string | null {
  try {
    const url = new URL(storedPath, "http://report.local");
    if (url.origin !== "http://report.local") return null;
    if (url.pathname === "/evaluate/reports") {
      const report = url.searchParams.get("report");
      return report && validReportNumber(report) ? reportDetailUrl(Number(report)) : null;
    }
    const pdf = /^\/api\/reports\/([1-9]\d*)\/pdf$/.exec(url.pathname);
    const legacy = /^\/reports\/(\d+)(?:-[^/]+)?\.md$/.exec(url.pathname);
    const identity = pdf?.[1] || legacy?.[1];
    return identity && validReportNumber(String(Number(identity))) ? reportDetailUrl(Number(identity)) : null;
  } catch { return null; }
}
