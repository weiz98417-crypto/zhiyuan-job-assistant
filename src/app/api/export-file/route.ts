import { NextResponse } from "next/server";
import { writeFileSync, mkdirSync, existsSync, readFileSync, statSync } from "fs";
import { resolve } from "path";
import { createHash } from "crypto";
import { markdownToSafeHtml, escapeHtmlText } from '@/lib/server-markdown';
import { getCurrentUser } from "@/lib/auth";
import { legacyExportDirectory, resolveLegacyExportPath } from "@/lib/server/legacy-export-store";

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function isAuthError(error: unknown): boolean {
  return error instanceof Error && [
    "Not authenticated",
    "Invalid or expired token",
    "Token has been revoked",
  ].includes(error.message);
}

function unauthorized() {
  return NextResponse.json({ success: false, error: "未登录或登录已失效" }, { status: 401 });
}

function verifyWrittenFile(filePath: string, expectedContent: string) {
  if (!existsSync(filePath)) return { ok: false, size: 0, sha256: "" };
  const buffer = readFileSync(filePath);
  const expected = Buffer.from(expectedContent, "utf-8");
  const size = statSync(filePath).size;
  const hash = sha256(buffer);
  return {
    ok: size > 0 && size === expected.length && hash === sha256(expected),
    size,
    sha256: hash,
  };
}

// POST — save exported file to output/ directory and return download path
export async function POST(request: Request) {
  try {
    // 这条路径没有 Run 与归属上下文，只能按登录用户隔离：写入谁的空间、之后也只有谁能下载。
    const user = await getCurrentUser();
    const { content, filename, format } = await request.json();

    if (!content || typeof content !== "string" || content.length === 0) {
      return NextResponse.json({ success: false, error: "content is required" }, { status: 400 });
    }
    if (!filename || typeof filename !== "string") {
      return NextResponse.json({ success: false, error: "filename is required" }, { status: 400 });
    }

    const ext = format === "html" ? "html" : format === "txt" ? "txt" : "md";
    const safeBaseName = filename.replace(/[\\/:*?"<>|]/g, "-").replace(/\.\./g, "").trim();
    if (!safeBaseName || safeBaseName.startsWith(".")) {
      return NextResponse.json({ success: false, error: "filename is invalid" }, { status: 400 });
    }
    const fullName = `${safeBaseName}.${ext}`;
    const outputDir = resolve(process.cwd(), "output");
    const userDir = legacyExportDirectory(outputDir, user.userId);
    mkdirSync(userDir, { recursive: true });

    // Save original format
    const filePath = resolve(userDir, fullName);
    writeFileSync(filePath, content, "utf-8");

    // Always generate a companion .html with proper markdown→HTML conversion
    const htmlName = `${safeBaseName}.html`;
    const htmlPath = resolve(userDir, htmlName);
    const htmlBody = markdownToSafeHtml(content);
    const htmlDoc = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtmlText(safeBaseName)}</title>
<style>
  body { font-family: "Microsoft YaHei","PingFang SC",sans-serif; max-width:840px; margin:40px auto; padding:24px; color:#333; line-height:1.7; }
  h1 { font-size:1.5em; border-bottom:2px solid #2563eb; padding-bottom:8px; }
  h2 { font-size:1.15em; margin-top:28px; color:#1e40af; }
  h3 { font-size:1.05em; margin-top:20px; }
  table { border-collapse:collapse; width:100%; margin:12px 0; font-size:0.92em; }
  th, td { border:1px solid #ddd; padding:8px 12px; text-align:left; }
  th { background:#f0f4ff; font-weight:600; }
  blockquote { border-left:3px solid #2563eb; padding-left:12px; color:#555; margin:12px 0; }
  hr { border:none; border-top:1px solid #ddd; margin:24px 0; }
  code { background:#f0f0f0; padding:2px 6px; border-radius:3px; font-size:0.9em; }
  pre { background:#f5f5f5; padding:16px; border-radius:6px; overflow-x:auto; font-size:0.85em; line-height:1.5; }
  pre code { background:none; padding:0; }
  li { margin:4px 0; }
  @media print { body { margin:0; padding:20px; } }
</style>
</head>
<body>
${htmlBody}
</body>
</html>`;
    writeFileSync(htmlPath, htmlDoc, "utf-8");

    const fileVerification = verifyWrittenFile(filePath, content);
    const htmlVerification = verifyWrittenFile(htmlPath, htmlDoc);
    if (!fileVerification.ok || !htmlVerification.ok) {
      return NextResponse.json({
        success: false,
        error: "导出文件写入后回读校验失败，已阻止成功提示",
        data: { fileVerification, htmlVerification, readBackVerified: false },
      }, { status: 500 });
    }

    const downloadUrl = `/api/export-file?file=${encodeURIComponent(fullName)}&html=${encodeURIComponent(htmlName)}`;
    return NextResponse.json({
      success: true,
      data: {
        filename: fullName,
        downloadUrl,
        htmlDownloadUrl: `/api/export-file?file=${encodeURIComponent(htmlName)}`,
        size: fileVerification.size,
        sha256: fileVerification.sha256,
        htmlSize: htmlVerification.size,
        htmlSha256: htmlVerification.sha256,
        readBackVerified: true,
      },
    });
  } catch (err) {
    if (isAuthError(err)) return unauthorized();
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
  }
}

// GET — serve the file for download
export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    const url = new URL(request.url);
    const file = url.searchParams.get("file");
    if (!file) {
      return NextResponse.json({ success: false, error: "file param required" }, { status: 400 });
    }

    // 只接受纯文件名，并解析到当前用户自己的导出目录内；不再靠“替换 ../”来防目录穿越。
    let filePath: string;
    let safeName: string;
    try {
      filePath = resolveLegacyExportPath(resolve(process.cwd(), "output"), user.userId, file);
      safeName = file;
    } catch {
      return NextResponse.json({ success: false, error: "文件名无效" }, { status: 400 });
    }

    if (!existsSync(filePath)) {
      return NextResponse.json({ success: false, error: "file not found" }, { status: 404 });
    }

    const buffer = readFileSync(filePath);
    const ext = safeName.split(".").pop() || "md";
    const hash = sha256(buffer);

    const mime: Record<string, string> = {
      md: "text/markdown;charset=utf-8",
      html: "text/html;charset=utf-8",
      txt: "text/plain;charset=utf-8",
    };

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": mime[ext] || "application/octet-stream",
        "Content-Disposition": `attachment; filename="${safeName}"`,
        "Content-Length": String(buffer.length),
        "X-Content-SHA256": hash,
      },
    });
  } catch (err) {
    if (isAuthError(err)) return unauthorized();
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
  }
}

