import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  extractResumeDocument: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/server/document-extraction", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/server/document-extraction")>();
  return { ...original, extractResumeDocument: mocks.extractResumeDocument };
});

import { POST } from "@/app/api/agent/document-extract/route";
import { DocumentExtractionError } from "@/lib/server/document-extraction";

function pdfRequest(bytes = "%PDF-1.7 sample", type = "application/pdf"): Request {
  const formData = new FormData();
  formData.append("file", new File([bytes], "resume.pdf", { type }));
  return new Request("http://localhost/api/agent/document-extract", { method: "POST", body: formData });
}

function documentRequest(name: string, bytes: string, type: string): Request {
  const formData = new FormData();
  formData.append("file", new File([bytes], name, { type }));
  return new Request("http://localhost/api/agent/document-extract", { method: "POST", body: formData });
}

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("Agent read-only PDF extraction", () => {
  beforeEach(() => {
    mocks.getCurrentUser.mockReset().mockResolvedValue({ userId: "test-user" });
    mocks.extractResumeDocument.mockReset().mockResolvedValue({
      text: "五年产品经理经验，负责 JD 分析及求职助手产品。",
      method: "pdf_text",
    });
  });

  it("extracts text for this turn without invoking a CV import", async () => {
    const response = await POST(pdfRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.text).toContain("产品经理");
    expect(mocks.extractResumeDocument).toHaveBeenCalledWith(expect.objectContaining({
      filename: "resume.pdf",
      ext: "pdf",
    }));
  });

  it("rejects a mislabeled document before extraction", async () => {
    const response = await POST(pdfRequest("not really a PDF"));

    expect(response.status).toBe(400);
    expect(mocks.extractResumeDocument).not.toHaveBeenCalled();
  });

  it("keeps extraction failures recoverable by asking for pasted text", async () => {
    mocks.extractResumeDocument.mockRejectedValue(new DocumentExtractionError({
      code: "document_text_empty",
      message: "No readable text",
    }));

    const response = await POST(pdfRequest());
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain("粘贴简历文本");
  });

  it("rejects an empty extraction result rather than reporting a readable PDF", async () => {
    mocks.extractResumeDocument.mockResolvedValue({ text: "  ", method: "pdf_text" });

    const response = await POST(pdfRequest());
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.error).toContain("粘贴正文");
  });

  it("accepts DOCX, TXT and MD with the same extraction boundary", async () => {
    for (const [name, bytes, type] of [
      ["resume.docx", "PK\u0003\u0004docx bytes", DOCX_MIME],
      ["resume.txt", "plain resume text", "text/plain"],
      ["resume.md", "# resume", "text/markdown"],
    ] as const) {
      const response = await POST(documentRequest(name, bytes, type));
      expect(response.status).toBe(200);
      expect(mocks.extractResumeDocument).toHaveBeenLastCalledWith(expect.objectContaining({
        filename: name,
        ext: name.split(".").pop(),
      }));
    }
  });

  it("rejects an empty file with an empty-file message", async () => {
    const response = await POST(documentRequest("empty.pdf", "", "application/pdf"));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain("文件为空");
    expect(mocks.extractResumeDocument).not.toHaveBeenCalled();
  });

  it("rejects a DOCX whose signature is not a zip container", async () => {
    const response = await POST(documentRequest("fake.docx", "not a zip", DOCX_MIME));

    expect(response.status).toBe(400);
    expect(mocks.extractResumeDocument).not.toHaveBeenCalled();
  });

  it("requires an authenticated session", async () => {
    mocks.getCurrentUser.mockRejectedValue(new Error("Not authenticated"));

    const response = await POST(pdfRequest());

    expect(response.status).toBe(401);
    expect(mocks.extractResumeDocument).not.toHaveBeenCalled();
  });
});
