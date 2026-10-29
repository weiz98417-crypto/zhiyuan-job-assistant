// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigate, replace: navigate }),
  useSearchParams: () => new URLSearchParams(useSyncExternalStore((update) => { window.addEventListener("popstate", update); return () => window.removeEventListener("popstate", update); }, () => window.location.search)),
}));
import TrackerPage from "@/app/tracker/page";
const states = ["evaluated", "applied", "responded", "interview", "offer", "rejected", "discarded", "skip"];
const rows = states.map((status, index) => ({ id: index + 1, num: index + 1, date: "2026-10-29", company: "Company " + status, role: "Role " + status, score: 4, status, interviews: [], reminders: [] }));
function navigate(url: string) { window.history.pushState(null, "", url); window.dispatchEvent(new PopStateEvent("popstate")); }
beforeEach(() => { window.history.replaceState(null, "", "/tracker?status=offer"); vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: rows }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("FIX-19 tracker workflows", () => {
  it("joins comparison before navigating, and stays with a visible error if the write fails", async () => {
    const send = vi.fn(async (_url: unknown, init?: RequestInit) => init?.method === "PATCH" ? Response.json({ success: false, error: "Controlled membership failure" }, { status: 503 }) : Response.json({ success: true, data: rows }));
    vi.stubGlobal("fetch", send);
    render(<TrackerPage />);
    await waitFor(() => expect(screen.getByText("Role offer")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "查看投递详情：Company offer Role offer" }));
    fireEvent.click(screen.getByRole("button", { name: "添加到Offer对比" }));
    await waitFor(() => expect(screen.getByText("Controlled membership failure")).toBeTruthy());
    expect(window.location.pathname).toBe("/tracker");
    send.mockImplementation(async (_url, init) => init?.method === "PATCH" ? Response.json({ success: true, data: rows[4], entity: { id: 17 } }) : Response.json({ success: true, data: rows }));
    fireEvent.click(screen.getByRole("button", { name: "添加到Offer对比" }));
    await waitFor(() => expect(window.location.pathname).toBe("/compare"));
    expect(window.location.search).toBe("?applicationId=5");
    const patch = send.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toMatchObject({ action: "add_comparison", id: 5 });
  });
  it("keeps URL, status control and exact collections synchronized for all eight statuses and navigation", async () => {
    render(<TrackerPage />);
    await waitFor(() => expect(screen.getByText("Role offer")).toBeTruthy());
    for (const status of states) {
      await act(async () => navigate("/tracker?status=" + status));
      await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(status));
      expect(screen.getAllByText(/^Role /)).toHaveLength(1);
      expect(screen.getByText("Role " + status)).toBeTruthy();
    }
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "applied" } });
    await waitFor(() => expect(window.location.search).toBe("?status=applied"));
    await act(async () => navigate("/tracker?status=invalid"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.getAllByText(/^Role /)).toHaveLength(8);
  });
});
