import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeExtractedText } from "./pdf-text";
import { DocumentExtractionError, type OcrInput } from "./types";

const DEFAULT_OCR_TIMEOUT_MS = 180_000;
const DEFAULT_OCR_ARGS = ["ocr", "-i", "{input}"];

export interface OcrHealth {
  configured: boolean;
  executable?: string;
  args: string[];
  timeoutMs: number;
  missing: string[];
}

export function getOcrTimeoutMs(): number {
  const raw = process.env.PADDLEOCR_TIMEOUT_MS || process.env.OCR_EXTRACTION_TIMEOUT_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_OCR_TIMEOUT_MS;
}

export function getOcrArgs(): string[] {
  const raw = process.env.PADDLEOCR_ARGS?.trim();
  if (!raw) return [...DEFAULT_OCR_ARGS];
  const parsed = parseArgs(raw);
  return parsed.length ? parsed : [...DEFAULT_OCR_ARGS];
}

export function getOcrHealth(): OcrHealth {
  const executable = process.env.PADDLEOCR_EXECUTABLE?.trim();
  const missing: string[] = [];
  if (!executable) missing.push("PADDLEOCR_EXECUTABLE");
  return {
    configured: missing.length === 0,
    executable,
    args: getOcrArgs(),
    timeoutMs: getOcrTimeoutMs(),
    missing,
  };
}

/**
 * Runs PaddleOCR for a document whose text layer is unusable (scan/empty/garbled).
 * The executable contract is intentionally thin: it receives `{input}` and may write
 * JSON/TXT results under `{output}`; stdout JSON is also accepted.
 */
export async function runOcr(input: OcrInput): Promise<string> {
  const health = getOcrHealth();
  if (!health.configured || !health.executable) {
    throw new DocumentExtractionError({
      code: "ocr_not_configured",
      message: `PaddleOCR is not configured: ${health.missing.join(", ")}`,
      diagnostics: { ocrUsed: true },
    });
  }

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "zhiyuan-ocr-"));
  const inputPath = path.join(tempRoot, safeFilename(input.filename, input.ext));
  const outputPath = path.join(tempRoot, "output");

  try {
    await writeFile(inputPath, input.buffer);
    const stdout = await execOcr({
      executable: health.executable,
      args: health.args,
      inputPath,
      outputPath,
      timeoutMs: health.timeoutMs,
    });
    const outputText = await readOcrOutputText(outputPath, stdout);
    const normalized = normalizeExtractedText(outputText);
    if (!normalized) {
      throw new DocumentExtractionError({
        code: "document_text_empty",
        message: "PaddleOCR output contained no usable text",
        diagnostics: { ocrUsed: true, textLength: 0 },
      });
    }
    return normalized;
  } catch (err) {
    if (err instanceof DocumentExtractionError) throw err;
    if (isTimeoutLike(err)) {
      throw new DocumentExtractionError({
        code: "ocr_timeout",
        message: "PaddleOCR timed out",
        diagnostics: { ocrUsed: true, timeoutMs: health.timeoutMs },
        cause: err,
      });
    }
    throw new DocumentExtractionError({
      code: "ocr_failed",
      message: err instanceof Error ? err.message : "PaddleOCR failed",
      diagnostics: { ocrUsed: true },
      cause: err,
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function execOcr(args: {
  executable: string;
  args: string[];
  inputPath: string;
  outputPath: string;
  timeoutMs: number;
}): Promise<string> {
  const childArgs = args.args
    .map((item) => item.replaceAll("{input}", args.inputPath).replaceAll("{output}", args.outputPath))
    .filter((item) => item.length > 0);

  const env = {
    ...process.env,
    PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: process.env.PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK || "True",
  };

  return new Promise<string>((resolve, reject) => {
    const child = spawn(args.executable, childArgs, {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      const timeout = new Error("PaddleOCR timed out");
      timeout.name = "TimeoutError";
      child.kill("SIGTERM");
      reject(timeout);
    }, args.timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk).slice(0, 200_000);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk).slice(0, 20_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(new Error(`PaddleOCR exited with code ${code}: ${(stderr || stdout).slice(0, 1000)}`));
    });
  });
}

async function readOcrOutputText(outputPath: string, stdout: string): Promise<string> {
  const chunks: string[] = [];
  const fromStdout = textFromJson(stdout);
  if (fromStdout) chunks.push(fromStdout);
  for (const file of await listFiles(outputPath)) {
    if (!/\.(json|txt|md)$/i.test(file)) continue;
    const text = await readFile(file, "utf8").catch((error: unknown) => {
      console.warn("[paddle-ocr] unreadable OCR output file; continuing with other outputs", { file, error });
      return "";
    });
    if (!text.trim()) continue;
    chunks.push(/\.json$/i.test(file) ? textFromJson(text) || "" : text);
  }
  return chunks.filter((chunk) => chunk.trim()).join("\n\n");
}

/** Collects PaddleOCR recognition strings from a JSON payload of any nesting shape. */
export function textFromJson(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return "";
  }
  const lines: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if ((key === "rec_texts" || key === "rec_texts_list") && Array.isArray(item)) {
        item.forEach((text) => {
          if (typeof text === "string" && text.trim()) lines.push(text);
        });
        continue;
      }
      if ((key === "rec_text" || key === "text" || key === "content") && typeof item === "string") {
        if (item.trim()) lines.push(item);
        continue;
      }
      visit(item);
    }
  };
  visit(parsed);
  return lines.join("\n");
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const child = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFiles(child));
    } else if (entry.isFile()) {
      files.push(child);
    }
  }
  return files;
}

function parseArgs(raw: string): string[] {
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      return [];
    }
  }
  return raw.split(/\s+/).filter(Boolean);
}

function safeFilename(filename: string, ext: string): string {
  const clean = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 120);
  if (clean.includes(".")) return clean;
  return `${clean || "resume"}.${ext || "pdf"}`;
}

function isTimeoutLike(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "TimeoutError" || /timed?\s*out|timeout/i.test(err.message);
}
