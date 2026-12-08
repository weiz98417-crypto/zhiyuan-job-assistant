import { checkApiKey } from "@/lib/stream-utils";
import { runProfileEngine } from "@/lib/server-profile-engine";
import { getCurrentUser } from "@/lib/auth";
import { getDataRepositories } from "@/lib/data-repositories";
import { sanitizeDealBreakers, sanitizeProfileSkills } from "@/lib/profile-skill-quality";
import { mergeProfileHistory } from "@/lib/profile-history";

function safeJsonObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

export async function POST(request: Request) {
  const keyCheck = checkApiKey();
  if (!keyCheck.valid) return keyCheck.error;

  try {
    const user = await getCurrentUser();
    const repos = getDataRepositories();
    const body = await request.json().catch(() => ({}));
    const force = body.force === true;

    // Incremental check: skip if updated within 24h and not forced
    if (!force) {
      const existing = await repos.profiles.get(user.userId);
      if (existing) {
        const lastUpdate = new Date(existing.last_updated).getTime();
        const hoursSince = (Date.now() - lastUpdate) / (1000 * 60 * 60);
        if (hoursSince < 24) {
          return Response.json({
            success: true,
            data: {
              data: JSON.parse(existing.data_json || "{}"),
              goals: JSON.parse(existing.goals_json || "{}"),
              history: JSON.parse(existing.history_json || "[]"),
              lastUpdated: existing.last_updated,
            },
            cached: true,
            message: `画像 ${Math.round(hoursSince)} 小时前更新过，跳过分析。使用 force: true 强制重算。`,
          });
        }
      }
    }

    // Run server-side engine only when the account has anything to analyze.
    // An empty account must not create a profile row just because a page opened.
    const [existingRow, signals, applications, reports] = await Promise.all([
      repos.profiles.get(user.userId),
      repos.signals.query({ limit: 1 }, user.userId),
      repos.applications.list({}, user.userId),
      repos.reports.list(user.userId),
    ]);
    if (signals.length === 0 && applications.length === 0 && reports.length === 0) {
      return Response.json({
        success: true,
        data: existingRow ? {
          data: JSON.parse(existingRow.data_json || "{}"),
          goals: JSON.parse(existingRow.goals_json || "{}"),
          history: JSON.parse(existingRow.history_json || "[]"),
          lastUpdated: existingRow.last_updated,
        } : null,
        skipped: "empty_account",
        message: "账号还没有可用于画像分析的信息，已跳过分析。",
      });
    }

    const profile = await runProfileEngine({ force, userId: user.userId });

    // Preserve existing goals (user-confirmed goals are not overwritten by engine)
    const existingGoals = existingRow ? JSON.parse(existingRow.goals_json || "{}") : {};
    const existingHistory = existingRow ? JSON.parse(existingRow.history_json || "[]") : [];

    // Merge signal deal-breakers into goals.dealBreakers
    const rawBreakers = (await repos.signals.query({ signal_type: "dealbreaker", limit: 50 }, user.userId))
      .map((s) => {
        try {
          const c = typeof s.content_json === "string" ? JSON.parse(s.content_json) : s.content_json;
          if ((c as { status?: string }).status !== "confirmed") return "";
          const raw = (c as { value?: string }).value || "";
          return raw.replace(/[，,。.！!、\s]+$/g, "").replace(/^[，,。.！!、\s]+/g, "").trim();
        } catch (error) {
          console.warn("[profile-analyze] skipped malformed signal row", error);
          return "";
        }
      })
      .filter(Boolean);

    const goalsToStore = { ...(existingGoals && Object.keys(existingGoals).length > 0 ? existingGoals : {}) };
    const existingBreakers: string[] = Array.isArray(goalsToStore.dealBreakers) ? goalsToStore.dealBreakers : [];
    const signalBreakers = sanitizeDealBreakers(rawBreakers);
    const finalBreakers = sanitizeDealBreakers([...existingBreakers, ...signalBreakers]);
    if (signalBreakers.length > 0) {
      (goalsToStore as Record<string, unknown>).dealBreakers = finalBreakers;
    } else if (existingBreakers.length > 0) {
      if (finalBreakers.length > 0) {
        (goalsToStore as Record<string, unknown>).dealBreakers = finalBreakers;
      } else {
        delete (goalsToStore as Record<string, unknown>).dealBreakers;
      }
    }

    // Merge: engine history + existing history (idempotent by event + changes)
    const mergedHistory = mergeProfileHistory(existingHistory, profile.history);

    // 分析结果只能补充画像，不能覆盖用户自己陈述的事实。
    // 会话/手动写入的技能是 source=manual：保留等级与来源原句，不因一次分析丢失。
    const existingData = safeJsonObject(existingRow?.data_json);
    const existingSkills = Array.isArray(existingData.skills) ? existingData.skills as Array<{ name?: string; source?: string }> : [];
    const manualSkills = existingSkills.filter((skill) => skill?.source === "manual");
    const mergedSkills = sanitizeProfileSkills([...profile.skills, ...manualSkills] as import("@/types").ProfileSkill[], true);
    const existingPreferences = safeJsonObject(existingData.preferences);
    const mergedPreferences = {
      ...profile.preferences,
      ...(existingPreferences.city ? { city: existingPreferences.city } : {}),
      ...(existingPreferences.salaryTarget ? { salaryTarget: existingPreferences.salaryTarget } : {}),
      ...(existingPreferences.salaryPeriod ? { salaryPeriod: existingPreferences.salaryPeriod } : {}),
      ...(existingPreferences.employmentType ? { employmentType: existingPreferences.employmentType } : {}),
    };
    const nextData = {
      ...existingData,
      skills: mergedSkills,
      preferences: mergedPreferences,
      marketFit: profile.marketFit,
    };
    await repos.profiles.upsert(
      user.userId,
      JSON.stringify(nextData),
      JSON.stringify(mergedHistory),
      JSON.stringify(goalsToStore),
    );

    return Response.json({
      success: true,
      data: {
        data: {
          skills: nextData.skills,
          preferences: nextData.preferences,
          marketFit: nextData.marketFit,
        },
        goals: goalsToStore,
        history: mergedHistory,
        lastUpdated: new Date().toISOString(),
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "未知错误";
    if (error instanceof Error && error.message === "Not authenticated") {
      return Response.json({ success: false, error: "未登录" }, { status: 401 });
    }
    console.error("Profile analyze error:", message);
    return Response.json(
      { success: false, error: `画像分析失败: ${message}` },
      { status: 500 },
    );
  }
}
