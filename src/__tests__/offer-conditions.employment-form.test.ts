import { describe, expect, it } from "vitest";
import {
  normalizeOfferEmploymentForm,
  offerEmploymentFromText,
  offerOtherBenefitsFromText,
} from "@/lib/offer-conditions";

describe("Offer employment form parsing", () => {
  it.each([
    ["正式直聘", "direct_hire"],
    ["直聘", "direct_hire"],
    ["正式录用", "direct_hire"],
    ["与公司直接签订劳动合同", "direct_hire"],
    ["劳务派遣", "dispatch"],
    ["外包岗位", "outsourcing"],
    ["实习生岗位", "intern"],
    ["独立承包", "contractor"],
  ] as const)("parses %s as %s", (text, expected) => {
    expect(offerEmploymentFromText(text)).toBe(expected);
  });

  it("honors negation before a positive form", () => {
    expect(offerEmploymentFromText("不是直聘，是外包")).toBe("outsourcing");
    expect(offerEmploymentFromText("非正式直聘")).toBe("unknown");
  });

  it("prioritizes an explicit model-provided form over text parsing", () => {
    expect(normalizeOfferEmploymentForm("direct_hire")).toBe("direct_hire");
    expect(normalizeOfferEmploymentForm("正式直聘")).toBe("direct_hire");
    expect(normalizeOfferEmploymentForm("劳务派遣")).toBe("dispatch");
    expect(normalizeOfferEmploymentForm("unknown")).toBeNull();
    expect(normalizeOfferEmploymentForm(undefined)).toBeNull();
  });
});

describe("Offer otherBenefits extraction", () => {
  it("keeps only explicit benefit clauses instead of the whole input", () => {
    const text = "月薪30K，正式直聘。提供餐补和交通补贴。没有股票。团队氛围好。";
    const benefits = offerOtherBenefitsFromText(text);
    expect(benefits).toContain("餐补和交通补贴");
    expect(benefits).not.toContain("月薪30K");
    expect(benefits).not.toContain("团队氛围好");
    expect(benefits).not.toContain("没有股票");
  });
});
