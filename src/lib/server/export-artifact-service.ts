import { createHash, randomUUID } from "crypto";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import path from "path";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { markdownToSafeHtml } from "@/lib/server-markdown";
import { assertAgentWriteAllowed } from "@/lib/server/agent-write-authorization";

export type ExportArtifactFormat = "md" | "html" | "txt" | "pdf";

export interface CreateExportArtifactInput {
  content: string;
  filename: string;
  format?: string;
}

export interface CreateBinaryExportArtifactInput {
  bytes: Buffer | Uint8Array;
  filename: string;
  format: "pdf";
  contentType: "application/pdf";
  source?: ExportArtifactSource;
}

export interface ExportArtifactSource {
  type: "jd_report";
  reportNum: number;
  snapshotHash: string;
}

export interface ExportArtifactRecord {
  artifactId: string;
  userId: string;
  filename: string;
  format: ExportArtifactFormat;
  contentType: string;
  size: number;
  sha256: string;
  readBackVerified: boolean;
  downloadUrl: string;
  createdAt: string;
  source?: ExportArtifactSource;
}

export interface ReadExportArtifactResult {
  record: ExportArtifactRecord;
  bytes: Buffer;
}

export async function createExportArtifact(
  principal: ExecutionPrincipal,
  input: CreateExportArtifactInput,
  options: { rootDir?: string } = {},
): Promise<ExportArtifactRecord> {
  // N-20: 模型常把 CNY 金额比较写成“美元对比”。这是标签笔误，不是用户内容，
  // 统一改成中性的“金额对比/金额差额”。
  const content = normalizeExportWording(input.content);
  if (!content.trim()) throw new Error("content is required");
  const baseName = sanitizeFilename(input.filename);
  if (!baseName) throw new Error("filename is invalid");
  const format = normalizeFormat(input.format);
  if (format === "pdf") {
    const isAlreadyHtml = /^\s*<(!DOCTYPE|html|head|body)/i.test(content.trim());
    const html = isAlreadyHtml ? content : wrapPrintableHtml(baseName, markdownToSafeHtml(content));
    const pdfBytes = await renderHtmlToPdf(html);
    return createBinaryExportArtifact(principal, {
      bytes: pdfBytes,
      filename: `${baseName}.pdf`,
      format: "pdf",
      contentType: "application/pdf",
    }, options);
  }
  const rendered = format === "html"
    ? wrapPrintableHtml(baseName, markdownToSafeHtml(content))
    : content;
  const bytes = Buffer.from(rendered, "utf8");
  const filename = `${baseName}.${format}`;
  return persistExportArtifact(principal, {
    bytes,
    filename,
    format,
    contentType: contentType(format),
  }, options);
}

export async function createBinaryExportArtifact(
  principal: ExecutionPrincipal,
  input: CreateBinaryExportArtifactInput,
  options: { rootDir?: string } = {},
): Promise<ExportArtifactRecord> {
  const bytes = Buffer.from(input.bytes);
  const filename = sanitizeFilename(input.filename);
  if (!filename) throw new Error("filename is invalid");
  if (bytes.length <= 4 || bytes.subarray(0, 4).toString("utf8") !== "%PDF") {
    throw new Error("PDF artifact verification failed");
  }
  return persistExportArtifact(principal, {
    bytes,
    filename: filename.toLowerCase().endsWith(".pdf") ? filename : `${filename}.pdf`,
    format: input.format,
    contentType: input.contentType,
    source: input.source,
  }, options);
}

async function persistExportArtifact(
  principal: ExecutionPrincipal,
  input: {
    bytes: Buffer;
    filename: string;
    format: ExportArtifactFormat;
    contentType: string;
    source?: ExportArtifactSource;
  },
  options: { rootDir?: string },
): Promise<ExportArtifactRecord> {
  await assertAgentWriteAllowed("file", "file", principal.userId);
  const contentHash = hash(input.bytes);
  // Export is a business operation, not a new UUID each time. Identical user +
  // filename + content must return the same artifact, so a retry cannot create two
  // "v1" files with the same name and different URLs.
  const artifactId = deterministicArtifactId(principal.userId, input.filename, contentHash);
  const rootDir = artifactRoot(options.rootDir);
  const existing = await readExportArtifact(principal, artifactId, { rootDir });
  if (existing && existing.record.sha256 === contentHash && existing.bytes.length === input.bytes.length) {
    return { ...existing.record, readBackVerified: true };
  }
  await mkdir(rootDir, { recursive: true });
  const record: ExportArtifactRecord = {
    artifactId,
    userId: principal.userId,
    filename: input.filename,
    format: input.format,
    contentType: input.contentType,
    size: input.bytes.length,
    sha256: contentHash,
    readBackVerified: false,
    downloadUrl: `/api/agent/artifacts/${artifactId}`,
    createdAt: new Date().toISOString(),
    ...(input.source ? { source: input.source } : {}),
  };
  const contentPath = artifactContentPath(rootDir, artifactId, input.format);
  const metadataPath = artifactMetadataPath(rootDir, artifactId);
  const temporaryContent = `${contentPath}.tmp`;
  const temporaryMetadata = `${metadataPath}.tmp`;
  await writeFile(temporaryContent, input.bytes);
  await writeFile(temporaryMetadata, JSON.stringify(record), "utf8");
  await rename(temporaryContent, contentPath);
  await rename(temporaryMetadata, metadataPath);
  const readBack = await readExportArtifact(principal, artifactId, { rootDir });
  if (!readBack || readBack.record.sha256 !== hash(readBack.bytes) || readBack.bytes.length !== input.bytes.length) {
    throw new Error("export artifact read-back verification failed");
  }
  record.readBackVerified = true;
  await writeFile(metadataPath, JSON.stringify(record), "utf8");
  return record;
}

