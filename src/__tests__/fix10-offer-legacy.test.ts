import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateOffer } from "@/lib/agent/tools/action/evaluate-offer";
import { compareOffersDeep } from "@/lib/agent/tools/action/compare-offers-deep";
import type { OfferEvaluationReport } from "@/types";

afterEach(() => vi.unstubAllGlobals());

describe("FIX-10 browser tool cash contract", () => {
  it("keeps CNY bonus units through browser tool writes and comparison", async () => {
    const writes: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") writes.push(JSON.parse(String(init.body)));
      if (url.endsWith("/api/offers")) return Response.json({ success: true, data: { id: 1, readBackVerified: true } });
      if (url.includes("/api/offer-reports")) return Response.json({ success: true, data: { id: 2, readBackVerified: true, linkedOfferReadBackVerified: true } });
      return Response.json({ success: false });
    }));
    const result = await evaluateOffer.handler({ offerText: "公司：测试公司\n岗位：产品经理\n月薪20K×13，保证奖金10000元。没有股票。" });
    expect(result.success).toBe(true);
    expect(writes.find(row => row.company === "测试公司")).toMatchObject({ annual_bonus: 10000, annual_bonus_unit: "cny" });
    const comparison = await compareOffersDeep.handler({ offers: [
      { company: "A", role: "PM", monthlySalary: 20, monthsPerYear: 13, annualBonus: 10000, annualBonusUnit: "cny", bonusGuarantee: "guaranteed" },
      { company: "B", role: "PM", monthlySalary: 20, monthsPerYear: 15 },
    ] });
    const reports = (comparison.data as { reports: OfferEvaluationReport[] }).reports;
    expect(reports[0].modules.find(module => module.id === "cash")?.evidence).toContain("确定年现金 270K");
  });
});
