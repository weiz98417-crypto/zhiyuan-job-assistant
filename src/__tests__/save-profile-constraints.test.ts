import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  row: undefined as Record<string, unknown> | undefined,
  upserts: [] as unknown[],
  content: "记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像",
  prior: [] as string[],
}));

vi.mock("@/lib/server/profile-signal-capture-context", () => ({
  loadProfileSignalCaptureContext: async () => ({ content: state.content, priorUserContent: state.prior }),
}));

vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({
    profiles: {
      get: async () => state.row,
      upsert: async (_userId: string, dataJson: string, historyJson: string, goalsJson: string) => {
        state.row = {
          data_json: dataJson,
          history_json: historyJson,
          goals_json: goalsJson,
          last_updated: new Date().toISOString(),
        };
        state.upserts.push({ dataJson, historyJson, goalsJson });
      },
    },
  }),
}));

import { saveProfileConstraints } from "@/lib/agent/tools/action/save-profile-constraints";

const context = {
  principal: { userId: "user-1" },
  runId: "run-1",
  conversationId: 12,
  requestId: "request-1",
  captureRequestId: "request-1",
  allowlist: ["save_profile_constraints"],
};

describe("save_profile_constraints", () => {
  beforeEach(() => {
    state.row = undefined;
    state.upserts = [];
    state.content = "记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像";
    state.prior = [];
  });

  it("writes city, salary floor and exclusions and verifies read-back", async () => {
    const result = await saveProfileConstraints.handler({}, context);
    expect(result).toMatchObject({
      success: true,
      data: {
        done: true,
        readBackVerified: true,
        constraints: { city: "杭州", salaryMin: 14000, excluded: ["996", "大小周", "外包"] },
      },
    });
    expect(state.upserts).toHaveLength(1);
    const stored = JSON.parse((state.upserts[0] as { dataJson: string }).dataJson) as Record<string, unknown>;
    expect(stored.preferences).toMatchObject({ city: "杭州", salaryTarget: { min: 14000 } });
    const goals = JSON.parse((state.upserts[0] as { goalsJson: string }).goalsJson) as Record<string, unknown>;
    expect(goals.dealBreakers).toEqual(expect.arrayContaining(["996", "大小周", "外包"]));
  });

  it("merges with existing profile values instead of overwriting them", async () => {
    state.row = {
      data_json: JSON.stringify({ skills: [{ name: "SQL" }], preferences: { salaryTarget: { min: 12000, max: 20000 }, city: "上海" } }),
      goals_json: JSON.stringify({ dealBreakers: ["通勤超过 1 小时"] }),
      history_json: JSON.stringify([{ timestamp: "2026-01-01T00:00:00Z", event: "旧记录", changes: [] }]),
    };
    const result = await saveProfileConstraints.handler({}, context);
    expect(result.success).toBe(true);
    const stored = JSON.parse((state.upserts[0] as { dataJson: string }).dataJson) as Record<string, unknown>;
    expect(stored.skills).toEqual([{ name: "SQL" }]);
    expect(stored.preferences).toMatchObject({ city: "杭州", salaryTarget: { min: 14000, max: 20000 } });
    const goals = JSON.parse((state.upserts[0] as { goalsJson: string }).goalsJson) as Record<string, unknown>;
    expect(goals.dealBreakers).toEqual(expect.arrayContaining(["通勤超过 1 小时", "996", "大小周", "外包"]));
  });

  it("asks for the original when no constraints can be parsed", async () => {
    state.content = "确认保存";
    state.prior = [];
    const result = await saveProfileConstraints.handler({ text: "确认保存" }, context);
    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input" });
    expect(state.upserts).toHaveLength(0);
  });

  it("reuses the previous explicit constraints for a follow-up confirmation", async () => {
    state.content = "确认保存";
    state.prior = ["记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像"];
    const result = await saveProfileConstraints.handler({ text: "确认保存" }, context);
    expect(result).toMatchObject({ success: true, data: { constraints: { city: "杭州", salaryMin: 14000 } } });
    expect(state.upserts).toHaveLength(1);
  });
});
