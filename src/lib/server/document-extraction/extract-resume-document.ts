import { isGarbledText } from "@/lib/agent/loop/text-quality";
import { extractDocxText as defaultExtractDocxText } from "./docx-text";
import { runOcr as defaultRunOcr, getOcrTimeoutMs } from "./paddle-ocr";
import { extractPdfText as defaultExtractPdfText, normalizeExtractedText } from "./pdf-text";
import {
  DocumentExtractionError,
  type DocumentExtractionDeps,
  type DocumentExtractionErrorCode,
  type DocumentExtractionResult,
  type LegacyDocConversionResult,
} from "./types";

const MIN_USABLE_TEXT_LENGTH = 40;

export interface ExtractResumeDocumentInput {
  buffer: Buffer;
  filename: string;
  ext?: string;
  deps?: DocumentExtractionDeps;
}

export async function extractResumeDocument(input: ExtractResumeDocumentInput): Promise<DocumentExtractionResult> {
  const ext = normalizeExt(input.ext || input.filename);
  const deps = input.deps || {};

  if (input.buffer.length === 0) {
    throw new DocumentExtractionError({
      code: "document_text_empty",
      message: "Uploaded document is empty",
      userMessage: "文件为空（0 字节），请重新选择或另存后上传。",
      diagnostics: { fileType: ext, bytes: 0, textLength: 0, ocrUsed: false },
    });
  }

  if (ext === "txt" || ext === "md") {
    const text = normalizeExtractedText(new TextDecoder().decode(input.buffer));
    ensureUsableText(text, ext, input.buffer.length);
    return result("text", text, ext, input.buffer.length, false);
  }

  if (ext === "pdf") {
    const extractPdfText = deps.extractPdfText || defaultExtractPdfText;
    const text = normalizeExtractedText(await extractWithDiagnostics(
      () => extractPdfText(input.buffer),
      "PDF",
      ext,
      input.buffer.length,
    ));
    const unusableReason = getUnusableReason(text);
    if (!unusableReason) {
      return result("pdf_text", text, ext, input.buffer.length, false);
    }
    return extractViaOcr(input, ext, unusableReason, deps);
  }

  if (ext === "docx") {
    const extractDocxText = deps.extractDocxText || defaultExtractDocxText;
    const text = normalizeExtractedText(await extractWithDiagnostics(
      () => extractDocxText(input.buffer),
      "DOCX",
      ext,
      input.buffer.length,
    ));
    const unusableReason = getUnusableReason(text);
    if (!unusableReason) {
      return result("docx_text", text, ext, input.buffer.length, false);
    }
    // A DOCX carries its text in XML; if mammoth found none the file has no text
    // layer. OCR would need page rasterization, which is not a DOCX operation.
    throw new DocumentExtractionError({
      code: unusableReason,
      message: `DOCX has no usable text layer: ${unusableReason}`,
      diagnostics: { fileType: ext, bytes: input.buffer.length, textLength: text.length, ocrUsed: false },
    });
  }

  if (ext === "doc") {
    const converted = await convertLegacyDocIfAvailable(input.buffer, input.filename, deps);
    if (!converted) {
      throw new DocumentExtractionError({
        code: "doc_conversion_unavailable",
        message: "Legacy .doc conversion is not configured",
        diagnostics: { fileType: ext, bytes: input.buffer.length, ocrUsed: false },
      });
    }
    const convertedResult = await extractResumeDocument({
      buffer: converted.buffer,
      filename: converted.filename,
      ext: converted.ext,
      deps,
    });
    return {
      ...convertedResult,
      method: "doc_conversion",
      diagnostics: {
        ...convertedResult.diagnostics,
        fileType: ext,
      },
    };
  }

  throw new DocumentExtractionError({
    code: "unsupported_file_type",
    message: `Unsupported document extension: ${ext || "unknown"}`,
    diagnostics: { fileType: ext, bytes: input.buffer.length, ocrUsed: false },
  });
}

