import { chromium } from "playwright";
import { findChromiumOptional } from "@/lib/server/chromium";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDataRepositories } from "@/lib/data-repositories";
import {
  createBinaryExportArtifact,
  type ExportArtifactRecord,
} from "@/lib/server/export-artifact-service";
import { markdownToSafeHtml } from "@/lib/server-markdown";
import type { ReportRow } from "@/lib/server-data-types";
import { formatFivePointScore } from "@/lib/score-scale";
import { reportPdfSource } from "@/lib/server/report-pdf-source";
import { readReportContent, readReportKeywords, validReportNumber } from "@/lib/report-content";

const BLOCK_LABELS: Record<string, string> = {
  a: "A 职位概览",
  b: "B 简历匹配",
  c: "C 职级与策略",
  d: "D 薪资与市场",
  e: "E 定制化方案",
  f: "F 面试准备",
  g: "G 合法性与风险",
};

export interface ReportPdfArtifact extends ExportArtifactRecord {
  reportNum: number;
  company: string;
  role: string;
}

export async function createReportPdfArtifact(
  principal: ExecutionPrincipal,
  reportNum: number,
): Promise<ReportPdfArtifact> {
  if (!validReportNumber(String(reportNum))) throw new Error("报告编号无效");
  const report = await getDataRepositories().reports.get(reportNum, principal.userId);
  if (!report) throw new Error("报告不存在");
  const content = readReportContent(report.blocks_json);

  const browser = await chromium.launch({
    headless: true,
    ...(findChromiumOptional() ? { executablePath: findChromiumOptional() } : {}),
    args: ["--no-sandbox", "--disable-gpu", "--disable-setuid-sandbox"],
  });
  let pdf: Buffer;
  try {
    const page = await browser.newPage();
    await page.setContent(buildReportHtml(report, content), { waitUntil: "load", timeout: 30_000 });
    await Promise.race([
      page.evaluate(() => document.fonts.ready),
      new Promise((resolve) => setTimeout(resolve, 3_000)),
    ]);
    pdf = Buffer.from(await page.pdf({
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<div></div>",
      footerTemplate: "<div style='width:100%;font-size:8px;color:#6b7280;text-align:center;'>第 <span class='pageNumber'></span> / <span class='totalPages'></span> 页</div>",
      margin: { top: "14mm", right: "12mm", bottom: "16mm", left: "12mm" },
    }));
  } finally {
    await browser.close();
  }

  const filename = `report-${report.report_num}-${report.company}-${report.role}.pdf`;
  const artifact = await createBinaryExportArtifact(principal, {
    bytes: pdf,
    filename,
    format: "pdf",
    contentType: "application/pdf",
    source: reportPdfSource(report),
  });
  return {
    ...artifact,
    reportNum: report.report_num,
    company: report.company,
    role: report.role,
  };
}

function buildReportHtml(report: ReportRow, content: ReturnType<typeof readReportContent>): string {
  const rawBlocks = content.rawBlocks;
  const keywords = readReportKeywords(report.keywords_json);
  const sections = Object.entries(BLOCK_LABELS)
    .map(([key, label]) => {
      const body = content.blocks[key as keyof typeof content.blocks];
      if (!body.trim()) return "";
      const score = blockScore(rawBlocks[key]);
      return `<section class="block"><div class="block-title"><h2>${label}</h2>${score == null ? "" : `<span>${formatFivePointScore(score)}</span>`}</div><div class="markdown">${markdownToSafeHtml(body)}</div></section>`;
    })
    .join("");

  const warning = content.state === "partial" ? `<p role="status">报告正文不完整，缺少 ${content.missingBlocks.map((key) => key.toUpperCase()).join("、")} 板块；以下仅导出已有正文。</p>` : "";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>${escapeHtml(report.company)} - ${escapeHtml(report.role)} JD评估报告</title><style>
    @page { size: A4; margin: 16mm 14mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #1f2937; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif; font-size: 11px; line-height: 1.55; background: #fff; }
    .cover { border-bottom: 2px solid #111827; padding-bottom: 12px; margin-bottom: 16px; }
    h1 { font-size: 24px; line-height: 1.2; margin: 0 0 8px; }
    .meta { display: flex; flex-wrap: wrap; gap: 8px; color: #4b5563; }
    .pill { border: 1px solid #d1d5db; border-radius: 999px; padding: 3px 8px; }
    .keywords { margin-top: 10px; color: #4b5563; }
    .block { break-inside: avoid; page-break-inside: avoid; margin: 0 0 16px; }
    .block-title { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #111827; margin-bottom: 8px; padding-bottom: 4px; }
    h2 { font-size: 15px; margin: 0; }
    h3 { font-size: 13px; margin: 12px 0 6px; }
    h4 { font-size: 12px; margin: 10px 0 4px; }
    p { margin: 5px 0; }
    ul, ol { margin: 5px 0 7px 18px; padding: 0; }
    li { margin: 2px 0; }
    table { width: 100%; border-collapse: collapse; margin: 8px 0 10px; table-layout: auto; break-inside: avoid; }
    th, td { border: 1px solid #9ca3af; padding: 5px 6px; vertical-align: top; word-break: break-word; }
    th { background: #f3f4f6; color: #111827; font-weight: 700; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    code { background: #f3f4f6; padding: 1px 3px; border-radius: 3px; }
    pre { background: #f3f4f6; padding: 8px; overflow-wrap: break-word; white-space: pre-wrap; }
    blockquote { margin: 8px 0; padding: 6px 10px; border-left: 3px solid #6b7280; background: #f9fafb; }
  </style></head><body><header class="cover"><h1>${escapeHtml(report.company)} - ${escapeHtml(report.role)}</h1><div class="meta"><span class="pill">报告 #${report.report_num}</span><span class="pill">日期 ${escapeHtml(report.date)}</span><span class="pill">总分 ${formatFivePointScore(report.overall_score)}</span>${report.archetype ? `<span class="pill">${escapeHtml(report.archetype)}</span>` : ""}</div>${keywords.length ? `<div class="keywords">关键词：${keywords.map(escapeHtml).join("、")}</div>` : ""}${warning}</header>${sections}</body></html>`;
}

function blockScore(value: unknown): number | null {
  return value && typeof value === "object" && typeof (value as { score?: unknown }).score === "number"
    ? (value as { score: number }).score
    : null;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
