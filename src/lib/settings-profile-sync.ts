import type { UserProfile } from "@/types";

// 票30 F27：设置页画像此前只写 localStorage，服务端 profiles 不更新（Agent 读不到）。
// 这里把基本信息/薪资/城市落服务端并读回校验，且从服务端预填。

export function buildSettingsProfileData(p: UserProfile): Record<string, unknown> {
  return {
    fullName: p.fullName, email: p.email, phone: p.phone, location: p.location,
    linkedin: p.linkedin, github: p.github, portfolioUrl: p.portfolioUrl,
    headline: p.headline, exitStory: p.exitStory, superpowers: p.superpowers,
    targetRoles: p.targetRoles, salaryMinK: p.salaryMinK, salaryMaxK: p.salaryMaxK,
    salaryFlexibility: p.salaryFlexibility,
  };
}

function str(value: unknown, fallback: string | undefined): string {
  return typeof value === "string" ? value : (fallback ?? "");
}
function salary(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function mergeServerProfile(prev: UserProfile, src: unknown): UserProfile {
  if (!src || typeof src !== "object" || Array.isArray(src)) return prev;
  const s = src as Record<string, unknown>;
  return {
    ...prev,
    fullName: str(s.fullName, prev.fullName), email: str(s.email, prev.email), phone: str(s.phone, prev.phone),
    location: str(s.location, prev.location), linkedin: str(s.linkedin, prev.linkedin), github: str(s.github, prev.github),
    portfolioUrl: str(s.portfolioUrl, prev.portfolioUrl), headline: str(s.headline, prev.headline), exitStory: str(s.exitStory, prev.exitStory),
    salaryMinK: salary(s.salaryMinK, prev.salaryMinK), salaryMaxK: salary(s.salaryMaxK, prev.salaryMaxK),
    salaryFlexibility: typeof s.salaryFlexibility === "string" ? s.salaryFlexibility as UserProfile["salaryFlexibility"] : prev.salaryFlexibility,
    targetRoles: Array.isArray(s.targetRoles) ? s.targetRoles as UserProfile["targetRoles"] : prev.targetRoles,
    superpowers: Array.isArray(s.superpowers) ? (s.superpowers as string[]) : prev.superpowers,
  };
}

export async function syncSettingsProfileToServer(
  p: UserProfile,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  const data = buildSettingsProfileData(p);
  try {
    const res = await fetcher("/api/data/profile", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data, source: "settings" }),
      keepalive: true,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.success) return { ok: false, error: "已保存到本机，但同步服务端画像失败，请稍后重试。" };
    const backRes = await fetcher("/api/data/profile");
    const back = await backRes.json().catch(() => null);
    const saved = (back?.data?.data ?? {}) as Record<string, unknown>;
    if (saved.fullName !== p.fullName || saved.location !== p.location
      || saved.salaryMinK !== p.salaryMinK || saved.salaryMaxK !== p.salaryMaxK) {
      return { ok: false, error: "服务端画像读回校验未通过，请重试。" };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "已保存到本机，但同步服务端画像失败，请稍后重试。" };
  }
}
