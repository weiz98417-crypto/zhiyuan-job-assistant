import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  content: "撤回误记的排除项“当前薪资”，其他底线不变。",
  prior: ["底线：只在杭州；税前月薪不低于 14K；全职；不接受 996、大小周、外包、劳务派遣、纯销售、纯取数。"],
  recorded: [] as unknown[],
}));

vi.mock("@/lib/server/profile-signal-capture-context", () => ({
  loadProfileSignalCaptureContext: async () => ({ content: state.content, priorUserContent: state.prior }),
}));

vi.mock("@/lib/server/agent-capture-scope", () => ({
  withAgentPersonalWrite: async (_userId: string, _domain: string, write: () => Promise<unknown>) => write(),
}));

vi.mock("@/lib/server/profile-fact-service", () => ({
  ProfileFactError: class ProfileFactError extends Error {
    category = "permanent" as const;
  },
  recordProfileFacts: async (_principal: unknown, input: unknown) => {
    state.recorded.push(input);
    return {
      draft: { facts: [] },
      facts: [],
      readBackVerified: true,
      profileWritten: true,
      retracted: ["constraint:deal_breaker:当前薪资"],
    };
  },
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

describe("save_profile_constraints retraction (N-04)", () => {
  beforeEach(() => {
    state.recorded = [];
  });

  it("retracts the mistaken deal-breaker instead of re-saving it from prior text", async () => {
    const result = await saveProfileConstraints.handler({}, context);

    expect(result.success).toBe(true);
    expect((result.data as { retracted: string[] }).retracted).toEqual(["constraint:deal_breaker:当前薪资"]);
    expect(state.recorded).toHaveLength(1);
    expect(state.recorded[0]).toMatchObject({
      facts: [],
      scope: "profile",
      retractDetails: [{ field: "deal_breaker", value: "当前薪资" }],
    });
    expect(String(result.llmSummary)).toContain("没有新增排除项");
  });
});
