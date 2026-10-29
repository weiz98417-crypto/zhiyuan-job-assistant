import { normalizeReportBlocks, parseJsonValue } from "@/lib/report-normalize";

const BLOCK_KEYS = ["a", "b", "c", "d", "e", "f", "g"] as const;
export class ReportContentError extends Error {
  readonly code = "REPORT_UNREADABLE";
  constructor() { super("报告正文无法读取，请重试或从原始 JD 重新生成报告。"); this.name = "ReportContentError"; }
}

export function readReportContent(stored: unknown) {
  let parsed = stored;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed); } catch { throw new ReportContentError(); }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ReportContentError();
  const source = parsed as Record<string, unknown>;
  for (const key of BLOCK_KEYS) {
    const value = source[key];
    if (value === undefined || value === null) continue;
    if (typeof value === "string") continue;
    if (typeof value !== "object" || Array.isArray(value) || typeof (value as { content?: unknown }).content !== "string") throw new ReportContentError();
  }
  const blocks = normalizeReportBlocks(source);
  const missingBlocks = BLOCK_KEYS.filter((key) => !blocks[key].trim());
  if (missingBlocks.length === BLOCK_KEYS.length) throw new ReportContentError();
  return { blocks, rawBlocks: source, missingBlocks, state: missingBlocks.length ? "partial" as const : "complete" as const };
}

export function validReportNumber(value: string): boolean {
  // report_num is a PostgreSQL INTEGER, including for legacy report links.
  return /^[1-9]\d*$/.test(value) && Number(value) <= 2_147_483_647;
}

export function readReportKeywords(stored: unknown): string[] {
  const parsed = parseJsonValue<unknown>(stored, []);
  return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
}
