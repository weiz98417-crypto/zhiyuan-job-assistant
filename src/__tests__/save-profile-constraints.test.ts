import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  content: "记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像",
  prior: [] as string[],
  recorded: [] as Array<{ conversationId: number; scope: string; facts: Array<{ kind: string; detail: Record<string, unknown>; sourceQuote: string }> }>,
}));

vi.mock("@/lib/server/profile-signal-capture-context", () => ({
  loadProfileSignalCaptureContext: async () => ({ content: state.content, priorUserContent: state.prior }),
}));

// 画像写入已经迁到事实账本：这里只验证工具把“用户原话 → 结构化事实”交给账本，
// 落库/合并语义由 profile-facts.postgres 覆盖（含 salaryTarget.max 保留）。
vi.mock("@/lib/server/agent-capture-scope", () => ({
  withAgentPersonalWrite: async (_userId: string, _domain: string, write: () => Promise<unknown>) => write(),
}));

vi.mock("@/lib/server/profile-fact-service", () => ({
  ProfileFactError: class ProfileFactError extends Error {
    category = "permanent" as const;
  },
  recordProfileFacts: async (_principal: unknown, input: {
    conversationId: number; scope: string; facts: Array<{ kind: string; detail: Record<string, unknown>; sourceQuote: string }>;
  }) => {
    state.recorded.push(input);
    return {
      draft: { facts: input.facts },
      facts: input.facts.map((fact, index) => ({
        id: index + 1,
        key: `fact-${index + 1}`,
        statement: `${String(fact.detail.field)}:${String(fact.detail.value)}`,
        sourceQuote: fact.sourceQuote,
      })),
      readBackVerified: true,
      profileWritten: true,
      retracted: [],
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

describe("save_profile_constraints", () => {
  beforeEach(() => {
    state.recorded = [];
    state.content = "记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像";
    state.prior = [];
  });

  it("derives city, salary floor and exclusions and writes them through the fact ledger", async () => {
    const result = await saveProfileConstraints.handler({}, context);

    expect(result).toMatchObject({
      success: true,
      data: {
        done: true,
        readBackVerified: true,
        constraints: { city: "杭州", salaryMin: 14000, excluded: ["996", "大小周", "外包"] },
      },
    });
    expect(state.recorded).toHaveLength(1);
    const written = state.recorded[0];
    expect(written).toMatchObject({ conversationId: 12, scope: "profile" });
    expect(written.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "constraint", detail: expect.objectContaining({ field: "city", value: "杭州" }) }),
      expect.objectContaining({ kind: "constraint", detail: expect.objectContaining({ field: "salary_min", value: 14000, period: "month" }) }),
      expect.objectContaining({ kind: "constraint", detail: expect.objectContaining({ field: "deal_breaker", value: "996" }) }),
      expect.objectContaining({ kind: "constraint", detail: expect.objectContaining({ field: "deal_breaker", value: "大小周" }) }),
      expect.objectContaining({ kind: "constraint", detail: expect.objectContaining({ field: "deal_breaker", value: "外包" }) }),
    ]));
    // 每条事实都必须能回到用户原话，账本不接受模型概述。
    expect(written.facts.every((fact) => fact.sourceQuote.includes("杭州"))).toBe(true);
  });

  it("asks for the original when no constraints can be parsed", async () => {
    state.content = "确认保存";
    state.prior = [];
    const result = await saveProfileConstraints.handler({ text: "确认保存" }, context);
    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input" });
    expect(state.recorded).toHaveLength(0);
  });

  it("reuses the previous explicit constraints for a follow-up confirmation", async () => {
    state.content = "确认保存";
    state.prior = ["记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像"];
    const result = await saveProfileConstraints.handler({ text: "确认保存" }, context);
    expect(result).toMatchObject({ success: true, data: { constraints: { city: "杭州", salaryMin: 14000 } } });
    expect(state.recorded).toHaveLength(1);
    expect(state.recorded[0].facts[0].sourceQuote).toContain("杭州");
  });
});
