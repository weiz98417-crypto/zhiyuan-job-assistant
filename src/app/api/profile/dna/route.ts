import { NextResponse } from "next/server";
import { requireAuthenticated, isAuthenticationError } from "@/lib/security/auth-guards";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";

export async function GET() {
  try {
    const user = await requireAuthenticated();
    const summary = await getAgentReadService().getProfileDnaSummary({ userId: user.userId });
    return NextResponse.json({ success: true, data: { summary } });
  } catch (error) {
    if (isAuthenticationError(error)) return NextResponse.json({ success: false, error: "未登录" }, { status: 401 });
    return NextResponse.json({ success: false, error: "画像资料读取暂不可用，请稍后重试。", code: "PROFILE_DNA_UNAVAILABLE" }, { status: 503 });
  }
}
