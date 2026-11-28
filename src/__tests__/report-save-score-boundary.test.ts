import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  reportQuery: vi.fn(),
  jdQuery: vi.fn(),
  trackApplication: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/data-repositories", () => ({
  withJDAnalysisTransaction: async (_userId: string, work: (context: unknown) => Promise<unknown>) => work({
    reportNum: 7,
    applications: {},
    client: { query: async (sql: string) => sql.includes("INSERT INTO jds") ? { rows: [{ id: 1 }] } : mocks.reportQuery() },
  }),
}));
vi.mock("@/lib/application-workflow", () => ({ trackApplicationWithRepositories: mocks.trackApplication }));

import { POST } from "@/app/api/report/save/route";

function request(score: number) {
  return new Request("http://localhost/api/report/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      company: "纸鸢科技",
      role: "产品经理",
      overallScore: score,
      archetype: "AI 产品经理",
      legitimacy: "真实",
      blocks: { a: { content: "职位概览", score: 4 } },
      jdText: "负责 AI 产品规划、用户研究和跨团队交付。".repeat(3),
      actions: { saveJD: true, addToTracker: true },
    }),
  });
}

describe("report save score boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ userId: "user-1" });
    mocks.reportQuery.mockResolvedValue({ rows: [] });
    mocks.jdQuery.mockResolvedValue({ rows: [{ id: 1 }] });
    mocks.trackApplication.mockResolvedValue({ success: true, data: { id: 1 } });
  });

  it("rejects 70/5 before any report, tracker or JD write", async () => {
    const response = await POST(request(70));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false, error: "JD 评分必须在 0–5 分之间" });
    expect(mocks.reportQuery).not.toHaveBeenCalled();
    expect(mocks.trackApplication).not.toHaveBeenCalled();
  });

  it("allows a valid five-point score through the existing save flow", async () => {
    const response = await POST(request(4.2));

    expect(response.status).toBe(200);
    expect(mocks.reportQuery).toHaveBeenCalled();
    expect(mocks.trackApplication).toHaveBeenCalledWith(expect.objectContaining({ score: 4.2, jdId: 1 }), "user-1", {});
  });
});
