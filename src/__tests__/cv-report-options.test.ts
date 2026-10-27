import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCvTargetReports } from "@/lib/cv-report-options";

afterEach(() => vi.unstubAllGlobals());

describe("CV target reports", () => {
  it("loads complete server reports without a populated local database", async () => {
    const fetchMock = vi.fn(async () => Response.json({ success: true, data: [{
      id: 18, report_num: 42, company: "甲公司", role: "产品经理", date: "2026-10-26", archetype: "产品",
      overall_score: 4, legitimacy: "normal", blocks_json: JSON.stringify({ a: { content: "岗位分析", score: 4 }, b: { content: "匹配SQL", score: 3 } }),
      keywords_json: '["SQL","用户研究"]', created_at: "2026-10-26T00:00:00.000Z",
    }] }));
    vi.stubGlobal("fetch", fetchMock);
    const reports = await loadCvTargetReports();
    expect(reports[0]).toMatchObject({ id: 18, reportNum: 42, company: "甲公司", role: "产品经理", keywords: ["SQL", "用户研究"] });
    expect(reports[0].blocks.b).toBe("匹配SQL");
    expect(fetchMock).toHaveBeenCalledWith("/api/data/reports", { cache: "no-store" });
  });

  it("reports a server failure instead of returning stale local targets", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false }, { status: 500 })));
    await expect(loadCvTargetReports()).rejects.toThrow("目标报告加载失败");
  });
});
