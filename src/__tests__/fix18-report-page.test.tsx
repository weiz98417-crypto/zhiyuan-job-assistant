// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (url: string) => { window.history.pushState(null, "", url); window.dispatchEvent(new PopStateEvent("popstate")); } }),
  useSearchParams: () => new URLSearchParams(useSyncExternalStore((update) => { window.addEventListener("popstate", update); return () => window.removeEventListener("popstate", update); }, () => window.location.search)),
}));
import ReportsPage from "@/app/evaluate/reports/page";
const row = (num: number) => ({ id: num + 100, report_num: num, date: "2026-10-29", company: "Same Company", role: "Role " + num, overall_score: 4, archetype: "builder", keywords_json: "[]", blocks_json: JSON.stringify({ a: "EXACT_BODY_" + num }) });
function navigate(url: string) { window.history.pushState(null, "", url); window.dispatchEvent(new PopStateEvent("popstate")); }
beforeEach(() => { window.history.replaceState(null, "", "/evaluate/reports?report=21"); vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("FIX-18 report deep links and recovery", () => {
  it.each([{ keywords: { sql: true }, match: false }, { keywords: ["SQL", null, 42], match: true }])("keeps malformed historical keywords from breaking search: $keywords", async ({ keywords, match }) => {
    window.history.replaceState(null, "", "/evaluate/reports");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: [{ ...row(21), keywords_json: JSON.stringify(keywords) }] })));
    render(<ReportsPage />);
    await waitFor(() => expect(screen.getByText("Role 21")).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText("搜索公司、职位、关键词..."), { target: { value: "SQL" } });
    if (match) expect(screen.getByText("Role 21")).toBeTruthy();
    else expect(screen.getByText("没有找到匹配的报告")).toBeTruthy();
  });
  it("reads the exact deep link independently of the list and follows browser navigation without stale body", async () => {
    let release!: (response: Response) => void;
    const oldRequest = new Promise<Response>((resolve) => { release = resolve; });
    const send = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === "/api/data/reports") return Response.json({ success: true, data: [] });
      if (String(url) === "/api/data/reports/21") return oldRequest;
      if (String(url) === "/api/data/reports/22") return Response.json({ success: true, data: row(22), contentState: "partial", missingBlocks: ["b", "c", "d", "e", "f", "g"] });
      return Response.json({ success: false }, { status: 404 });
    });
    vi.stubGlobal("fetch", send);
    render(<ReportsPage />);
    await waitFor(() => expect(send).toHaveBeenCalledWith("/api/data/reports/21", expect.anything()));
    await act(async () => navigate("/evaluate/reports?report=22"));
    await waitFor(() => expect(screen.getByText("EXACT_BODY_22")).toBeTruthy());
    await act(async () => release(Response.json({ success: true, data: row(21) })));
    expect(screen.queryByText("EXACT_BODY_21")).toBeNull();
    expect(screen.getByText(/正文不完整/)).toBeTruthy();
    expect(screen.getByText("下载 PDF").getAttribute("href")).toBe("/api/reports/22/pdf");
    await act(async () => navigate("/evaluate/reports"));
    await waitFor(() => expect(screen.queryByText("EXACT_BODY_22")).toBeNull());
  });
  it("shows explicit missing, invalid and unreadable targets with retry instead of another report or empty success", async () => {
    const send = vi.fn<typeof fetch>(async (url) => String(url) === "/api/data/reports"
      ? Response.json({ success: true, data: [row(22)] })
      : Response.json({ success: false, code: "REPORT_UNREADABLE", error: "报告正文无法读取" }, { status: 422 }));
    vi.stubGlobal("fetch", send);
    render(<ReportsPage />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("报告正文无法读取"));
    expect(screen.queryByText("EXACT_BODY_22")).toBeNull();
    send.mockImplementation(async (url) => String(url) === "/api/data/reports" ? Response.json({ success: true, data: [row(22)] }) : Response.json({ success: true, data: row(21), contentState: "partial", missingBlocks: ["b"] }));
    fireEvent.click(screen.getByRole("button", { name: "重试读取报告" }));
    await waitFor(() => expect(screen.getByText("EXACT_BODY_21")).toBeTruthy());
    await act(async () => navigate("/evaluate/reports?report=21abc"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("报告编号无效"));
    expect(screen.queryByText("EXACT_BODY_21")).toBeNull();
    expect(send.mock.calls.some(([url]) => String(url).includes("21abc"))).toBe(false);
    send.mockImplementation(async () => Response.json({ success: false, error: "报告不存在" }, { status: 404 }));
    await act(async () => navigate("/evaluate/reports?report=999"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("报告不存在"));
  });
  it("marks a report already in the tracker and disables the duplicate button", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url) === "/api/data/applications") return Response.json({ success: true, data: [{ report_path: "/evaluate/reports?report=21" }] });
      if (String(url) === "/api/data/reports") return Response.json({ success: true, data: [row(21)] });
      return Response.json({ success: true, data: row(21) });
    }));
    render(<ReportsPage />);
    await waitFor(() => expect(screen.getByText("EXACT_BODY_21")).toBeTruthy());
    const button = await screen.findByRole("button", { name: /已在追踪中/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /^加入追踪$/ })).toBeNull();
  });
});
