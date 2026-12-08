import { describe, expect, it, vi } from "vitest";
import {
  DocumentExtractionError,
  extractResumeDocument,
  textFromJson,
  type DocumentExtractionDeps,
} from "@/lib/server/document-extraction";

const resumeText = [
  "张三 产品经理 5年海外社交与AI应用经验",
  "曾负责求职助手、JD评估、简历解析和面试准备等产品模块。",
  "工作经历包含需求调研、MVE验证、agent编排、评分系统和安全治理。",
].join("\n");

function deps(overrides: Partial<DocumentExtractionDeps> = {}): DocumentExtractionDeps {
  return {
    extractPdfText: vi.fn(async () => resumeText),
    extractDocxText: vi.fn(async () => resumeText),
    runOcr: vi.fn(async () => `${resumeText}\nOCR补全文本`),
    ...overrides,
  };
}

describe("resume document extraction boundary", () => {
  it("uses local PDF text extraction before OCR when the PDF already has usable text", async () => {
    const runOcr = vi.fn(async () => "should not be used");
    const result = await extractResumeDocument({
      buffer: Buffer.from("%PDF text resume"),
      filename: "resume.pdf",
      ext: "pdf",
      deps: deps({ runOcr }),
    });

    expect(result.method).toBe("pdf_text");
    expect(result.text).toContain("求职助手");
    expect(runOcr).not.toHaveBeenCalled();
  });

  it("falls back to OCR when a PDF has no usable embedded text", async () => {
    const runOcr = vi.fn(async () => `${resumeText}\n来自扫描件OCR`);
    const result = await extractResumeDocument({
      buffer: Buffer.from("%PDF scanned resume"),
      filename: "scan.pdf",
      ext: "pdf",
      deps: deps({
        extractPdfText: vi.fn(async () => "   "),
        runOcr,
      }),
    });

    expect(result.method).toBe("ocr");
    expect(result.fallbackReason).toBe("document_text_empty");
    expect(result.text).toContain("扫描件OCR");
    expect(runOcr).toHaveBeenCalledOnce();
  });

  it("maps OCR timeout into a structured ocr_timeout error", async () => {
    const timeout = new Error("operation timed out");
    timeout.name = "TimeoutError";

    await expect(
      extractResumeDocument({
        buffer: Buffer.from("%PDF scanned resume"),
        filename: "scan.pdf",
        ext: "pdf",
        deps: deps({
          extractPdfText: vi.fn(async () => ""),
          runOcr: vi.fn(async () => {
            throw timeout;
          }),
        }),
      }),
    ).rejects.toMatchObject({
      code: "ocr_timeout",
      status: 504,
    });
  });

  it("surfaces a PDF parser failure as file_corrupt instead of empty text or OCR", async () => {
    const runOcr = vi.fn(async () => "should not be used");
    const parseFailure = await extractResumeDocument({
      buffer: Buffer.from("broken pdf bytes"),
      filename: "broken.pdf",
      ext: "pdf",
      deps: deps({
        extractPdfText: vi.fn(async () => {
          throw new Error("Invalid PDF structure");
        }),
        runOcr,
      }),
    }).catch((error: unknown) => error);

    expect(parseFailure).toBeInstanceOf(DocumentExtractionError);
    expect(parseFailure).toMatchObject({
      code: "file_corrupt",
      diagnostics: { parseError: "Invalid PDF structure" },
    });
    expect(runOcr).not.toHaveBeenCalled();
  });

  it("keeps DOCX on mammoth text extraction when mammoth returns usable text", async () => {
    const runOcr = vi.fn(async () => "should not be used");
    const extractDocxText = vi.fn(async () => resumeText);

    const result = await extractResumeDocument({
      buffer: Buffer.from("docx bytes"),
      filename: "resume.docx",
      ext: "docx",
      deps: deps({ extractDocxText, runOcr }),
    });

    expect(result.method).toBe("docx_text");
    expect(result.text).toContain("JD评估");
    expect(extractDocxText).toHaveBeenCalledOnce();
    expect(runOcr).not.toHaveBeenCalled();
  });

  it("reports a corrupt DOCX instead of pretending it had no text", async () => {
    await expect(
      extractResumeDocument({
        buffer: Buffer.from("not a zip"),
        filename: "fake.docx",
        ext: "docx",
        deps: deps({
          extractDocxText: vi.fn(async () => {
            throw new Error("Can't find end of central directory");
          }),
        }),
      }),
    ).rejects.toMatchObject({ code: "file_corrupt" });
  });

  it("rejects a zero-byte file with the empty-file message", async () => {
    await expect(
      extractResumeDocument({
        buffer: Buffer.alloc(0),
        filename: "empty.pdf",
        ext: "pdf",
        deps: deps(),
      }),
    ).rejects.toMatchObject({
      code: "document_text_empty",
      userMessage: expect.stringContaining("文件为空"),
    });
  });

  it("returns ocr_not_configured for a scanned PDF when no OCR executable is configured", async () => {
    vi.stubEnv("PADDLEOCR_EXECUTABLE", "");
    try {
      await expect(
        extractResumeDocument({
          buffer: Buffer.from("%PDF scanned resume"),
          filename: "scan.pdf",
          ext: "pdf",
          deps: {
            extractPdfText: vi.fn(async () => "   "),
          },
        }),
      ).rejects.toMatchObject({
        code: "ocr_not_configured",
        userMessage: expect.stringContaining("OCR"),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails legacy .doc clearly when no local converter is configured", async () => {
    await expect(
      extractResumeDocument({
        buffer: Buffer.from("legacy doc bytes"),
        filename: "resume.doc",
        ext: "doc",
        deps: deps(),
      }),
    ).rejects.toMatchObject({
      code: "doc_conversion_unavailable",
    });
  });

  it("reads PaddleOCR recognition text from nested JSON payloads", () => {
    const payload = JSON.stringify({
      result: {
        pages: [
          { rec_texts: ["张三", "产品经理"], rec_scores: [0.99, 0.98] },
          { rec_texts: ["五年经验"] },
        ],
      },
    });

    expect(textFromJson(payload)).toBe(["张三", "产品经理", "五年经验"].join("\n"));
  });
});
