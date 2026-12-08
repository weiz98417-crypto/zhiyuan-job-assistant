import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDataRepositories } from "@/lib/data-repositories";

export async function GET() {
  try {
    const user = await getCurrentUser();
    const offerIds = await getDataRepositories().offerComparisonMembers.list(user.userId);
    return NextResponse.json({ success: true, data: { offerIds } });
  } catch (error) {
    return NextResponse.json({ success: false, error: `读取对比成员失败: ${error instanceof Error ? error.message : "unknown"}` }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const user = await getCurrentUser();
    const body = await request.json().catch(() => ({})) as { offerIds?: unknown };
    if (!Array.isArray(body.offerIds)) {
      return NextResponse.json({ success: false, error: "offerIds 必须是数组" }, { status: 400 });
    }
    const offerIds = body.offerIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
    if (offerIds.length > 4) {
      return NextResponse.json({ success: false, error: "最多同时对比 4 个 Offer" }, { status: 400 });
    }
    const saved = await getDataRepositories().offerComparisonMembers.replace(user.userId, offerIds);
    return NextResponse.json({ success: true, data: { offerIds: saved } });
  } catch (error) {
    return NextResponse.json({ success: false, error: `保存对比成员失败: ${error instanceof Error ? error.message : "unknown"}` }, { status: 500 });
  }
}
