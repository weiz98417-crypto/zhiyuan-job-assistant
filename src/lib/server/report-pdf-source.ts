import type { ReportRow } from "@/lib/server-data-types";
import type { ExportArtifactSource } from "@/lib/server/export-artifact-service";
import { hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";

export function reportPdfSource(report: ReportRow): ExportArtifactSource {
  return { type: "jd_report", reportNum: report.report_num, snapshotHash: hashToolInput({
    reportNum: report.report_num, company: report.company, role: report.role,
    blocks: JSON.parse(report.blocks_json), sourceHash: report.source_hash || "" }) };
}
