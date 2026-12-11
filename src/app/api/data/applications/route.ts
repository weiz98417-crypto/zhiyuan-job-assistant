import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDataRepositories } from "@/lib/data-repositories";
import { getApplicationContext, trackApplication, updateApplicationStatus } from "@/lib/application-workflow";
import { applicationInteger, ApplicationInputError } from "@/lib/application-validation";
import { recognizedApplicationStatus } from "@/lib/application-status";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { listApplicationComparison, mergeApplication, mutateApplicationEntity, withApplicationEntities } from "@/lib/server/application-entity-service";

function integerParam(value: string | null, name: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
  if (value === null) return undefined;
  if (!/^[1-9]\d*$/.test(value)) throw new ApplicationInputError(`${name}无效`);
  return applicationInteger(Number(value), name, max);
}
function requestError(error: unknown) {
  if (isAuthenticationError(error)) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  if (error instanceof ApplicationInputError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  console.error("[applications] request failed", error);
  return NextResponse.json({ success: false, error: "投递数据请求失败，请重试。" }, { status: 500 });
}
async function readBody(request: Request) {
  let body;
  try { body = await request.json(); } catch { throw new ApplicationInputError("请求正文不是有效 JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApplicationInputError("请求正文无效");
  return body;
}
export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    const p = new URL(request.url).searchParams;
    if (p.get("comparison") === "1") return NextResponse.json({ success: true, data: await listApplicationComparison(user.userId) });
    const status = p.get("status");
    if (status !== null && !recognizedApplicationStatus(status)) throw new ApplicationInputError("不支持的投递状态");
    const identity = { id: integerParam(p.get("id"), "申请编号"), reportNum: integerParam(p.get("reportNum") ?? p.get("report_num"), "报告编号", 2_147_483_647), jdId: integerParam(p.get("jdId") ?? p.get("jd_id"), "JD编号"), company: p.get("company") || undefined, role: p.get("role") || undefined };
    if (p.get("context") === "1") {
      const data = await getApplicationContext(identity, user.userId);
      if (data.application) data.application = (await withApplicationEntities([data.application], user.userId))[0];
      return NextResponse.json({ success: true, data });
    }
    const offset = p.get("offset");
    if (offset !== null && (!/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset)))) throw new ApplicationInputError("offset无效");
    const scoreMin = p.has("score_min") ? Number(p.get("score_min")) : undefined;
    if (scoreMin !== undefined && (!Number.isFinite(scoreMin) || scoreMin < 0)) throw new ApplicationInputError("score_min无效");
    const data = await getDataRepositories().applications.list({ ...identity, status: status || undefined, score_min: scoreMin, date_from: p.get("date_from") || undefined, limit: integerParam(p.get("limit"), "limit", 10_000), offset: offset === null ? undefined : Number(offset) }, user.userId);
    return NextResponse.json({ success: true, data: await withApplicationEntities(data, user.userId) });
  } catch (error) { return requestError(error); }
}
export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    const body = await readBody(request);
    const result = await trackApplication({ ...body, reportNum: body.reportNum ?? body.report_num, jdId: body.jdId ?? body.jd_id, sourceUrl: body.sourceUrl ?? body.source_url }, user.userId);
    if (result.data) result.data = (await withApplicationEntities([result.data], user.userId))[0];
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (error) { return requestError(error); }
}
export async function PATCH(request: Request) {
  try {
    const user = await getCurrentUser();
    const body = await readBody(request);
    if (body.action === "merge_application") {
      return NextResponse.json(await mergeApplication(user.userId, applicationInteger(body.id, "申请编号"), body));
    }
    if (body.action !== undefined) return NextResponse.json(await mutateApplicationEntity(user.userId, body));
    const result = await updateApplicationStatus({ ...body, reportNum: body.reportNum ?? body.report_num, jdId: body.jdId ?? body.jd_id, status: body.status, note: body.note ?? body.notes }, user.userId);
    if (result.data) result.data = (await withApplicationEntities([result.data], user.userId))[0];
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (error) { return requestError(error); }
}
