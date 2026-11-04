import db from "@/lib/db";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { getRecommendationsForUser } from "@/lib/server/agent-insight-service";
import { formatFivePointScore } from "@/lib/score-scale";

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  if (context) {
    try {
      return {
        success: true,
        data: await getRecommendationsForUser(context.principal, {
          limit: Number(params.limit) || 10,
          role: typeof params.role === "string" ? params.role : undefined,
          archetype: typeof params.archetype === "string" ? params.archetype : undefined,
        }),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "画像获取失败";
      return {
        success: false,
        data: null,
        error: message,
        errorCategory: /未找到/.test(message) ? "need_user_input" : "transient",
        recoverable: !/未找到/.test(message),
      };
    }
  }
  try {
    const limit = Number(params.limit) || 10;
    const roleFilter = typeof params.role === "string" ? params.role.toLowerCase() : "";
    const archetypeFilter = typeof params.archetype === "string" ? params.archetype.toLowerCase() : "";

    const profile = await db.profiles.toCollection().first();
    if (!profile) {
      return { success: false, data: null, error: "用户画像未找到，请先创建画像" };
    }
    const apps = await db.applications.limit(100).toArray();
    let filtered = apps;
    if (roleFilter) filtered = filtered.filter(a => a.role?.toLowerCase().includes(roleFilter));
    if (archetypeFilter) filtered = filtered.filter(a => (a as unknown as Record<string, unknown>).archetype ? String((a as unknown as Record<string, unknown>).archetype).toLowerCase().includes(archetypeFilter) : true);
    return {
      success: true,
      data: {
        profile: { skills: profile.skills, marketFit: profile.marketFit, goals: profile.goals, salaryTarget: profile.preferences.salaryTarget },
        activity: { totalApplications: apps.length },
        recentApps: filtered.slice(0, limit).map(a => ({ company: a.company, role: a.role, score: a.score, status: a.status, date: a.date })),
      },
    };
  } catch {
    return { success: false, data: null, error: "画像获取失败" };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `推荐失败: ${result.error}`;
  const data = result.data as { recentApps?: Array<{ company: string; role: string; score: number; status: string; date: string }>; profile?: unknown; availability?: string } | null;
  const apps = data?.recentApps || [];
  const profileNote = data?.profile === null || data?.availability === "profile_missing"
    ? "当前未保存画像；可依据当前对话继续分析，不需要先创建或保存画像。\n" : "";
  if (apps.length === 0) return `${profileNote}未找到匹配的已保存投递记录；这不代表市场没有合适岗位。本工具不执行联网搜索或市场验证，需市场证据时应使用已授权的研究工具。`;
  return `${profileNote}查询到 ${apps.length} 条已保存的投递记录（历史数据，非实时市场推荐）:\n${apps.map(a => `${a.company}-${a.role} | ${formatFivePointScore(a.score)} | ${a.status} | ${a.date}`).join("\n")}`;
}

export const getRecommendations: ToolDefinition = {
  name: "get_recommendations",
  description: "读取用户已保存的画像与投递历史，按岗位名过滤。不是联网岗位搜索、职业方向分析或市场验证；未保存画像也可继续使用当前对话分析。",
  parameters: {
    limit: { type: "number", required: false, description: "推荐数量，默认 10" },
    role: { type: "string", required: false, description: "岗位名过滤（模糊匹配）" },
    archetype: { type: "string", required: false, description: "Archetype 过滤，如 'AI产品经理'" },
  },
  category: "query",
  handler,
  formatResult,
};
