// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import OfferComparePage from "@/app/compare/page";

vi.mock("@/lib/agent/sessions", () => ({ createSession: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Offer workspace fact and estimate projections", () => {
  it("displays unknown and explicit zero terms distinctly and separates uncertain bonus from cash", async () => {
    const rows = [
      { id: 1, company: "未知条件公司", role: "PM", monthly_salary: 20, months_per_year: 12,
        annual_bonus: 4, annual_bonus_unit: "months", bonus_guarantee: "uncertain", has_social_insurance: null,
        housing_fund_rate: null, probation_months: null, latest_report_id: 11 },
      { id: 2, company: "明确零值公司", role: "PM", monthly_salary: 20, months_per_year: 12,
        annual_bonus: 0, has_social_insurance: 0, housing_fund_rate: 0, probation_months: 0 },
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify({
      success: true,
      data: String(input).includes("comparison=1") ? [] : String(input).includes("offer-reports") ? [{ id: 11, offer_id: 1, report_type: "single",
        title: "未知条件公司 Offer", offer_snapshot_json: JSON.stringify({ company: "未知条件公司" }),
        take_home_json: JSON.stringify({ monthlyNetMin: 15, monthlyNetMax: 16, annualNetMin: 180,
          annualNetMax: 190, assumptions: ["假设公积金个人比例 7%；录用材料未确认"] }) }] : rows,
    }), { status: 200 })));
    render(<OfferComparePage />);
    fireEvent.click(await screen.findByRole("button", { name: /未知条件公司/ }));
    expect(screen.getByText("社保：未明确")).toBeTruthy();
    expect(screen.getByText("公积金：未明确")).toBeTruthy();
    expect(screen.getByText("试用期：未明确")).toBeTruthy();
    expect(screen.getByText("确定年现金：240K")).toBeTruthy();
    expect(screen.getByText("非保证奖金：80K")).toBeTruthy();
    expect(screen.getByText("税后估算与计算假设")).toBeTruthy();
    expect(screen.getByText("假设公积金个人比例 7%；录用材料未确认")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /明确零值公司/ }));
    expect(screen.getByText("社保：无")).toBeTruthy();
    expect(screen.getByText("公积金：0%")).toBeTruthy();
    expect(screen.getByText("试用期：0 个月")).toBeTruthy();
    expect(screen.getByText("年终奖：0")).toBeTruthy();
  });

  it("renders fixed CNY bonuses without multiplying by salary and preserves the unit when editing", async () => {
    const rows = [{ id: 1, company: "固定金额公司", role: "PM", monthly_salary: 20, months_per_year: 13,
      annual_bonus: 10000, annual_bonus_unit: "cny", bonus_guarantee: "guaranteed" }];
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") writes.push(JSON.parse(String(init.body)));
      return Response.json({ success: true, data: /offer-reports|comparison=1/.test(String(input)) ? [] : rows });
    }));
    render(<OfferComparePage />);
    fireEvent.click(await screen.findByRole("button", { name: /固定金额公司/ }));
    expect(screen.getByText("年终奖：10000 元")).toBeTruthy();
    expect(screen.getByText("确定年现金：270K")).toBeTruthy();
    expect(screen.getByText("确定现金月均：22.5K")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑 Offer" }));
    expect((screen.getByRole("combobox", { name: "奖金单位" }) as HTMLSelectElement).value).toBe("cny");
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    await vi.waitFor(() => expect(writes[0]).toMatchObject({ annual_bonus: 10000, annual_bonus_unit: "cny" }));
  });

  it("compares the same cash and net figures shown in source reports without rounding 1260 to 1100", async () => {
    const rows = [
      { id: 1, company: "15薪公司", role: "PM", monthly_salary: 20, months_per_year: 15, latest_report_id: 11 },
      { id: 2, company: "13薪公司", role: "PM", monthly_salary: 20, months_per_year: 13, latest_report_id: 12 },
    ];
    const reports = [
      { id: 11, offer_id: 1, take_home_json: { monthlyNetMin: 15.92, monthlyNetMax: 15.92 } },
      { id: 12, offer_id: 2, take_home_json: { monthlyNetMin: 14.66, monthlyNetMax: 14.66 } },
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json({ success: true,
      data: String(input).includes("comparison=1") ? [] : String(input).includes("offer-reports") ? reports : rows,
    })));
    render(<OfferComparePage />);
    await screen.findByRole("button", { name: /15薪公司/ });
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "对比 (2)" }));
    expect(screen.getByText("15薪公司 − 13薪公司：确定年现金差额 40000 元；月到手估算差额 1260–1260 元")).toBeTruthy();
  });
});
