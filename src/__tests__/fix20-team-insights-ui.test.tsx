// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AdminInsightsPage from "@/app/admin/insights/page";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const emptyData = {
  overview: { totalUsers: 1, activeThisWeek: 0, pendingApprovals: 0, totalApplications: 0, totalReports: 0, totalJds: 0, totalOffers: 0, averageScore: 0 },
  pipelineFunnel: [], currentDistribution: [], historicalReach: { population: 0, unknownApplications: 0, stages: [] }, unknownStatuses: 0, unknownDates: 0,
  marketSignals: { directions: [], sources: [], cities: [] }, bottlenecks: [],
  agentQuality: { totalRuns: 0, toolSuccessRate: null, failedRuns: 0, readBackFailures: 0, routingIssues: 0, topFailureTypes: [] },
  sharedAssets: { referenceResumes: 0, sharedReferenceResumes: 0, reusedAssets: [], assetGaps: [] }, actionRecommendations: [], weeklyActivity: [], hotDirections: [], weeklyTrend: [],
};

it("shows an error and retry rather than zero achievements, then recovers to the successful empty state", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce({ ok: true, json: async () => emptyData });
  vi.stubGlobal("fetch", fetchMock);
  render(<AdminInsightsPage />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("追踪岗位")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("当前阶段分布")).toBeTruthy();
  expect(screen.getByText("暂无投递记录。" )).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("treats an incomplete successful response as unavailable instead of displaying an empty dashboard", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ overview: { totalApplications: 0 } }) }));
  render(<AdminInsightsPage />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  expect(screen.queryByText("当前阶段分布")).toBeNull();
});
