import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { CvWriteConflictError, getDataRepositories } from "@/lib/data-repositories";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";

export async function GET(request?: Request) {
  try {
    const user = await getCurrentUser();
    const includeSource = request ? new URL(request.url).searchParams.get("includeSource") === "1" : false;
    const data = await getAgentReadService().getCurrentResume(
      { userId: user.userId },
      { includeSource },
    );
    return NextResponse.json({ success: true, data });
  } catch (err) {
    if (err instanceof Error && err.message === "Not authenticated") {
      return NextResponse.json({ success: false, error: "未登录" }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const user = await getCurrentUser();
    const body = await request.json();
    const data = body?.data && typeof body.data === "object" ? body.data : body;
    const expectedActiveVersion = typeof body?.expectedActiveVersion === "string" ? body.expectedActiveVersion : "";
    const expectedBaseHash = typeof body?.expectedBaseHash === "string" ? body.expectedBaseHash : "";
    const expectedWriteToken = typeof body?.expectedWriteToken === "string" ? body.expectedWriteToken : "";
    const repositories = getDataRepositories();
    if (!expectedWriteToken) {
      return NextResponse.json({ success: false, code: "base_version_conflict", error: "缺少完整简历快照，请刷新页面后重试。" }, { status: 409 });
    }
    await repositories.cv.upsertIfCurrent(user.userId, data, {
      activeVersion: expectedActiveVersion, baseHash: expectedBaseHash, writeToken: expectedWriteToken,
    });
    const readBack = await repositories.cv.get(user.userId);
    if (!readBack?.data_json) throw new Error("CV 写入后读回失败");
    return NextResponse.json({ success: true, data: await getAgentReadService().getCurrentResume({ userId: user.userId }) });
  } catch (err) {
    if (err instanceof CvWriteConflictError) {
      return NextResponse.json({
        success: false,
        code: "base_version_conflict",
        error: "简历已在其他页面或 Agent 中更新，已阻止旧页面覆盖新内容。请刷新后重试。",
        data: { currentVersion: err.currentVersion, currentHash: err.currentHash },
      }, { status: 409 });
    }
    if (err instanceof Error && err.message === "Not authenticated") {
      return NextResponse.json({ success: false, error: "未登录" }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
  }
}
