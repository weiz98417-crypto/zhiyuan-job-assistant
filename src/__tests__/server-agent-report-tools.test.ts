import { beforeEach, describe, expect, it, vi } from "vitest";

const { getReport, getOfferReport, listReports } = vi.hoisted(() => ({
  getReport: vi.fn(),
  getOfferReport: vi.fn(),
  listReports: vi.fn(),
}));

vi.mock("@/lib/agent/runtime/agent-read-service", () => ({
  getAgentReadService: () => ({ getReport, getOfferReport, listReports }),
}));

import { getReportDetail } from "@/lib/agent/tools/query/get-report-detail";
import { readOfferReport } from "@/lib/agent/tools/query/read-offer-report";

describe("server Agent report tools", () => {
  beforeEach(() => {
    getReport.mockReset();
    getOfferReport.mockReset();
    listReports.mockReset();
    vi.unstubAllGlobals();
  });

  it("lists reports through the execution principal", async () => {
    listReports.mockResolvedValue([
      {
        report_num: 12,
        company: "甲公司",
        role: "AI 产品经理",
        date: "2026-08-24",
        overall_score: 4.5,
      },
    ]);
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await getReportDetail.handler(
      { list: true },
      {
        principal: { userId: "user-1" },
        runId: "run-1",
        allowlist: ["get_report_detail"],
      },
    );

    expect(result).toMatchObject({ success: true, errorCategory: "ok" });
    expect(result.llmSummary).toContain("甲公司");
    expect(listReports).toHaveBeenCalledWith({ userId: "user-1" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads report detail through the execution principal", async () => {
    getReport.mockResolvedValue({
      report_num: 12,
      company: "甲公司",
      role: "AI 产品经理",
      date: "2026-08-24",
      overall_score: 4.5,
      archetype: "builder",
      blocks_json: JSON.stringify({ a: { content: "负责 Agent 产品", score: 4 } }),
    });
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await getReportDetail.handler(
      { reportNum: 12 },
      {
        principal: { userId: "user-1" },
        runId: "run-1",
        allowlist: ["get_report_detail"],
      },
    );

    expect(result).toMatchObject({ success: true, errorCategory: "ok" });
    expect(result.llmSummary).toContain("负责 Agent 产品");
    expect(getReport).toHaveBeenCalledWith({ userId: "user-1" }, 12);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps historical invalid scores out of Agent report summaries", async () => {
    const report = {
      report_num: 70,
      company: "甲公司",
      role: "AI 产品经理",
      date: "2026-08-24",
      overall_score: 70,
      archetype: "builder",
      blocks_json: JSON.stringify({ a: "历史有效正文" }),
    };
    listReports.mockResolvedValue([report]);
    getReport.mockResolvedValue(report);

    const listed = await getReportDetail.handler({ list: true }, {
      principal: { userId: "user-1" },
      runId: "run-1",
      allowlist: ["get_report_detail"],
    });
    const detail = await getReportDetail.handler({ reportNum: 70 }, {
      principal: { userId: "user-1" },
      runId: "run-1",
      allowlist: ["get_report_detail"],
    });

    expect(listed.llmSummary).toContain("待复核");
    expect(detail.llmSummary).toContain("总分 待复核");
    expect(listed.llmSummary).not.toContain("70/5");
    expect(detail.llmSummary).not.toContain("70/5");
    expect(detail.rawData).toMatchObject({ overall_score: 70 });
  });
  it("rejects unreadable report bodies instead of summarizing an empty success", async () => {
    getReport.mockResolvedValue({ report_num: 12, blocks_json: "{}" });
    const result = await getReportDetail.handler({ reportNum: 12 }, { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["get_report_detail"] });
    expect(result.success).toBe(false);
    expect(result.error).toContain("报告正文无法读取");
    expect(result.uiPayload).toBeUndefined();
  });
  it("keeps an HTTP storage outage retryable without exposing internal errors or listing other reports", async () => {
    const send = vi.fn(async () => Response.json({ success: false, error: "private SELECT failed" }, { status: 503 }));
    vi.stubGlobal("fetch", send);
    const result = await getReportDetail.handler({ reportNum: 12 });
    expect(result).toMatchObject({ success: false, errorCategory: "transient" });
    expect(result.error).not.toMatch(/SELECT|private/);
    expect(send).toHaveBeenCalledOnce();
  });
  it("refuses a response for a different report identity", async () => {
    getReport.mockResolvedValue({ report_num: 13, blocks_json: '{"a":"WRONG_REPORT_BODY"}' });
    const result = await getReportDetail.handler({ reportNum: 12 }, { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["get_report_detail"] });
    expect(result.success).toBe(false);
    expect(result.uiPayload).toBeUndefined();
    expect(result.rawData).toBeUndefined();
  });
  it("does not disguise a report storage failure as an absent report or list", async () => {
    getReport.mockRejectedValue(new Error("private database SELECT failed"));
    const result = await getReportDetail.handler({ reportNum: 12 }, { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["get_report_detail"] });
    expect(result).toMatchObject({ success: false, errorCategory: "transient" });
    expect(result.error).not.toMatch(/SELECT|private database/);
    listReports.mockRejectedValue(new Error("private database SELECT failed"));
    const list = await getReportDetail.handler({ list: true }, { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["get_report_detail"] });
    expect(list).toMatchObject({ success: false, errorCategory: "transient" });
    expect(list.error).not.toMatch(/SELECT|private database/);
  });

  it("reads an Offer report through the execution principal", async () => {
    getOfferReport.mockResolvedValue({
      id: 7,
      report_type: "single",
      model_version: "v1",
      offer_id: 3,
      overall_score: 4.2,
      verdict: "accept",
      summary: "值得推进",
      offer_snapshot_json: JSON.stringify({ company: "甲公司", role: "AI 产品经理" }),
      modules_json: "[]",
      red_flags_json: JSON.stringify(["年终不确定"]),
      missing_info_json: JSON.stringify(["社保基数"]),
      negotiation_levers_json: "[]",
      hr_questions_json: "[]",
      assumptions_json: "[]",
      take_home_json: "{}",
      created_at: "2026-08-24T10:00:00.000Z",
    });
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call localhost HTTP");
    }));

    const result = await readOfferReport.handler(
      { offerReportId: 7 },
      {
        principal: { userId: "user-1" },
        runId: "run-1",
        allowlist: ["read_offer_report"],
      },
    );

    expect(result).toMatchObject({
      success: true,
      errorCategory: "ok",
      uiPayload: { type: "offer_report", reportId: 7 },
    });
    expect(getOfferReport).toHaveBeenCalledWith({ userId: "user-1" }, 7);
    expect(fetch).not.toHaveBeenCalled();
  });
});
