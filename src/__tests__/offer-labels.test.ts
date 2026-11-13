import { describe, expect, it } from "vitest";
import {
  OFFER_BONUS_GUARANTEE_LABELS,
  OFFER_EMPLOYMENT_FORM_LABELS,
  OFFER_OVERTIME_POLICY_LABELS,
  offerBonusGuaranteeLabel,
  offerEmploymentFormLabel,
  offerOvertimePolicyLabel,
} from "@/lib/offer-labels";

describe("票32 F13 Offer 详情枚举中文化", () => {
  it("unknown/缺值统一显示「未明确」", () => {
    expect(offerEmploymentFormLabel("unknown")).toBe("未明确");
    expect(offerOvertimePolicyLabel("unknown")).toBe("未明确");
    expect(offerBonusGuaranteeLabel("unknown")).toBe("未明确");
    expect(offerEmploymentFormLabel(undefined)).toBe("未明确");
    expect(offerOvertimePolicyLabel(undefined)).toBe("未明确");
  });

  it("合法枚举全部有中文文案，不泄露原始英文值", () => {
    for (const [value, label] of Object.entries({ ...OFFER_EMPLOYMENT_FORM_LABELS, ...OFFER_OVERTIME_POLICY_LABELS, ...OFFER_BONUS_GUARANTEE_LABELS })) {
      expect(label).not.toBe(value);
      expect(label).not.toMatch(/[a-z_]/i);
    }
    expect(offerEmploymentFormLabel("direct_hire")).toBe("正式直聘");
    expect(offerEmploymentFormLabel("dispatch")).toBe("劳务派遣");
    expect(offerOvertimePolicyLabel("common")).toBe("经常加班");
    expect(offerBonusGuaranteeLabel("guaranteed")).toBe("有保底");
  });
});
