// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AnalyticsPage from "@/app/analytics/page";
import type { AnalyticsSnapshot } from "@/lib/analytics-snapshot";

vi.mock("recharts", () => ({
  ResponsiveContainer: () => null,
  BarChart: () => null,
  Bar: () => null,
  LineChart: () => null,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  Legend: () => null,
}));

const fetchMock = vi.fn();
const period = { start: "2026-10-24T04:00:00.000Z", end: "2026-10-31T04:00:00.000Z" };
const stats = {
  totalApplications: 8,
  applicationsSent: 1,
  responsesReceived: 1,
  interviewsReached: 1,
  interviewsScheduled: 1,
  offersReceived: 1,
};
const recent: AnalyticsSnapshot = {
  asOf: period.end,
  range: "8w",
  period: { start: "2026-09-05T04:00:00.000Z", end: period.end, timeZone: "Asia/Shanghai" },
  totalApplications: 8,
  ownedApplications: 9,
  unknownDates: 0,
  unknownStatuses: 0,
  currentDistribution: [
    { stage: "evaluated", count: 1, share: 13 },
    { stage: "applied", count: 1, share: 13 },
    { stage: "responded", count: 1, share: 13 },
    { stage: "interview", count: 1, share: 13 },
    { stage: "offer", count: 1, share: 13 },
    { stage: "rejected", count: 1, share: 13 },
    { stage: "discarded", count: 1, share: 13 },
    { stage: "skip", count: 1, share: 13 },
  ],
  historicalReach: {
    population: 9,
    unknownApplications: 8,
    stages: [
      { stage: "evaluated", count: 0, share: 0 },
      { stage: "applied", count: 0, share: 0 },
      { stage: "responded", count: 0, share: 0 },
      { stage: "interview", count: 0, share: 0 },
      { stage: "offer", count: 1, share: 11 },
      { stage: "rejected", count: 0, share: 0 },
      { stage: "discarded", count: 0, share: 0 },
      { stage: "skip", count: 0, share: 0 },
    ],
  },
  rejections: { total: 1, unknown: 1, reasons: [] },
  weeklyTrend: [
    {
      start: period.start,
      end: period.end,
      label: "2026-10-24 – 2026-10-31",
      newApplications: 8,
      applied: 1,
      responded: 1,
      interview: 1,
      offer: 1,
    },
  ],
  week: { period, stats, applications: [], events: [], interviews: [] },
  previousWeek: {
    period: { start: "2026-10-17T04:00:00.000Z", end: period.start },
    stats: {
      totalApplications: 0,
      applicationsSent: 0,
      responsesReceived: 0,
      interviewsReached: 0,
      interviewsScheduled: 0,
      offersReceived: 0,
    },
    applications: [],
    events: [],
    interviews: [],
  },
  applications: [],
};
const allHistory: AnalyticsSnapshot = {
  ...recent,
  range: "all",
  period: { ...recent.period, start: "2026-08-22T04:00:00.000Z" },
  totalApplications: 9,
  currentDistribution: [
    { stage: "evaluated", count: 1, share: 11 },
    { stage: "applied", count: 1, share: 11 },
    { stage: "responded", count: 1, share: 11 },
    { stage: "interview", count: 1, share: 11 },
    { stage: "offer", count: 1, share: 11 },
    { stage: "rejected", count: 2, share: 22 },
    { stage: "discarded", count: 1, share: 11 },
    { stage: "skip", count: 1, share: 11 },
  ],
  rejections: {
    total: 2,
    unknown: 1,
    reasons: [
      {
        reason: "岗位冻结",
        count: 1,
        applicationIds: [9],
        evidenceIds: [27],
        evidence: [
          { kind: "memory_fact", id: 27, source: "用户确认", quote: "我确认这家公司的岗位已经冻结。" },
        ],
      },
    ],
  },
  weeklyTrend: [
    {
      start: "2026-08-22T04:00:00.000Z",
      end: "2026-08-29T04:00:00.000Z",
      label: "2026-08-22 – 2026-08-29",
      newApplications: 1,
      applied: 0,
      responded: 0,
      interview: 0,
      offer: 0,
    },
    ...recent.weeklyTrend,
  ],
};

