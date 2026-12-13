import { describe, expect, it, vi } from "vitest";
import { compareOffersForAgent } from "@/lib/server/offer-agent-service";

// 回归：模型把 Offer 报告号当 Offer ID 传入时，比较曾直接失败“至少需要 2 个可解析 Offer”。
const offerRow = (id: number, company: string, role: string) => ({
  id, company, role, monthly_salary: 22000, months_per_year: 14, annual_bonus: 0,
  annual_bonus_included_in_salary: false, social_insurance_base_k: null, has_social_insurance: null,
  housing_fund_rate: null, probation_months: 3, contract_months: null, commute_minutes: null,
  benefits_json: "[]", application_id: null, latest_report_id: null, created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(), other_benefits: "", location: "杭州", level: "", user_id: "u1",
  employment_form: "正编", employer_name: "", city_cost_level: "unknown", overtime_policy: "none",
  social_insurance_base_type: "unknown", bonus_guarantee: "unknown", equity_type: "none",
  equity_vesting: "", options: "", job_nature: "", start_date: null,
});

describe("offer comparison report-id alias", () => {
  it("resolves report ids to their offers", async () => {
    const offers = new Map([[13, offerRow(13, "星澜", "电商数据分析师")], [14, offerRow(14, "字节", "AI 产品经理")]]);
    const repositories = {
      offers: { get: vi.fn(async (id: number) => offers.get(id)) },
      offerReports: { get: vi.fn(async (id: number) => (id === 22 ? { offer_id: 13 } : id === 23 ? { offer_id: 14 } : undefined)) },
    } as never;
    const result = await compareOffersForAgent(
      { userId: "u1" },
      { offerIds: [22, 23] },
      { repositories },
    );
    expect(result.reports).toHaveLength(2);
    expect(result.reports.map((report) => report.company).sort()).toEqual(["星澜", "字节"].sort());
  });
});
