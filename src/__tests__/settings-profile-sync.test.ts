import { describe, expect, it, vi } from "vitest";
import type { UserProfile } from "@/types";
import { buildSettingsProfileData, mergeServerProfile, syncSettingsProfileToServer } from "@/lib/settings-profile-sync";

const profile: UserProfile = {
  fullName: "林晓", email: "", phone: "", location: "杭州", linkedin: "", github: "", portfolioUrl: "",
  targetRoles: [], headline: "", exitStory: "", superpowers: [], salaryMinK: 25, salaryMaxK: 40, salaryFlexibility: "open",
};
type FetchLike = typeof fetch;

describe("票30 F27 设置画像同步服务端", () => {
  it("payload 携带姓名/城市/薪资", () => {
    expect(buildSettingsProfileData(profile)).toMatchObject({ fullName: "林晓", location: "杭州", salaryMinK: 25, salaryMaxK: 40 });
  });

  it("PUT 后读回一致返回 ok", async () => {
    const calls: Array<[string, string | undefined]> = [];
    const fetcher = vi.fn(async (url: string, init?: { method?: string }) => {
      calls.push([url, init?.method]);
      if (init?.method === "PUT") return { ok: true, json: async () => ({ success: true }) };
      return { ok: true, json: async () => ({ success: true, data: { data: { fullName: "林晓", location: "杭州", salaryMinK: 25, salaryMaxK: 40 } } }) };
    });
    expect(await syncSettingsProfileToServer(profile, fetcher as unknown as FetchLike)).toEqual({ ok: true });
    expect(calls[0]).toEqual(["/api/data/profile", "PUT"]);
  });

  it("PUT 失败返回错误", async () => {
    const fetcher = vi.fn(async (_url: string, init?: { method?: string }) =>
      init?.method === "PUT" ? { ok: false, json: async () => ({ success: false }) } : { ok: true, json: async () => ({}) });
    expect((await syncSettingsProfileToServer(profile, fetcher as unknown as FetchLike)).ok).toBe(false);
  });

  it("读回不一致返回读回错误", async () => {
    const fetcher = vi.fn(async (_url: string, init?: { method?: string }) =>
      init?.method === "PUT" ? { ok: true, json: async () => ({ success: true }) } : { ok: true, json: async () => ({ data: { data: { fullName: "别人", location: "杭州" } } }) });
    const result = await syncSettingsProfileToServer(profile, fetcher as unknown as FetchLike);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("读回");
  });

  it("verifies salary fields on read-back", async () => {
    const fetcher = vi.fn(async (_url: string, init?: { method?: string }) =>
      init?.method === "PUT" ? { ok: true, json: async () => ({ success: true }) } : { ok: true, json: async () => ({ data: { data: { fullName: "林晓", location: "杭州", salaryMinK: 0, salaryMaxK: 0 } } }) });
    const result = await syncSettingsProfileToServer(profile, fetcher as unknown as FetchLike);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("读回");
  });

  it("prefers a non-zero server salary over stale local zero values", () => {
    const merged = mergeServerProfile({ ...profile, salaryMinK: 0, salaryMaxK: 0 }, { salaryMinK: 25, salaryMaxK: 30 });
    expect(merged.salaryMinK).toBe(25);
    expect(merged.salaryMaxK).toBe(30);
  });

  it("does not erase a local salary when the server still has an unset zero value", () => {
    const merged = mergeServerProfile(profile, { salaryMinK: 0, salaryMaxK: 0 });
    expect(merged.salaryMinK).toBe(25);
    expect(merged.salaryMaxK).toBe(40);
  });
});
