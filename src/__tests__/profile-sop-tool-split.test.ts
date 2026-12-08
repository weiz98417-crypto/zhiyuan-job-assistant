import { beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({ runProfileSop: vi.fn(), commitPositioning: vi.fn() }));

vi.mock("@/lib/server/profile-sop-service", () => ({ runProfileSop: boundaries.runProfileSop }));
vi.mock("@/lib/server/profile-fact-service", () => ({
  commitPositioning: boundaries.commitPositioning,
  ProfileFactError: class ProfileFactError extends Error {},
}));

import { guideProfile } from "@/lib/agent/tools/action/guide-profile";
import { saveProfile } from "@/lib/agent/tools/action/save-profile";
import { getToolGovernance, resolveToolEffectForCall, TASK_CONTRACT_POLICY } from "@/lib/agent/tool-governance";

const context = {
  principal: { userId: "user-1" },
  runId: "run-1",
  conversationId: 12,
  allowlist: ["guide_profile", "save_profile"],
};

describe("positioning tool split", () => {
  beforeEach(() => vi.clearAllMocks());

  it("guide_profile only resets the scene without writing the profile", async () => {
    boundaries.runProfileSop.mockResolvedValue({ stage: 0, reset: true, prompt: "这次自我定位结束时，你最希望得到什么？", done: false });
    const result = await guideProfile.handler({ action: "reset" }, context);
    expect(result).toMatchObject({ success: true });
    expect(boundaries.runProfileSop).toHaveBeenCalledWith(context.principal, {
      action: "reset", answer: undefined, conversationId: 12,
    });
    expect(guideProfile.outcome?.waitsForUser?.(result)).toBe(true);
  });

  it("guide_profile refuses a completion write and points at the new flow", async () => {
    const result = await guideProfile.handler({ action: "complete" }, context);
    expect(result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    expect(result.error).toContain("preview_positioning");
    expect(boundaries.runProfileSop).not.toHaveBeenCalled();
  });

  it("save_profile commits the reviewed draft hash and verifies read-back", async () => {
    boundaries.commitPositioning.mockResolvedValue({
      role: "业务分析",
      preview: { hash: "draft-1", factIds: ["pf-1", "pf-2", "pf-3"] },
      factIds: [1, 2, 3],
      readBackVerified: true,
    });
    const result = await saveProfile.handler({ draftHash: "draft-1" }, context);
    expect(result).toMatchObject({
      success: true,
      data: { done: true, readBackVerified: true, role: "业务分析", draftHash: "draft-1" },
    });
    expect(boundaries.commitPositioning).toHaveBeenCalledWith(context.principal, {
      conversationId: 12, draftHash: "draft-1",
    });
  });

  it("save_profile refuses to save without a previewed draft hash", async () => {
    const result = await saveProfile.handler({}, context);
    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input" });
    expect(boundaries.commitPositioning).not.toHaveBeenCalled();
  });

  it("governs session facts as guide, profile facts as a verified write, and the commit as user-confirmed", () => {
    expect(resolveToolEffectForCall("save_profile_facts", { scope: "session" })).toBe("guide");
    expect(resolveToolEffectForCall("save_profile_facts", { scope: "profile" })).toBe("high_risk_write");
    expect(resolveToolEffectForCall("preview_positioning", {})).toBe("guide");
    expect(getToolGovernance("save_profile")).toMatchObject({
      effect: "high_risk_write", requiresUserConfirmation: true, requiresReadBack: true, writeDomain: "profile",
    });
    expect(TASK_CONTRACT_POLICY.career_positioning_guidance).toBe("verified_write");
  });
});
