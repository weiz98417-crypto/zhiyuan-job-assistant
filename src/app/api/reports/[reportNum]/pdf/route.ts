import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readExportArtifact } from "@/lib/server/export-artifact-service";
import { createReportPdfArtifact } from "@/lib/server/report-pdf-service";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { ReportContentError, validReportNumber } from "@/lib/report-content";

export async function GET(_request: Request, { params }: { params: Promise<{ reportNum: string }> }) {
  try {
    const { reportNum } = await params;
    const user = await getCurrentUser();
    if (!validReportNumber(reportNum)) return NextResponse.json({ success: false, error: "报告编号无效" }, { status: 400 });
    const principal = { userId: user.userId };
    const artifact = await createReportPdfArtifact(principal, Number(reportNum));
    const readBack = await readExportArtifact(principal, artifact.artifactId);
    if (!readBack) {
      return NextResponse.json(
        { success: false, error: "PDF 生成后校验失败，已阻止空文件下载" },
        { status: 500 },
      );
    }
    return new NextResponse(new Uint8Array(readBack.bytes), {
      headers: {
        "Content-Type": artifact.contentType,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
        "Content-Length": String(artifact.size),
        "X-Content-SHA256": artifact.sha256,
        "X-Agent-Artifact-Id": artifact.artifactId,
      },
    });
  } catch (error) {
    if (isAuthenticationError(error)) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof Error && error.message === "报告不存在") {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    if (error instanceof ReportContentError) return NextResponse.json({ success: false, code: error.code, error: error.message }, { status: 422 });
    console.error("[reports] PDF generation failed", error);
    return NextResponse.json({ success: false, error: "PDF 生成失败，请稍后重试。" }, { status: 500 });
  }
}
