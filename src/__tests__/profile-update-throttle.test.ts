import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
  };
});

vi.mock("@/lib/browser-owner", () => ({
  getBrowserOwner: () => ({ ownerId: "fixture-owner", sessionKey: "fixture-session", generation: 1 }),
  requireBrowserOwner: () => ({ ownerId: "fixture-owner", sessionKey: "fixture-session", generation: 1 }),
  assertBrowserOwner: () => undefined,
  ownerLocalStorage: () => storage,
}));

import { triggerProfileUpdateAfterSubstantiveTurn } from "@/lib/profile-update";

describe("profile analysis after a substantive turn", () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 500 }));

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not analyze after greetings or tiny inputs", async () => {
    await triggerProfileUpdateAfterSubstantiveTurn("你好");
    await triggerProfileUpdateAfterSubstantiveTurn("谢谢！");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("analyzes the first substantive message once and throttles the next 24h", async () => {
    await triggerProfileUpdateAfterSubstantiveTurn("我是做电商数据分析的，想转 AI 产品经理。");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(["/api/profile/analyze", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ force: false }),
    })]);

    await triggerProfileUpdateAfterSubstantiveTurn("我在杭州，工作六年，带过三人团队。");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("analyzes again after the 24h window", async () => {
    await triggerProfileUpdateAfterSubstantiveTurn("我是做电商数据分析的，想转 AI 产品经理。");
    storage.setItem("profile-analyze-at", String(Date.now() - 25 * 60 * 60 * 1000));
    await triggerProfileUpdateAfterSubstantiveTurn("我在杭州，工作六年，带过三人团队。");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
