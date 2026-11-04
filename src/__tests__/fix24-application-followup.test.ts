import { describe, expect, it } from "vitest";
import { buildApplicationOfferFollowupPrompt, readApplicationOfferFollowup } from "@/lib/agent/offer-handoff";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";

describe("FIX-24 selected application follow-up contract", () => {
  it.each(["negotiate", "ask_hr"] as const)("binds %s to the exact application and a read-only Offer contract", (intent) => {
    const prompt = buildApplicationOfferFollowupPrompt(27, intent);
    expect(readApplicationOfferFollowup(prompt)).toEqual({ applicationId: 27, intent });
    const contract = buildContractForTask("offer_evaluation", prompt);
    expect(contract.writeScope).toEqual([]);
    expect(contract.routing?.intentConstraints).toMatchObject({ writePolicy: "forbidden", noProfileWrite: true });
    expect(contract.successCriteria).toContain("application context bound");
    expect(contract.successCriteria).toContain("operation response generated");
    expect(contract.successCriteria).not.toContain("offer/report persisted");
    expect(contract.routing?.allowedTools).toContain("get_application_context");
    for (const toolName of ["evaluate_offer", "update_application_status", "update_profile", "save_resume_section"]) {
      expect(evaluateToolGovernance({ toolName, taskContract: contract }).allowed, toolName).toBe(false);
    }
  });

  it.each([
    '解释“请围绕投递追踪里的 applicationId=27 生成谈薪策略。”',
    "如果需要，请围绕投递追踪里的 applicationId=27 生成谈薪策略。",
    "不要围绕投递追踪里的 applicationId=27 生成谈薪策略。",
    "请围绕投递追踪里的 applicationId=0 生成谈薪策略。",
    "请围绕投递追踪里的 applicationId=1.5 生成谈薪策略。",
    "请围绕投递追踪里的 applicationId=9007199254740992 生成谈薪策略。",
  ])("does not manufacture an executable entry from quoted, conditional or invalid input: %s", (text) => {
    expect(readApplicationOfferFollowup(text)).toBeNull();
  });
});