function response(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (url: string) =>
    url.includes("perception") ? response({ success: false }, 503) : response({ success: true, data: recent }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("analytics page data integrity", () => {
  it("shows a failed load with retry instead of treating 503 as an empty account", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ success: false, error: "unavailable" }),
    });
    render(<AnalyticsPage />);

    expect((await screen.findByRole("alert")).textContent).toContain("统计数据加载失败");
    expect(screen.getByRole("button", { name: "重试加载" })).toBeTruthy();
    expect(screen.queryByText("还没有数据")).toBeNull();
    expect(screen.queryByRole("button", { name: "生成 AI 周报" })).toBeNull();
  });

  it("rejects a successful response with missing weekly statistics instead of showing blank facts", async () => {
    fetchMock.mockResolvedValue(response({ success: true, data: { ...recent, week: { ...recent.week, stats: {} } } }));
    render(<AnalyticsPage />);

    expect((await screen.findByRole("alert")).textContent).toContain("统计数据加载失败");
    expect(screen.queryByRole("table", { name: "最近7天摘要" })).toBeNull();
    expect(screen.queryByRole("button", { name: "生成 AI 周报" })).toBeNull();
  });

  it("recovers from 503 and renders the exact stage counts, evidence gaps and weekly facts", async () => {
    let failed = true;
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("perception") || failed
        ? response({ success: false }, 503)
        : response({ success: true, data: recent }),
    );
    render(<AnalyticsPage />);
    await screen.findByRole("alert");
    failed = false;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));

    const table = await screen.findByRole("table", { name: "当前阶段分布" });
    expect(within(table).getAllByRole("row")).toHaveLength(9);
    expect(within(table).getByRole("row", { name: "已获Offer 1 13%" })).toBeTruthy();
    expect(screen.getByLabelText("统计范围").textContent).toContain("共 8 条；账号共有 9 条");
    expect(screen.getByText(/其中 1 条没有明确来源的拒因/)).toBeTruthy();
    expect(screen.getByText(/8 条投递缺少可用阶段事件/)).toBeTruthy();
    expect(
      within(screen.getByRole("table", { name: "最近7天摘要" })).getByRole("row", { name: "实际投递 1 0" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/3-4 周/)).toBeNull();
  });

  it("changes the actual displayed cohort and dated trend when selecting all history", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("perception")
        ? response({ success: false }, 503)
        : response({ success: true, data: url.endsWith("range=all") ? allHistory : recent }),
    );
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "当前阶段分布" });
    fireEvent.click(screen.getByRole("button", { name: "全部" }));

    expect(await screen.findByRole("heading", { name: "全部历史趋势" })).toBeTruthy();
    expect(screen.getByLabelText("统计范围").textContent).toContain("共 9 条；账号共有 9 条");
    expect(
      within(screen.getByRole("table", { name: "当前阶段分布" })).getByRole("row", { name: "已拒绝 2 22%" }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("table", { name: "时间范围趋势" })).getByRole("row", {
        name: "2026-08-22 – 2026-08-29 1 0 0 0 0",
      }),
    ).toBeTruthy();
    expect(screen.getByText("岗位冻结：1 条")).toBeTruthy();
    const sources = screen.getByText("查看来源记录").closest("details")!;
    expect(sources.open).toBe(false);
    fireEvent.click(screen.getByText("查看来源记录"));
    expect(sources.open).toBe(true);
    expect(within(sources).getByText("投递 ID：9")).toBeTruthy();
    expect(within(sources).getByText("记忆事实 #27")).toBeTruthy();
    expect(within(sources).getByText("来源：用户确认")).toBeTruthy();
    expect(within(sources).getByText("我确认这家公司的岗位已经冻结。")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/analytics?range=all")).toBe(true);
  });

  it("ignores a late old-range response after the user switches to all history", async () => {
    let finishOld!: (value: ReturnType<typeof response>) => void;
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("perception")) return Promise.resolve(response({ success: false }, 503));
      if (url.endsWith("range=all")) return Promise.resolve(response({ success: true, data: allHistory }));
      return new Promise((resolve) => {
        finishOld = resolve;
      });
    });
    render(<AnalyticsPage />);
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    await screen.findByRole("heading", { name: "全部历史趋势" });
    await act(async () => {
      finishOld(response({ success: true, data: recent }));
    });

    expect(screen.getByLabelText("统计范围").textContent).toContain("共 9 条；账号共有 9 条");
    expect(screen.queryByRole("heading", { name: "近8周趋势" })).toBeNull();
    expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("distinguishes an authenticated empty account from a failed load", async () => {
    const empty: AnalyticsSnapshot = {
      ...recent,
      totalApplications: 0,
      ownedApplications: 0,
      currentDistribution: recent.currentDistribution.map((row) => ({ ...row, count: 0, share: 0 })),
      historicalReach: {
        population: 0,
        unknownApplications: 0,
        stages: recent.historicalReach.stages.map((row) => ({ ...row, count: 0, share: 0 })),
      },
      rejections: { total: 0, unknown: 0, reasons: [] },
      weeklyTrend: [],
      week: { ...recent.week, stats: recent.previousWeek.stats },
    };
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("perception") ? response({ success: false }, 503) : response({ success: true, data: empty }),
    );
    render(<AnalyticsPage />);

    expect(await screen.findByRole("heading", { name: "还没有数据" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "生成 AI 周报" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("requests a server-derived report once and clears previous success when the next generation fails", async () => {
    let finishReport!: (value: ReturnType<typeof response>) => void;
    let reportCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("perception")) return response({ success: false }, 503);
      if (url.includes("weekly-report")) {
        reportCalls++;
        if (reportCalls === 1)
          return new Promise((resolve) => {
            finishReport = resolve;
          });
        return response({ success: false }, 503);
      }
      return response({ success: true, data: recent });
    });
    render(<AnalyticsPage />);
    const button = await screen.findByRole("button", { name: "生成 AI 周报" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(reportCalls).toBe(1);
    expect((screen.getByRole("button", { name: "正在生成周报…" }) as HTMLButtonElement).disabled).toBe(true);
    const request = fetchMock.mock.calls.find(([url]) => url.includes("weekly-report"));
    expect(request?.[1].body).toBe("{}");
    await act(async () => {
      finishReport(
        response({
          success: true,
          data: { period, stats, aiCommentary: "下一步请确认面试时间。", encouragement: "保持节奏。" },
        }),
      );
    });
    expect(screen.getByRole("region", { name: "AI 周报结果" }).textContent).toContain("下一步请确认面试时间。");
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 周报" }));

    expect((await screen.findByRole("alert")).textContent).toContain("周报生成失败");
    expect(screen.queryByRole("region", { name: "AI 周报结果" })).toBeNull();
    expect(screen.queryByText("下一步请确认面试时间。")).toBeNull();
  });
});
