// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/use-toast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
import DiscoverPage from "@/app/discover/page";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("loads source diagnostics on demand when a failed history item is expanded", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    if (url.startsWith("/api/scan/history")) return Response.json({ success: true, data: { total: 1, history: [{
      scanId: "scan-1", status: "failed", createdAt: "2026-11-28T10:00:00.000Z", companiesDone: 1, companiesTotal: 1,
      jobsFound: 0, jobsNew: 0, totalJobs: 0, failedCompanies: [{ company: "超时公司", error: "timeout", level: "ERROR" }],
      titleFilter: { positive: ["AI产品经理"], negative: [] }, locationFilter: "上海", maxResults: 50,
    }] } });
    if (url.startsWith("/api/scan/status?scanId=")) return Response.json({ success: true, data: {
      scanId: "scan-1", status: "failed", companiesDone: 1, companiesTotal: 1, jobsFound: 0, jobsNew: 0, durationMs: 1234,
      companies: [{ name: "超时公司", status: "failed", attempted: 3, parsed: 2, matched: 1, inserted: 0, error: "来源请求超时" }],
    } });
    if (url.startsWith("/api/scan/status?active=")) return Response.json({ success: true, data: null });
    return Response.json({ success: true, data: { jobs: [] } });
  }));
  render(<DiscoverPage />);
  fireEvent.click(await screen.findByRole("button", { name: "扫描历史" }));
  const item = await screen.findByRole("button", { name: /发现 0 个/ });
  fireEvent.click(item);
  await waitFor(() => expect(screen.getByText(/尝试 3 · 解析 2 · 匹配 1 · 新增 0/)).toBeTruthy());
  expect(screen.getByText("来源请求超时")).toBeTruthy();
  expect(screen.getByText("耗时 1.2s")).toBeTruthy();
  expect(calls.some((url) => url.includes("/api/scan/status?scanId=scan-1"))).toBe(true);
});
