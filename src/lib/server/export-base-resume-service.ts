import { getDataRepositories } from "@/lib/data-repositories";
import { canonicalResumeSectionsJson, stableResumeHash } from "@/lib/resume/document";
import { createBinaryExportArtifact, createExportArtifact, type ExportArtifactRecord } from "@/lib/server/export-artifact-service";
import { findChromiumRequired } from "@/lib/server/chromium";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export class BaseResumeExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseResumeExportError";
  }
}

export interface BaseResumeExportResult {
  versionId: string;
  contentHash: string;
  files: ExportArtifactRecord[];
  readBackVerified: true;
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function buildBaseResumeMarkdown(sections: Array<{ id: string; title: string; content: string }>): string {
  return [`# 基础简历`, ...sections.map((section) => `## ${section.title}\n${section.content}`)].join("\n\n");
}

export async function renderCvPdfBytes(sections: Array<{ id: string; title: string; content: string }>): Promise<Buffer> {
  const { chromium } = await import("playwright");
  const { buildCvHtml } = await import("@/lib/server/cv-pdf-html");
  const html = buildCvHtml({ sections });
  const browser = await chromium.launch({
    headless: true,
    executablePath: findChromiumRequired(),
    args: ["--no-sandbox", "--disable-gpu", "--disable-setuid-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
    await Promise.race([page.evaluate(() => document.fonts.ready), new Promise((resolve) => setTimeout(resolve, 5_000))]);
    const pdf = await page.pdf({
      format: "A4",
      margin: { top: "0.6in", bottom: "0.6in", left: "0.6in", right: "0.6in" },
      printBackground: true,
      displayHeaderFooter: false,
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export async function exportBaseResumeForAgent(
  principal: ExecutionPrincipal,
  input: { formats?: Array<"pdf" | "md"> } = {},
): Promise<BaseResumeExportResult> {
  const formats = input.formats?.length ? [...new Set(input.formats)] : ["pdf", "md"] as Array<"pdf" | "md">;
  const repositories = getDataRepositories();
  const cvRow = await repositories.cv.get(principal.userId);
  const cvData = parseObject(cvRow?.data_json);
  const versionId = typeof cvData.activeVersion === "string" ? cvData.activeVersion : "";
  const versions = cvData.versions && typeof cvData.versions === "object" && !Array.isArray(cvData.versions)
    ? cvData.versions as Record<string, { sections?: Array<{ id?: string; title?: string; content?: string }> }>
    : {};
  const activeSections = versionId ? versions[versionId]?.sections : undefined;
  if (!versionId || !Array.isArray(activeSections) || !activeSections.length) {
    throw new BaseResumeExportError("正式简历为空：请先批准并保存基础简历，再导出");
  }
  const sections = activeSections
    .filter((section): section is { id: string; title?: string; content: string } => typeof section.id === "string" && typeof section.content === "string")
    .map((section) => ({ id: section.id, title: section.title || section.id, content: section.content }));
  if (!sections.length) throw new BaseResumeExportError("正式简历没有可导出的板块内容");
  const contentHash = stableResumeHash(canonicalResumeSectionsJson(activeSections));
  const files: ExportArtifactRecord[] = [];
  if (formats.includes("md")) {
    files.push(await createExportArtifact(principal, {
      content: buildBaseResumeMarkdown(sections),
      filename: "基础简历",
      format: "md",
    }));
  }
  if (formats.includes("pdf")) {
    const bytes = await renderCvPdfBytes(sections);
    files.push(await createBinaryExportArtifact(principal, {
      bytes,
      filename: "基础简历",
      format: "pdf",
      contentType: "application/pdf",
    }));
  }
  if (!files.length || files.some((file) => !file.readBackVerified || file.size <= 0 || !file.sha256)) {
    throw new Error("导出文件读回校验失败");
  }
  return { versionId, contentHash, files, readBackVerified: true };
}
