import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  applications: [
    { id: 38, company: "字节跳动", role: "AI产品经理-豆包", status: "discarded", notes: "本人放弃", jd_id: 33, report_path: "/evaluate/reports?report=1", updated_at: "2026-12-11T15:30:00Z" },
    { id: 39, company: "杭州星澜网络科技有限公司", role: "电商数据分析师", status: "offer", notes: "本人接受 22K×14", jd_id: null, report_path: "", updated_at: "2026-12-11T15:30:00Z" },
  ],
  offers: [
    { id: 11, company: "字节跳动", role: "AI产品经理-豆包", application_id: 38, monthly_salary: 28, months_per_year: 15, annual_bonus: null, annual_bonus_unit: "unknown", bonus_guarantee: "uncertain", start_date: "2027-01-05", other_benefits: "2027-01-05 入职", latest_report_id: 18 },
    { id: 12, company: "杭州星澜网络科技有限公司", role: "电商数据分析师", application_id: 39, monthly_salary: 22, months_per_year: 14, annual_bonus: null, annual_bonus_unit: "unknown", bonus_guarantee: "unknown", start_date: "2027-01-10", other_benefits: "正编直签；2027-01-10 入职不变", latest_report_id: 21 },
  ],
  reports: [
    { id: 18, offer_id: 11, overall_score: 2.9, verdict: "cautious", created_at: "2026-12-11T15:17:36Z", offer_snapshot_json: JSON.stringify({ company: "字节跳动", role: "AI产品经理-豆包", monthlySalary: 28, monthsPerYear: 15, startDate: "2027-01-05" }), take_home_json: "{\"monthlyNetMin\":18000,\"monthlyNetMax\":19000}" },
    { id: 20, offer_id: 12, overall_score: 3.2, verdict: "cautious", created_at: "2026-12-11T15:22:11Z", offer_snapshot_json: JSON.stringify({ company: "杭州星澜网络科技有限公司", role: "电商数据分析师", monthlySalary: 22, monthsPerYear: 14, startDate: "2027-01-10", otherBenefits: "正编直签；2027-01-10 入职不变" }), take_home_json: "{\"monthlyNetMin\":18700}" },
    { id: 21, offer_id: 12, overall_score: 3.2, verdict: "cautious", created_at: "2026-12-11T15:30:56Z", invalidated_at: "2026-12-12T11:00:00Z", invalid_reason: "contaminated", offer_snapshot_json: JSON.stringify({ company: "杭州星澜网络科技有限公司", role: "电商数据分析师", monthlySalary: 22, monthsPerYear: 14 }), take_home_json: "{}" },
  ],
  comparison: [{ id: 1, applicationId: 38, offerId: 11, company: "字节跳动", role: "AI产品经理-豆包" }, { id: 2, applicationId: 39, offerId: 12, company: "杭州星澜网络科技有限公司", role: "电商数据分析师" }],
}));

vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({
    applications: { list: async () => state.applications },
    offers: { list: async () => state.offers },
    offerReports: {
      list: async () => state.reports.filter((report) => !report.invalidated_at),
      get: async (id: number) => state.reports.find((report) => Number(report.id) === Number(id)),
    },
  }),
}));

vi.mock("@/lib/server/application-entity-service", () => ({
  listApplicationComparison: async () => state.comparison,
}));

import { getExportSnapshotTool } from "@/lib/agent/tools/query/get-export-snapshot";

describe("get_export_snapshot", () => {
  it("returns fresh applications, offers, valid latest reports, and comparison members", async () => {
    const result = await getExportSnapshotTool.handler({}, {
      principal: { userId: "u" },
      runId: "run-export",
      allowlist: ["get_export_snapshot"],
    });

    expect(result.success).toBe(true);
    const data = result.data as {
      applications: Array<{ id: number; status: string }>;
      offers: Array<{ offerId: number; latestReportId: number; reportIdToUse: number; cash: { guaranteedAnnualK: number } }>;
      comparisonMembers: Array<{ applicationId: number; offerId: number }>;
      warnings: string[];
    };
    expect(data.applications).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 38, status: "discarded" }),
      expect.objectContaining({ id: 39, status: "offer" }),
    ]));
    expect(data.offers.find((offer) => offer.offerId === 12)).toMatchObject({
      latestReportId: 21,
      reportIdToUse: 20,
    });
    expect(data.warnings.join(" ")).toContain("已作废");
    expect(data.comparisonMembers).toHaveLength(2);
  });
});
