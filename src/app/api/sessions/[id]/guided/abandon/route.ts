import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { abandonGuidedSessionForUser } from "@/lib/server/guided-session-abandon";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    let user;
    try {
      user = await getCurrentUser();
    } catch (error) {
      if (!isAuthenticationError(error)) throw error;
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
      return NextResponse.json({ success: false, error: "Invalid session id" }, { status: 400 });
    }
    const result = await abandonGuidedSessionForUser(user.userId, Number(id));
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Session not found") {
      return NextResponse.json({ success: false, error: "Session not found" }, { status: 404 });
    }
    console.error("[sessions] guided abandon failed", error);
    return NextResponse.json({ success: false, error: "退出引导流程失败，请稍后重试。" }, { status: 500 });
  }
}