export async function readExportArtifact(
  principal: ExecutionPrincipal,
  artifactId: string,
  options: { rootDir?: string } = {},
): Promise<ReadExportArtifactResult | null> {
  if (!/^[a-f0-9-]{36}$/i.test(artifactId)) return null;
  const rootDir = artifactRoot(options.rootDir);
  try {
    const record = JSON.parse(await readFile(artifactMetadataPath(rootDir, artifactId), "utf8")) as ExportArtifactRecord;
    if (record.artifactId !== artifactId || record.userId !== principal.userId) return null;
    const bytes = await readFile(artifactContentPath(rootDir, artifactId, record.format));
    if (bytes.length !== record.size || hash(bytes) !== record.sha256) return null;
    return { record, bytes };
  } catch {
    return null;
  }
}

function deterministicArtifactId(userId: string, filename: string, contentHash: string): string {
  const digest = hash(`${userId}\u0000${filename}\u0000${contentHash}`);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

function artifactRoot(override?: string): string {
  return path.resolve(override || process.env.AGENT_ARTIFACT_DIR || path.join(process.cwd(), "data", "agent-artifacts"));
}

function artifactContentPath(rootDir: string, artifactId: string, format: ExportArtifactFormat): string {
  return path.join(rootDir, `${artifactId}.${format}`);
}

function artifactMetadataPath(rootDir: string, artifactId: string): string {
  return path.join(rootDir, `${artifactId}.json`);
}

function normalizeFormat(value?: string): ExportArtifactFormat {
  if (value === "pdf" || value === "html" || value === "txt") return value;
  return "md";
}

/** 只修正明确的币种标签笔误，不改动用户/模型给出的金额与正文。 */
function normalizeExportWording(content: string): string {
  return content
    .replace(/美元对比/g, "金额对比")
    .replace(/美元差额/g, "金额差额");
}

function sanitizeFilename(value: string): string {
  return String(value || "").replace(/[\\/:*?"<>|]/g, "-").replace(/\.\./g, "").trim().slice(0, 120);
}

function contentType(format: ExportArtifactFormat): string {
  if (format === "pdf") return "application/pdf";
  if (format === "html") return "text/html;charset=utf-8";
  if (format === "txt") return "text/plain;charset=utf-8";
  return "text/markdown;charset=utf-8";
}

function hash(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function renderHtmlToPdf(html: string): Promise<Buffer> {
  const { chromium } = await import("playwright");
  const { findChromiumOptional } = await import("@/lib/server/chromium");
  const executablePath = findChromiumOptional();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox", "--disable-gpu", "--disable-setuid-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
    await Promise.race([
      page.evaluate(() => document.fonts.ready),
      new Promise((resolve) => setTimeout(resolve, 3_000)),
    ]);
    return Buffer.from(await page.pdf({
      format: "A4",
      margin: { top: "14mm", right: "14mm", bottom: "14mm", left: "14mm" },
      printBackground: true,
      displayHeaderFooter: false,
    }));
  } finally {
    await browser.close();
  }
}

function wrapPrintableHtml(title: string, body: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    body { font-family: "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif; max-width: 780px; margin: 0 auto; padding: 20px 24px; color: #1f2937; font-size: 13px; line-height: 1.65; }
    h1 { font-size: 20px; margin: 0 0 8px; padding-bottom: 6px; border-bottom: 2px solid #2563eb; color: #111827; }
    h2 { font-size: 15px; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e5e7eb; color: #1e3a8a; }
    h3 { font-size: 13.5px; margin: 12px 0 4px; color: #111827; }
    p { margin: 4px 0 8px; }
    ul, ol { margin: 4px 0 10px; padding-left: 20px; }
    li { margin: 3px 0; }
    hr { border: none; border-top: 1px solid #e5e7eb; margin: 14px 0; }
    table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 12px; }
    th, td { border: 1px solid #d1d5db; padding: 6px 8px; text-align: left; }
    th { background: #f3f4f6; font-weight: 600; }
    @media print { body { padding: 0; } }
  </style></head><body>${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
