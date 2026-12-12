import { describe, expect, it } from "vitest";
import { evaluateOfferForAgent } from "@/lib/server/offer-agent-service";
import type { DataRepositories } from "@/lib/data-repositories";

function harness() {
  const offer: Record<string, unknown> = {
    id: 12,
    user_id: "offer-integrity-user",
    company: "杭州星澜网络科技有限公司",
    role: "电商数据分析师",
    location: "杭州滨江",
    monthly_salary: 22,
    months_per_year: 14,
    annual_bonus: null,
    annual_bonus_unit: "unknown",
    annual_bonus_included_in_salary: false,
    social_insurance_base_type: "unknown",
    social_insurance_base_k: null,
    has_social_insurance: null,
    housing_fund_rate: null,
    probation_months: 3,
    start_date: "2027-01-10",
    other_benefits: "HR 明确：正编直签；双休写入合同；2027-01-10 入职不变。",
    options: null,
    employment_form: "direct_hire",
    employer_name: null,
    contract_months: null,
    overtime_policy: "none",
    bonus_guarantee: "unknown",
    equity_type: "unknown",
    equity_vesting: null,
    commute_minutes: null,
    city_cost_level: "unknown",
    job_nature: null,
    application_id: null,
    latest_report_id: 20,
  };
  const reports: Array<Record<string, unknown>> = [{
    id: 20,
    user_id: "offer-integrity-user",
    offer_id: 12,
    overall_score: 3.2,
    verdict: "cautious",
    summary: "星澜 22K×14，正编直签。",
    red_flags_json: "[]",
    missing_info_json: "[]",
    negotiation_levers_json: "[]",
    hr_questions_json: "[]",
    offer_snapshot_json: JSON.stringify({
      offerId: 12,
      company: "杭州星澜网络科技有限公司",
      role: "电商数据分析师",
      monthlySalary: 22,
      monthsPerYear: 14,
      startDate: "2027-01-10",
      otherBenefits: "HR 明确：正编直签；双休写入合同；2027-01-10 入职不变。",
      employmentForm: "direct_hire",
      overtimePolicy: "none",
    }),
    created_at: "2026-12-11T15:22:11Z",
  }];
  const updateCalls: Array<{ id: number; input: Record<string, unknown> }> = [];
  let inserted = 0;
  let nextId = 21;

  const repositories = {
    offers: {
      async list() { return [offer]; },
      async get(id: number) { return Number(id) === Number(offer.id) ? offer : undefined; },
      async update(id: number, input: Record<string, unknown>) {
        updateCalls.push({ id: Number(id), input });
        Object.assign(offer, input);
        return { ...offer };
      },
      async upsert(input: Record<string, unknown>) {
        Object.assign(offer, input, { id: Number(input.id || 12) });
        return { id: Number(offer.id), created: true };
      },
    },
    offerReports: {
      async list() { return reports; },
      async get(id: number) { return reports.find((row) => Number(row.id) === Number(id)); },
      async insert(input: Record<string, unknown>) {
        inserted += 1;
        const id = nextId++;
        reports.push({ id, ...input });
        offer.latest_report_id = id;
        return id;
      },
      async invalidate() { return true; },
    },
  } as unknown as Pick<DataRepositories, "offers" | "offerReports">;

  return {
    offer,
    reports,
    updateCalls,
    adapters: {
      repositories,
      inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }),
      getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }),
    },
    inserted: () => inserted,
  };
}

describe("offer snapshot integrity", () => {
  it("ignores offer text that belongs to another company and keeps the existing report", async () => {
    const fixture = harness();
    const result = await evaluateOfferForAgent({ userId: "offer-integrity-user" }, {
      offerId: 12,
      offerText: "字节跳动 AI产品经理-豆包\n岗位职责：\n1、梳理AI产品需求\n2、负责体验设计",
    }, { adapters: fixture.adapters });

    expect(fixture.inserted()).toBe(0);
    expect(result.id).toBe(20);
    expect(fixture.offer.other_benefits).toContain("正编直签");
    expect(result.offerSnapshot.company).toBe("杭州星澜网络科技有限公司");
  });

  it("links an application without creating another report", async () => {
    const fixture = harness();
    const result = await evaluateOfferForAgent({ userId: "offer-integrity-user" }, {
      offerId: 12,
      applicationId: 39,
    }, { adapters: fixture.adapters });

    expect(fixture.inserted()).toBe(0);
    expect(fixture.updateCalls).toEqual([{ id: 12, input: { application_id: 39 } }]);
    expect(result.id).toBe(20);
  });

  it("does not use the whole offer text as otherBenefits and extracts start_date", async () => {
    const fixture = harness();
    const result = await evaluateOfferForAgent({ userId: "offer-integrity-user" }, {
      offerText: "公司：测试公司\n岗位：产品经理\n月薪20K×13。2027-01-05 入职。",
    }, { adapters: fixture.adapters });

    expect(result.offerSnapshot.otherBenefits).toBe("");
    expect(result.offerSnapshot.startDate).toBe("2027-01-05");
  });

  it("drops a JD body passed as otherBenefits", async () => {
    const fixture = harness();
    const result = await evaluateOfferForAgent({ userId: "offer-integrity-user" }, {
      offerText: "公司：测试公司\n岗位：产品经理\n月薪20K×13。",
      otherBenefits: "岗位职责：\n1、梳理AI产品需求\n2、负责体验设计\n3、评测方案设计",
    }, { adapters: fixture.adapters });

    expect(result.offerSnapshot.otherBenefits).toBe("");
  });
});
