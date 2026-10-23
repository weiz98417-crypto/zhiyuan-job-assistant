import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
export async function POST(_request: Request, _context: { params: Promise<{ id: string }> }) {
  try {
    await getCurrentUser();
    return NextResponse.json({ success: false, code: "approval_required",
      error: "请在对话中申请应用该提案，并批准对应确认卡；正式简历仅由 Worker 在批准后更新。",
    }, { status: 409 });
  } catch (err) {
    if (err instanceof Error && err.message === "Not authenticated") {
      return NextResponse.json({ success: false, error: "未登录" }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: "无法验证当前登录状态" }, { status: 500 });
  }
}
