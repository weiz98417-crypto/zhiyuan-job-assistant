import { NextResponse } from "next/server";
import { getCurrentUser, verifyTokenVersion } from "@/lib/auth";
import { getDatabaseDriver, isPostgresConfigured } from "@/lib/postgres";
import { establishHistoricalPositioningScene } from "@/lib/server/career-positioning-service";

/**
 * 票22 步骤9（Q28）：用户显式触发的一次性补救——为修复前无场次边界的历史定位会话
 * 建立边界并重放定位消息，随后可走正常确认→交接写入。重放受场次边界约束，不带入面试语料。
 */
export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) {
      return NextResponse.json({ success: false, error: "定位补救需要 PostgreSQL" }, { status: 503 });
    }
    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const conversationId = Number(body.conversationId);
    if (!Number.isSafeInteger(conversationId) || conversationId <= 0) {
      return NextResponse.json({ success: false, error: "需要有效的定位来源会话" }, { status: 400 });
    }
    const boundaryTurnId = typeof body.boundaryTurnId === "string" && body.boundaryTurnId.trim() ? body.boundaryTurnId.trim() : undefined;
    const result = await establishHistoricalPositioningScene(user, conversationId, boundaryTurnId);
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Not authenticated" || message === "Invalid or expired token" || message === "Token has been revoked") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    if (/不存在或不属于当前账号/.test(message)) return NextResponse.json({ success: false, error: message }, { status: 404 });
    if (/找不到|无效/.test(message)) return NextResponse.json({ success: false, error: message }, { status: 422 });
    console.error("[positioning/recover] failed:", message);
    return NextResponse.json({ success: false, error: "定位补救暂不可用" }, { status: 500 });
  }
}
