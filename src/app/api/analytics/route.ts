import { getCurrentUser } from "@/lib/auth";
import { getUserAnalytics } from "@/lib/server/analytics-service";

export async function GET(request: Request) {
  let user;
  try { user = await getCurrentUser(); } catch { return Response.json({ success: false, error: "请先登录" }, { status: 401 }); }
  if (!user?.userId) return Response.json({ success: false, error: "请先登录" }, { status: 401 });
  const range = new URL(request.url).searchParams.get("range") || "8w";
  if (range !== "4w" && range !== "8w" && range !== "all") return Response.json({ success: false, error: "统计范围无效" }, { status: 400 });
  try {
    return Response.json({ success: true, data: await getUserAnalytics(user.userId, range) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, error: "统计数据暂不可用，请重试" }, { status: 503 });
  }
}
