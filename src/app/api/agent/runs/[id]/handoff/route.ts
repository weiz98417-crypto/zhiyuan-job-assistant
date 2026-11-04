import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { getDurableAgentRuntime, isDurableAgentRuntimeAvailable } from "@/lib/agent/runtime/runtime-factory";
import { admitGoalHandoff } from "@/lib/agent/runtime/goal-handoff-admission";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!isDurableAgentRuntimeAvailable()) return NextResponse.json({ success: false, error: "任务服务暂不可用" }, { status: 503 });
    const body = await request.json().catch(() => null);
    if (body?.confirm !== true || typeof body.handoffId !== "string" || !/^goal-handoff-[a-f0-9]{40}$/.test(body.handoffId)) {
      return NextResponse.json({ success: false, error: "请明确确认这次交接" }, { status: 400 });
    }
    const { id } = await params;
    const runtime = getDurableAgentRuntime();
    if (!await runtime.getRun({ userId: user.userId }, id)) return NextResponse.json({ success: false, error: "任务不存在" }, { status: 404 });
    const result = await admitGoalHandoff(runtime, { userId: user.userId }, id, body.handoffId);
    return NextResponse.json({ success: true, data: { runId: result.run.id, conversationId: result.run.conversationId,
      replayed: result.replayed, readBackVerified: true } }, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    if (isAuthenticationError(error)) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ success: false, error: "交接尚未确认完成。请重试同一交接，或核对来源授权与当前任务状态。" }, { status: 409 });
  }
}
