// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("applicationId=17") }));
import ComparePage, { offerForComparison, type OfferReportRow } from "@/app/compare/page";
import type { Offer } from "@/types";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("keeps persisted bonus and benefits when a report snapshot contains null", () => {
  const offer: Offer = { id: 1, company: "A", role: "PM", monthlySalary: 20, monthsPerYear: 12,
    annualBonus: 2, annualBonusUnit: "months", hasSocialInsurance: true, housingFundRate: 7,
    probationMonths: 3, probationPayRate: 80, otherBenefits: "餐补", createdAt: new Date("2026-11-28") };
  const report: OfferReportRow = { id: 9, title: "A", report_type: "single", offer_id: 1,
    overall_score: 4, verdict: "accept", summary: "", offer_snapshot_json: JSON.stringify({ company: "A", role: "PM",
      monthlySalary: 20, monthsPerYear: 12, annualBonus: null, hasSocialInsurance: null, housingFundRate: null,
      probationMonths: null, probationPayRate: null }), modules_json: "[]", red_flags_json: "[]",
    missing_info_json: "[]", negotiation_levers_json: "[]", hr_questions_json: "[]", assumptions_json: "[]",
    take_home_json: "{}", report_markdown: "", created_at: "2026-11-28T00:00:00.000Z" };
  expect(offerForComparison(offer, [report])).toMatchObject({ annualBonus: 2, annualBonusUnit: "months",
    hasSocialInsurance: true, housingFundRate: 7, probationMonths: 3, probationPayRate: 80 });
});

it("reloads persisted comparison members and guides a missing Offer without fabricating conditions", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url) => Response.json({ success: true, data: String(url).includes("comparison=1") ? [{ id: 3, applicationId: 17, offerId: null, company: "EXACT_COMPARE_TARGET", role: "Product" }] : [] })));
  render(<ComparePage />);
  await waitFor(() => expect(screen.getByText("EXACT_COMPARE_TARGET · Product")).toBeTruthy());
  expect(screen.getByText("尚未录入录用条件")).toBeTruthy();
  expect(screen.getByRole("button", { name: "整理录用材料" })).toBeTruthy();
  expect(screen.queryByText(/默认福利/)).toBeNull();
});
it("includes the newly targeted fifth Offer within the four visible comparison selections", async () => {
  const memberRows = Array.from({ length: 5 }, (_,i) => ({id:i+1,applicationId:i === 4 ? 17 : i+1,offerId:i+1,company:"Compare "+(i+1),role:"PM"}));
  vi.stubGlobal("fetch",vi.fn(async (url) => Response.json({success:true,data:String(url).includes("comparison=1") ? memberRows : String(url) === "/api/offers" ? memberRows.map((m)=>({id:m.offerId,company:m.company,role:m.role,monthly_salary:30,months_per_year:12})) : []})));
  render(<ComparePage />);
  const target = await screen.findByRole("button",{name:/^Compare 5 未评估/});
  const row = target.closest("div.flex.items-start") || target.parentElement!;
  await waitFor(()=>expect((within(row as HTMLElement).getByRole("checkbox") as HTMLInputElement).checked).toBe(true));
  expect(screen.getAllByRole("checkbox").filter((node)=>(node as HTMLInputElement).checked)).toHaveLength(4);
});
it("saves supplied Offer terms then binds the exact persisted application member without evaluating", async () => {
  let linked = false;
  const writes: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init?: RequestInit) => {
    if (init?.method) {
      const body = JSON.parse(String(init.body)); writes.push(body);
      if (String(url) === "/api/offers") return Response.json({ success: true, data: { id: 55 } });
      linked = true; return Response.json({ success: true, entity: { offer_id: 55 } });
    }
    return Response.json({ success: true, data: String(url).includes("comparison=1") ? [{ id: 3, applicationId: 17, offerId: linked ? 55 : null, company: "EXACT_COMPARE_TARGET", role: "Product" }] : String(url) === "/api/offers" && linked ? [{ id: 55, company: "EXACT_COMPARE_TARGET", role: "Product", monthly_salary: 30, months_per_year: 12 }] : [] });
  }));
  render(<ComparePage />);
  fireEvent.click(await screen.findByRole("button", { name: "整理录用材料" }));
  expect(writes).toHaveLength(0);
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("月薪 K"), { target: { value: "30" } });
  fireEvent.click(dialog.getByRole("button", { name: /^保存$/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({ application_id: 17, monthly_salary: 30, annual_bonus: null });
  expect(writes[0]).not.toHaveProperty("has_social_insurance");
  expect(writes[1]).toEqual({ action: "add_comparison", id: 17 });
  expect(screen.getByRole("button", { name: "查看录用档案" })).toBeTruthy();
});
