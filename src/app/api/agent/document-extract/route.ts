import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { DocumentExtractionError, extractResumeDocument } from "@/lib/server/document-extraction";

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

const EXTENSIONS_BY_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/x-markdown": "md",
};

const SUPPORTED_EXTENSIONS = new Set(["pdf", "docx", "txt", "md"]);

export async function POST(request: Request) {
  try {
    await getCurrentUser();
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, error: "请上传文件" }, { status: 400 });
    }
    const ext = resolveExtension(file);
    if (!ext || !SUPPORTED_EXTENSIONS.has(ext)) {
      return NextResponse.json({ success: false, error: "请上传 PDF、DOCX、TXT 或 MD 文件" }, { status: 400 });
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      return NextResponse.json({ success: false, error: "文件大小需在 5MB 以内" }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ success: false, error: "文件为空（0 字节），请重新选择文件" }, { status: 400 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const formatError = validateFileSignature(ext, buffer);
    if (formatError) {
      return NextResponse.json({ success: false, error: formatError }, { status: 400 });
    }
    const result = await extractResumeDocument({ buffer, filename: file.name, ext });
    if (!result.text.trim()) {
      return NextResponse.json({ success: false, error: "文件没有可读取的文字，请粘贴正文继续" }, { status: 422 });
    }
    return NextResponse.json({ success: true, data: { text: result.text, method: result.method } });
  } catch (error) {
    if (error instanceof Error && (error.message === "Not authenticated" || error.message === "Invalid or expired token")) {
      return NextResponse.json({ success: false, error: "请重新登录后继续" }, { status: 401 });
    }
    if (error instanceof DocumentExtractionError) {
      return NextResponse.json({ success: false, error: error.userMessage, code: error.code }, { status: error.status });
    }
    console.error("[agent-document-extract] failed:", error);
    return NextResponse.json({ success: false, error: "文件读取失败，请粘贴文字继续" }, { status: 500 });
  }
}

function resolveExtension(file: File): string | null {
  const fromName = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
  if (fromName) return fromName;
  const fromMime = EXTENSIONS_BY_MIME[file.type];
  return fromMime || null;
}

function validateFileSignature(ext: string, buffer: Buffer): string | null {
  if (ext === "pdf" && buffer.subarray(0, 4).toString("ascii") !== "%PDF") {
    return "PDF 文件格式无效";
  }
  if (ext === "docx" && buffer.subarray(0, 2).toString("ascii") !== "PK") {
    return "DOCX 文件格式无效";
  }
  return null;
}
