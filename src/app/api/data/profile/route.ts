import { NextResponse } from "next/server";
import { getCurrentUser, verifyTokenVersion } from "@/lib/auth";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { getDataRepositories } from "@/lib/data-repositories";
import { sanitizeDealBreakers } from "@/lib/profile-skill-quality";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";

function sanitizeGoals(goals: Record<string, unknown>): Record<string, unknown> {
  const next = { ...goals };
  if (Array.isArray(next.dealBreakers)) {
    const cleaned = sanitizeDealBreakers(next.dealBreakers);
    if (cleaned.length > 0) next.dealBreakers = cleaned;
    else delete next.dealBreakers;
  }
  return next;
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    const profile = await getAgentReadService().getProfile({ userId: user.userId });
    return NextResponse.json({
      success: true,
      data: profile,
    });
  } catch (err: unknown) {
    if (isAuthenticationError(err)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: "画像读取暂不可用，请稍后重试。", code: "PROFILE_UNAVAILABLE", retryable: true }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    const repos = getDataRepositories();
    const body: unknown = await request.json().catch(() => null);
    if (!isProfileWriteBody(body)) return NextResponse.json({ success: false, error: "Invalid profile update" }, { status: 400 });
    const existing = await repos.profiles.get(user.userId);
    const currentData = existing ? JSON.parse(existing.data_json || "{}") : {};
    const currentGoals = existing ? JSON.parse(existing.goals_json || "{}") : {};
    const currentHistory = existing ? JSON.parse(existing.history_json || "[]") : [];

    const mergedData = body.data ? { ...currentData, ...body.data } : currentData;
    const mergedGoals = sanitizeGoals(body.goals ? { ...currentGoals, ...body.goals } : currentGoals);
    const mergedHistory = body.history ? body.history : currentHistory;

    await repos.profiles.upsert(user.userId, JSON.stringify(mergedData), JSON.stringify(mergedHistory), JSON.stringify(mergedGoals));
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    if (isAuthenticationError(err)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: "画像写入暂不可用，请稍后重试。", code: "PROFILE_UNAVAILABLE", retryable: true }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    const repos = getDataRepositories();
    const body: unknown = await request.json().catch(() => null);
    if (!isProfileWriteBody(body)) return NextResponse.json({ success: false, error: "Invalid profile update" }, { status: 400 });
    const existing = await repos.profiles.get(user.userId);
    if (body.goals || body.data) {
      const currentGoals = existing ? JSON.parse(existing.goals_json || "{}") : {};
      const currentData = existing ? JSON.parse(existing.data_json || "{}") : {};
      const source = body.source ? { source: body.source } : {};
      const mergedGoals = sanitizeGoals(body.goals ? { ...currentGoals, ...body.goals, ...source, ...(body.lockedFields ? { _lockedFields: body.lockedFields } : {}) } : currentGoals);
      const mergedData = body.data ? { ...currentData, ...body.data, ...source } : currentData;
      await repos.profiles.upsert(user.userId, JSON.stringify(mergedData), existing ? existing.history_json : "[]", JSON.stringify(mergedGoals));
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    if (isAuthenticationError(err)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: "画像更新暂不可用，请稍后重试。", code: "PROFILE_UNAVAILABLE", retryable: true }, { status: 503 });
  }
}

export async function DELETE() {
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    const repos = getDataRepositories();
    const existing = await repos.profiles.get(user.userId);
    if (existing) {
      const history = JSON.parse(existing.history_json || "[]");
      history.push({ timestamp: new Date().toISOString(), event: "画像已重置", changes: ["所有目标、技能、偏好数据已被清空"] });
      await repos.profiles.upsert(user.userId, "{}", JSON.stringify(history), "{}");
    }
    const deletedSignals = await repos.profiles.deleteSignals(user.userId);
    return NextResponse.json({ success: true, data: { data_json: "{}", goals_json: "{}", history_json: "[]", deletedSignals } });
  } catch (err: unknown) {
    if (isAuthenticationError(err)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.json({ success: false, error: "画像重置暂不可用，请稍后重试。", code: "PROFILE_UNAVAILABLE", retryable: true }, { status: 503 });
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isProfileWriteBody(value: unknown): value is { data?: Record<string, unknown>; goals?: Record<string, unknown>; history?: unknown[]; source?: string; lockedFields?: Record<string, string> } {
  if (!isPlainRecord(value)) return false;
  const body = value as Record<string, unknown>;
  return (body.data === undefined || isPlainRecord(body.data))
    && (body.goals === undefined || isPlainRecord(body.goals))
    && (body.history === undefined || Array.isArray(body.history))
    && (body.source === undefined || typeof body.source === "string")
    && (body.lockedFields === undefined || (isPlainRecord(body.lockedFields) && Object.values(body.lockedFields).every(field => typeof field === "string")));
}