/** Parses with a real error trail instead of turning a failure into empty text. */
async function extractWithDiagnostics(
  operation: () => Promise<string>,
  label: string,
  ext: string,
  bytes: number,
): Promise<string> {
  try {
    return await operation();
  } catch (err) {
    if (err instanceof DocumentExtractionError) throw err;
    const parseError = describeError(err);
    console.error(`[document-extraction] ${label} parser failed: ${parseError}`);
    throw new DocumentExtractionError({
      code: "file_corrupt",
      message: `${label} parse failed: ${parseError}`,
      diagnostics: { fileType: ext, bytes, textLength: 0, ocrUsed: false, parseError },
      cause: err,
    });
  }
}

async function extractViaOcr(
  input: ExtractResumeDocumentInput,
  ext: string,
  fallbackReason: DocumentExtractionErrorCode,
  deps: DocumentExtractionDeps,
): Promise<DocumentExtractionResult> {
  const runOcr = deps.runOcr || defaultRunOcr;
  try {
    const text = normalizeExtractedText(await runOcr({
      buffer: input.buffer,
      filename: input.filename,
      ext,
      fallbackReason,
    }));
    ensureUsableText(text, ext, input.buffer.length, true, fallbackReason);
    return result("ocr", text, ext, input.buffer.length, true, fallbackReason);
  } catch (err) {
    if (err instanceof DocumentExtractionError) throw err;
    if (isTimeoutLike(err)) {
      throw new DocumentExtractionError({
        code: "ocr_timeout",
        message: "PaddleOCR timed out",
        diagnostics: {
          fileType: ext,
          bytes: input.buffer.length,
          ocrUsed: true,
          fallbackReason,
          timeoutMs: getOcrTimeoutMs(),
        },
        cause: err,
      });
    }
    throw new DocumentExtractionError({
      code: "ocr_failed",
      message: err instanceof Error ? err.message : "PaddleOCR failed",
      diagnostics: { fileType: ext, bytes: input.buffer.length, ocrUsed: true, fallbackReason },
      cause: err,
    });
  }
}

async function convertLegacyDocIfAvailable(
  buffer: Buffer,
  filename: string,
  deps: DocumentExtractionDeps,
): Promise<LegacyDocConversionResult | null> {
  if (!deps.convertLegacyDoc) return null;
  return deps.convertLegacyDoc(buffer, filename);
}

function result(
  method: DocumentExtractionResult["method"],
  text: string,
  ext: string,
  bytes: number,
  ocrUsed: boolean,
  fallbackReason?: DocumentExtractionErrorCode,
): DocumentExtractionResult {
  return {
    text,
    method,
    warnings: fallbackReason ? [`fallback:${fallbackReason}`] : [],
    fallbackReason,
    diagnostics: {
      fileType: ext,
      bytes,
      textLength: text.length,
      ocrUsed,
      fallbackReason,
      timeoutMs: ocrUsed ? getOcrTimeoutMs() : undefined,
    },
  };
}

function ensureUsableText(
  text: string,
  ext: string,
  bytes: number,
  ocrUsed = false,
  fallbackReason?: DocumentExtractionErrorCode,
): void {
  const reason = getUnusableReason(text);
  if (!reason) return;
  throw new DocumentExtractionError({
    code: reason,
    message: `Extracted text is not usable: ${reason}`,
    diagnostics: {
      fileType: ext,
      bytes,
      textLength: text.length,
      ocrUsed,
      fallbackReason,
    },
  });
}

function getUnusableReason(text: string): DocumentExtractionErrorCode | null {
  const trimmed = text.trim();
  if (trimmed.length < MIN_USABLE_TEXT_LENGTH) return "document_text_empty";
  if (isGarbledText(trimmed)) return "document_text_garbled";
  return null;
}

function normalizeExt(value: string): string {
  const suffix = value.includes(".") ? value.split(".").pop() : value;
  return (suffix || "").toLowerCase().replace(/^\./, "");
}

function describeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/\s+/g, " ").slice(0, 200);
}

function isTimeoutLike(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "TimeoutError" || /timed?\s*out|timeout/i.test(err.message);
}
