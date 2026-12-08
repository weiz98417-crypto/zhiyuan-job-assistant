/* ── Client-side profile update trigger ──
 * Calls the server-side /api/profile/analyze which runs the server profile engine.
 * Syncs results to DexieDB as cache.
 */

import { saveProfile, loadProfile } from "@/lib/profile-storage";
import { assertBrowserOwner, getBrowserOwner, ownerLocalStorage, requireBrowserOwner } from "@/lib/browser-owner";
import type { ZhiyuanProfile } from "@/types";

const PROFILE_ANALYZE_THROTTLE_KEY = "profile-analyze-at";
const PROFILE_ANALYZE_THROTTLE_MS = 24 * 60 * 60 * 1000;
const GREETING_ONLY = /^(?:你好|您好|hi|hello|hey|在吗|谢谢|好的|好滴|嗯+|ok|okay)[\s!！。,.，?？]*$/i;

export function isSubstantiveProfileInput(content: string): boolean {
  const text = content.trim();
  return text.length >= 8 && !GREETING_ONLY.test(text);
}

/**
 * Analyze the profile after the first substantive message of a session, at most
 * once per 24h per browser owner. Session create/switch/delete must call this
 * nowhere else: those actions are not a user request to analyze or write.
 */
export async function triggerProfileUpdateAfterSubstantiveTurn(content: string): Promise<void> {
  if (!isSubstantiveProfileInput(content)) return;
  try {
    const owner = getBrowserOwner();
    if (!owner) return;
    const storage = ownerLocalStorage(owner);
    const last = Number(storage.getItem(PROFILE_ANALYZE_THROTTLE_KEY) || 0);
    if (Number.isFinite(last) && last > 0 && Date.now() - last < PROFILE_ANALYZE_THROTTLE_MS) return;
    storage.setItem(PROFILE_ANALYZE_THROTTLE_KEY, String(Date.now()));
    await triggerProfileUpdate();
  } catch {
    // Silent — profile analysis is best-effort and must never block the turn
  }
}

/** Trigger a server-side profile analysis. Runs in background, never throws. */
export async function triggerProfileUpdate(options?: { force?: boolean }): Promise<void> {
  try {
    const owner = requireBrowserOwner();
    const res = await fetch("/api/profile/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: options?.force ?? false }),
    });

    const json = await res.json();
    assertBrowserOwner(owner);
    if (!json.success || !json.data) return;

    // Sync to DexieDB cache
    await syncProfileToCache(json.data);
  } catch {
    // Silent — profile update is best-effort
  }
}

/** Sync server profile data to DexieDB cache */
export async function syncProfileToCache(serverProfile: {
  data?: Record<string, unknown>;
  goals?: Record<string, unknown>;
  history?: unknown[];
  lastUpdated?: string;
}): Promise<void> {
  try {
    const owner = requireBrowserOwner();
    const existing = await loadProfile();
    const profile: ZhiyuanProfile = {
      skills: (serverProfile.data?.skills as ZhiyuanProfile["skills"]) || existing?.skills || [],
      preferences: (serverProfile.data?.preferences as ZhiyuanProfile["preferences"]) || existing?.preferences || {
        companySize: { startup: 0, sme: 0, large: 0 },
        industry: {},
        workStyle: {},
        salaryTarget: { min: 0, max: 0 },
      },
      marketFit: (serverProfile.data?.marketFit as ZhiyuanProfile["marketFit"]) || existing?.marketFit || {
        overallScore: 0,
        topArchetypes: [],
        skillGaps: [],
      },
      goals: (serverProfile.goals as ZhiyuanProfile["goals"]) || existing?.goals,
      history: (serverProfile.history as ZhiyuanProfile["history"]) || existing?.history || [],
      lastUpdated: serverProfile.lastUpdated || new Date().toISOString(),
    };

    assertBrowserOwner(owner);
    await saveProfile(profile);
  } catch {
    // Silent — cache sync is best-effort
  }
}
