import { beforeEach, describe, expect, it, vi } from "vitest";

const { getApplicationContext, trackApplication, updateApplicationStatus, mutateApplicationEntity, resolveCanonicalApplication } = vi.hoisted(() => ({
  getApplicationContext: vi.fn(),
  trackApplication: vi.fn(),
  updateApplicationStatus: vi.fn(),
  mutateApplicationEntity: vi.fn(),
  resolveCanonicalApplication: vi.fn(),
}));

vi.mock("@/lib/application-workflow", () => ({
  getApplicationContext,
  trackApplication,
  updateApplicationStatus,
  resolveCanonicalApplication,
}));
vi.mock("@/lib/server/application-entity-service", () => ({ mutateApplicationEntity }));

import { trackApplicationTool } from "@/lib/agent/tools/action/track-application";
import { updateApplicationStatusTool } from "@/lib/agent/tools/action/update-application-status";
import { saveApplicationInterviewTool } from "@/lib/agent/tools/action/save-application-interview";
import { getApplicationContextTool } from "@/lib/agent/tools/query/get-application-context";

describe("server Agent application tools", () => {
  beforeEach(() => {
    getApplicationContext.mockReset();
    trackApplication.mockReset();
    updateApplicationStatus.mockReset();
    mutateApplicationEntity.mockReset();
    resolveCanonicalApplication.mockReset();
    vi.unstubAllGlobals();
  });

  it("reads application context through the execution principal", async () => {
    getApplicationContext.mockResolvedValue({
      application: { id: 7, company: "甲公司", role: "AI 产品经理", status: "interview" },
      events: [{ id: 11 }],
      nextActions: [{ id: "retro", label: "面试复盘", intent: "复盘" }],
    });
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await getApplicationContextTool.handler(
      { id: 7 },
      {
        principal: { userId: "user-1" },
        runId: "run-1",
        allowlist: ["get_application_context"],
      },
    );

    expect(result).toMatchObject({ success: true, errorCategory: "ok" });
    expect(result.llmSummary).toContain("甲公司");
    expect(getApplicationContext).toHaveBeenCalledWith({ id: 7 }, "user-1");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("tracks an application through the execution principal with read-back evidence", async () => {
    trackApplication.mockResolvedValue({
      success: true,
      created: true,
      updated: false,
      data: { id: 7, company: "甲公司", role: "AI 产品经理", status: "applied" },
      event: { id: 12 },
      nextActions: [],
    });
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await trackApplicationTool.handler(
      { company: "甲公司", role: "AI 产品经理", status: "applied" },
      {
        principal: { userId: "user-1" },
        runId: "run-1",
        allowlist: ["track_application"],
      },
    );

    expect(result).toMatchObject({
      success: true,
      errorCategory: "ok",
      uiPayload: { readBackVerified: true },
    });
    expect(trackApplication).toHaveBeenCalledWith(
      expect.objectContaining({ company: "甲公司", source: "agent_chat" }),
      "user-1",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("updates application status through the execution principal with read-back evidence", async () => {
    updateApplicationStatus.mockResolvedValue({
      success: true,
      data: { id: 7, company: "甲公司", role: "AI 产品经理", status: "interview" },
      event: { id: 13 },
      nextActions: [],
    });
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await updateApplicationStatusTool.handler(
      { id: 7, status: "interview" },
      {
        principal: { userId: "user-1" },
        runId: "run-1",
        allowlist: ["update_application_status"],
      },
    );

    expect(result).toMatchObject({
      success: true,
      errorCategory: "ok",
      uiPayload: { readBackVerified: true },
    });
    expect(updateApplicationStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, status: "interview", source: "agent_chat" }),
      "user-1",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("tells the model that appendNote was appended instead of overwritten (N-14/F-10)", async () => {
    updateApplicationStatus.mockResolvedValue({
      success: true,
      data: { id: 18, company: "星澜科技", role: "AI 产品经理", status: "interview", notes: "旧备注：已投\n新备注：HR 约二面" },
      event: { id: 57 },
      nextActions: [],
    });

    const result = await updateApplicationStatusTool.handler(
      { id: 18, status: "interview", appendNote: "新备注：HR 约二面" },
      { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["update_application_status"] },
    );

    expect(result.llmSummary).toContain("备注已追加保存");
    expect(result.llmSummary).toContain("原有备注保留");
    expect(result.llmSummary).toContain("共 2 行");
    expect(result.llmSummary).not.toContain("覆盖原备注");
  });

  it("does not claim a note was written when nothing changed", async () => {
    updateApplicationStatus.mockResolvedValue({
      success: true,
      data: { id: 18, company: "星澜科技", role: "AI 产品经理", status: "interview", notes: "旧备注：已投" },
      nextActions: [],
    });

    const result = await updateApplicationStatusTool.handler(
      { id: 18, status: "interview", appendNote: "旧备注：已投" },
      { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["update_application_status"] },
    );

    expect(result.llmSummary).toContain("本次备注未产生写入");
  });

  it("states that interview notes were written so the model does not deny it (N-14)", async () => {
    mutateApplicationEntity.mockResolvedValue({
      data: { company: "星澜科技", role: "AI 产品经理", status: "interview", interviews: [{ round: 2, date: "2026-12-23 15:00" }] },
      entity: { id: 6 },
    });

    const result = await saveApplicationInterviewTool.handler(
      { id: 18, round: 2, scheduledAt: "2026-12-23T15:00:00+08:00", notes: "面试反馈：表达清楚，量化不足" },
      { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["save_application_interview"] },
    );

    expect(result.llmSummary).toContain("本轮备注已写入");
    expect(result.llmSummary).toContain("面试记录 ID 6");
  });

  it("does not write the same round twice in one run (F-14)", async () => {
    mutateApplicationEntity.mockResolvedValue({
      data: { company: "星澜科技", role: "AI 产品经理", status: "interview", interviews: [{ round: 2, date: "2026-12-23 15:00" }] },
      entity: { id: 11 },
    });
    const context = { principal: { userId: "user-1" }, runId: "run-f14-dedupe", allowlist: ["save_application_interview"] };

    const first = await saveApplicationInterviewTool.handler(
      { id: 18, round: 2, scheduledAt: "2026-12-23T15:00:00+08:00", notes: "第一次反馈" },
      context,
    );
    const second = await saveApplicationInterviewTool.handler(
      { id: 18, round: 2, scheduledAt: "2026-12-23T15:00:00+08:00", notes: "第二次反馈" },
      context,
    );

    expect(first.success).toBe(true);
    expect(first.data).toMatchObject({ entity: { id: 11 } });
    expect(second).toMatchObject({ success: true, data: { reused: true, applicationId: 18, round: 2, interviewId: 11 } });
    expect(second.llmSummary).toContain("未再写入");
    expect(mutateApplicationEntity).toHaveBeenCalledTimes(1);
  });

  it("the reused receipt ends the run through endRunWhen (F-14)", () => {
    expect(saveApplicationInterviewTool.outcome?.endRunWhen?.({
      success: true,
      data: { reused: true },
    })).toBe(true);
    expect(saveApplicationInterviewTool.outcome?.endRunWhen?.({
      success: true,
      data: { entity: { id: 11 } },
    })).toBe(false);
  });

  it("resolves an interview write to the canonical application instead of an exact-string duplicate (F2-01)", async () => {
    resolveCanonicalApplication.mockResolvedValue({
      application: { id: 18, company: "星澜网络科技有限公司", role: "电商数据分析师", status: "offer" },
      candidates: [],
      ambiguous: false,
    });
    mutateApplicationEntity.mockResolvedValue({
      data: { company: "星澜网络科技有限公司", role: "电商数据分析师", status: "offer", interviews: [{ round: 2, date: "2026-12-12 15:00" }] },
      entity: { id: 9 },
    });

    const result = await saveApplicationInterviewTool.handler(
      { company: "星澜网络科技", role: "电商数据分析师", round: 2, scheduledAt: "2026-12-12T15:00:00+08:00" },
      { principal: { userId: "user-1" }, runId: "run-f2-01", allowlist: ["save_application_interview"] },
    );

    expect(resolveCanonicalApplication).toHaveBeenCalledWith(
      expect.objectContaining({ company: "星澜网络科技", role: "电商数据分析师" }),
      "user-1",
    );
    expect(mutateApplicationEntity).toHaveBeenCalledWith("user-1", expect.objectContaining({ id: 18, round: 2 }));
    expect(result.success).toBe(true);
  });
});
