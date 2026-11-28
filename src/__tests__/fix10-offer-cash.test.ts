import { describe, expect, it } from "vitest";
import { evaluateOfferForAgent, OfferAgentInputError } from "@/lib/server/offer-agent-service";
import { calculateOfferCash } from "@/lib/offer-evaluation";
import type { DataRepositories } from "@/lib/data-repositories";

function harness() {
  let offer: Record<string, unknown> | undefined;
  let report: Record<string, unknown> | undefined;
  const repositories = {
    offers: {
      async list() { return offer ? [offer] : []; },
      async insertIfAbsent(input: Record<string, unknown>) { if (offer) return { id: 1, created: false }; offer = { ...input, id: 1 }; return { id: 1, created: true }; },
      async upsert(input: Record<string, unknown>) { offer = { ...input, id: 1 }; return { id: 1, created: true }; },
      async get() { return offer; },
    },
    offerReports: {
      async insert(input: Record<string, unknown>) { report = { ...input, id: 2 }; offer!.latest_report_id = 2; return 2; },
      async get() { return report; },
    },
  } as unknown as Pick<DataRepositories, "offers" | "offerReports">;
  return {
    adapters: { repositories, inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }), getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }) },
    savedOffer: () => offer!, savedReport: () => report!,
  };
}

describe("FIX-10 Offer cash through the agent service", () => {
  it("preserves fixed CNY bonus and uses 270000 annual and 22500 monthly across saved report and reload", async () => {
    const fixture = harness();
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司\n岗位：产品经理\n月薪20K×13，额外保证奖金10000元。",
      annualBonus: 10000,
    }, fixture);
    expect(result.offerSnapshot).toMatchObject({ annualBonus: 10000, annualBonusUnit: "cny", bonusGuarantee: "guaranteed" });
    expect(calculateOfferCash(result.offerSnapshot).guaranteedAnnualK).toBe(270);
    expect(result.modules.find(module => module.id === "cash")?.evidence).toEqual(expect.arrayContaining([
      "确定年现金 270K", "确定现金月均 22.5K", "保证奖金 10000 元",
    ]));
    expect(fixture.savedOffer()).toMatchObject({ annual_bonus: 10000, annual_bonus_unit: "cny" });
    expect(fixture.savedReport().report_markdown).toContain("确定现金月均 22.5K");
    const reloaded = await evaluateOfferForAgent({ userId: "fix10-owner" }, { offerId: 1 }, fixture);
    expect(calculateOfferCash(reloaded.offerSnapshot).guaranteedAnnualK).toBe(270);
  });

  it("keeps twelve salaries distinct from no bonus and explicit no equity distinct from unknown employment", async () => {
    const fixture = harness();
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司\n岗位：产品经理\n月薪20K，12薪，没有股票。",
      employmentForm: "direct_hire", bonusGuarantee: "none", annualBonus: 10000, annualBonusUnit: "cny",
    }, fixture);
    expect(result.offerSnapshot).toMatchObject({ annualBonus: null, bonusGuarantee: "unknown", equityType: "none", employmentForm: "direct_hire" });
    expect(result.missingInfo).toContain("奖金兑现规则");
    expect(result.missingInfo).not.toContain("股权归属/行权安排");
    expect(result.redFlags).not.toContain("股权归属与行权条款不清");
    expect(result.modules.find(module => module.id === "bonus_equity")?.evidence).toContain("明确无股权");
  });

  it.each([
    ["保证奖金1个月", 1, "months", "guaranteed", 280, 0],
    ["奖金1万元保证发放", 10000, "cny", "guaranteed", 270, 0],
    ["年终奖10K不保证", 10000, "cny", "uncertain", 260, 10],
    ["年终奖2个月不保证", 2, "months", "uncertain", 260, 40],
    ["奖金10000元未说明是否保证", 10000, "cny", "unknown", 260, 10],
    ["奖金未明确", null, "unknown", "unknown", 260, null],
    ["没有额外奖金", 0, "cny", "none", 260, 0],
    ["保证奖金0元", 0, "cny", "guaranteed", 260, 0],
  ])("handles typed bonus facts: %s", async (text, value, unit, guarantee, annual, variable) => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: `公司：测试公司\n岗位：PM\n月薪20K×13，${text}。`,
    }, harness());
    expect(result.offerSnapshot).toMatchObject({ annualBonus: value, annualBonusUnit: unit, bonusGuarantee: guarantee });
    expect(calculateOfferCash(result.offerSnapshot)).toEqual({ guaranteedAnnualK: annual, variableBonusK: variable });
  });

  it("does not assume a unit for legacy untagged bonus numbers", async () => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      company: "旧数据", role: "PM", monthlySalary: 20, monthsPerYear: 13, annualBonus: 10000, bonusGuarantee: "guaranteed",
    }, harness());
    expect(calculateOfferCash(result.offerSnapshot).guaranteedAnnualK).toBe(260);
    expect(result.missingInfo).toContain("奖金金额单位");
    expect(result.modules.find(module => module.id === "cash")?.evidence).toContain("保证奖金 10000（单位待核对）");
  });

  it("keeps bonus terms on the same line as company and role labels", async () => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司，岗位：PM，月薪20K×13，保证奖金10000元。",
    }, harness());
    expect(calculateOfferCash(result.offerSnapshot).guaranteedAnnualK).toBe(270);
  });

  it.each([
    ["不是外包，也不是派遣，是与公司直接签订劳动合同", "direct_hire"],
    ["未明确是否派遣", "unknown"],
    ["不是直签，是外包", "outsourcing"],
    ["不属于外包，正式直签", "direct_hire"],
  ])("preserves employment negation: %s", async (terms, employmentForm) => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: `公司：测试公司\n岗位：PM\n月薪20K，13薪。${terms}。`,
    }, harness());
    expect(result.offerSnapshot.employmentForm).toBe(employmentForm);
  });

  it.each([
    ["年终奖1个月已包含在13薪内，保证发放", 260, "guaranteed"],
    ["年终奖10000元，是否有保证尚未明确", 260, "unknown"],
    ["没有年终奖，额外保证奖金10000元", 270, "guaranteed"],
    ["年终奖1个月未包含在13薪内，保证发放", 280, "guaranteed"],
    ["年终奖1个月，不包含在13薪内，保证发放", 280, "guaranteed"],
    ["年终奖10000元保证发放未知", 260, "unknown"],
  ])("excludes included or unconfirmed bonuses: %s", async (terms, annual, guarantee) => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: `公司：测试公司\n岗位：PM\n月薪20K×13，${terms}。`,
    }, harness());
    expect(calculateOfferCash(result.offerSnapshot).guaranteedAnnualK).toBe(annual);
    expect(result.offerSnapshot.bonusGuarantee).toBe(guarantee);
  });

  it("does not treat double negation as an explicit absence of equity", async () => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司\n岗位：PM\n月薪20K，13薪。不是没有股票，有RSU四年归属。",
    }, harness());
    expect(result.offerSnapshot.equityType).not.toBe("none");
  });

  it("does not assert bonus inclusion when the source asks whether it is included", async () => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司\n岗位：PM\n月薪20K×13，年终奖1个月，尚未确认是否包含在13薪内。",
    }, harness());
    expect(result.offerSnapshot.annualBonusIncludedInSalary).toBe(false);
    expect(result.offerSnapshot.bonusGuarantee).toBe("unknown");
  });

  it("separates a variable bonus that is already included in thirteen salaries", async () => {
    const result = await evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司\n岗位：PM\n月薪20K×13，其中1个月为年终奖，年终奖1个月已包含在13薪内但不保证。",
    }, harness());
    expect(calculateOfferCash(result.offerSnapshot)).toEqual({ guaranteedAnnualK: 240, variableBonusK: 20 });
  });

  it("requests clarification instead of mixing inclusion and guarantee from different bonuses", async () => {
    await expect(evaluateOfferForAgent({ userId: "fix10-owner" }, {
      offerText: "公司：测试公司\n岗位：PM\n月薪20K×13，年终奖1个月已包含在13薪内，不另发。额外保证奖金10000元。",
    }, harness())).rejects.toThrow(OfferAgentInputError);
  });
});
