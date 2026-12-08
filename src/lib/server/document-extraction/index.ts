export { extractResumeDocument, type ExtractResumeDocumentInput } from "./extract-resume-document";
export { extractPdfText, normalizeExtractedText } from "./pdf-text";
export { extractDocxText } from "./docx-text";
export { getOcrArgs, getOcrHealth, getOcrTimeoutMs, runOcr, textFromJson, type OcrHealth } from "./paddle-ocr";
export {
  DocumentExtractionError,
  defaultUserMessage,
  statusForCode,
  type DocumentExtractionDeps,
  type DocumentExtractionDiagnostics,
  type DocumentExtractionErrorCode,
  type DocumentExtractionMethod,
  type DocumentExtractionResult,
  type LegacyDocConversionResult,
  type OcrInput,
} from "./types";
