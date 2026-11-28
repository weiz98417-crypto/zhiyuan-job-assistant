import { beforeEach, describe, expect, it, vi } from "vitest";

const { getApplicationContext, trackApplication, updateApplicationStatus, mutateApplicationEntity, withApplicationEntities } = vi.hoisted(() => ({
  getApplicationContext: vi.fn(),
  trackApplication: vi.fn(),
  updateApplicationStatus: vi.fn(),
  mutateApplicationEntity: vi.fn(),
  withApplicationEntities: vi.fn(),
}));

vi.mock("@/lib/application-workflow", () => ({
  getApplicationContext,
  trackApplication,
  updateApplicationStatus,
}));
vi.mock("@/lib/server/application-entity-service", () => ({
  mutateApplicationEntity,
  withApplicationEntities,
}));

import { trackApplicationTool } from "@/lib/agent/tools/action/track-application";
import { updateApplicationStatusTool } from "@/lib/agent/tools/action/update-application-status";
import { createReminderTool, saveInterviewTool } from "@/lib/agent/tools/action/application-entities";
import { getApplicationContextTool } from "@/lib/agent/tools/query/get-application-context";

describe("server Agent application tools", () => {
  beforeEach(() => {
    getApplicationContext.mockReset();
    trackApplication.mockReset();
    updateApplicationStatus.mockReset();
    mutateApplicationEntity.mockReset();
    withApplicationEntities.mockReset();
    vi.unstubAllGlobals();
  });

  it("reads application context through the execution principal", async () => {
    getApplicationContext.mockResolvedValue({
      application: { id: 7, company: "甲公司", role: "AI 产品经理", status: "interview" },
      events: [{ id: 11 }],
      nextActions: [{ id: "retro", label: "面试复盘", intent: "复盘" }],
    });
    withApplicationEntities.mockResolvedValue([{
      id: 7, company: "甲公司", role: "AI 产品经理", status: "interview",
      interviews: [{ id: 9, round: 1, date: "2026-12-03T06:00:00.000Z" }],
      reminders: [{ id: 10, status: "pending", dueAt: "2026-12-02T06:00:00.000Z" }],
    }]);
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
    expect(withApplicationEntities).toHaveBeenCalledWith([expect.objectContaining({ id: 7 })], "user-1");
    expect(result.rawData).toMatchObject({ application: { interviews: [expect.objectContaining({ id: 9 })], reminders: [expect.objectContaining({ id: 10 })] } });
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

  it("previews an interview before any write and waits for confirmation", async () => {
    const preview = await saveInterviewTool.handler(
      { id: 7, round: 1, scheduledAt: "2026-12-03T14:00:00+08:00", contact: "陈女士", location: "合成线上会议" },
      { principal: { userId: "user-1" }, runId: "run-1", requestId: "request-1", allowlist: ["save_interview"] },
    );
    expect(preview).toMatchObject({ success: true, data: { preview: true, action: "save_interview" }, uiPayload: { action: "preview_save_interview", preview: true } });
    expect(saveInterviewTool.outcome?.waitsForUser?.(preview)).toBe(true);
    expect(mutateApplicationEntity).not.toHaveBeenCalled();
  });

  it("previews a reminder and preserves an explicit follow-up plan after confirmation", async () => {
    const context = { principal: { userId: "user-1" }, runId: "run-1", requestId: "request-1", allowlist: ["create_reminder"] };
    const preview = await createReminderTool.handler({ id: 7, dueAt: "2026-12-04T10:00:00+08:00", title: "确认链接和结果", plan: "先确认链接，再确认结果和下一轮" }, context);
    expect(preview).toMatchObject({ success: true, data: { preview: true, action: "create_reminder", plan: "先确认链接，再确认结果和下一轮" } });
    expect(createReminderTool.outcome?.waitsForUser?.(preview)).toBe(true);
    expect(mutateApplicationEntity).not.toHaveBeenCalled();

    mutateApplicationEntity.mockResolvedValue({
      success: true, replayed: false,
      data: { id: 7, reminders: [{ id: 12, requestId: "run-1:r:plan", status: "pending" }] },
      entity: { id: 12 },
    });
    const saved = await createReminderTool.handler({ id: 7, dueAt: "2026-12-04T10:00:00+08:00", title: "确认链接和结果", plan: "先确认链接，再确认结果和下一轮", confirmed: true }, context);
    expect(mutateApplicationEntity).toHaveBeenCalledWith("user-1", expect.objectContaining({ plan: "先确认链接，再确认结果和下一轮", confirmed: true }));
    expect(saved.data).toMatchObject({ plan: "先确认链接，再确认结果和下一轮" });
  });

  it("saves an interview through the principal with application source and read-back evidence", async () => {
    mutateApplicationEntity.mockResolvedValue({
      success: true,
      data: { id: 7, company: "甲公司", role: "AI 产品经理", status: "interview", interviews: [{ id: 9, round: 1 }], reminders: [] },
      entity: { id: 9, round: 1 },
    });
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Worker must not call relative HTTP"); }));

    const result = await saveInterviewTool.handler(
      { id: 7, round: 1, scheduledAt: "2026-12-03T14:00:00+08:00", contact: "陈女士", location: "合成线上会议", confirmed: true },
      { principal: { userId: "user-1" }, runId: "run-1", requestId: "request-1", allowlist: ["save_interview"] },
    );

    expect(result).toMatchObject({ success: true, errorCategory: "ok", uiPayload: { type: "application_context", action: "save_interview", readBackVerified: true } });
    expect(mutateApplicationEntity).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ action: "save_interview", id: 7, round: 1, source: "agent_chat" }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("creates a reminder with a stable request id and honest non-notification semantics", async () => {
    mutateApplicationEntity.mockResolvedValue({
      success: true,
      data: { id: 7, company: "甲公司", role: "AI 产品经理", status: "interview", interviews: [], reminders: [{ id: 10, status: "pending" }] },
      entity: { id: 10, status: "pending" },
    });
    const context = { principal: { userId: "user-1" }, runId: "run-1", requestId: "request-1", allowlist: ["create_reminder"] };
    const params = { id: 7, dueAt: "2026-12-02T14:00:00+08:00", title: "确认A首面安排", confirmed: true };

    const first = await createReminderTool.handler(params, context);
    const replay = await createReminderTool.handler(params, context);

    expect(first).toMatchObject({ success: true, errorCategory: "ok", uiPayload: { type: "application_context", action: "create_reminder", readBackVerified: true } });
    expect(first.llmSummary).toContain("不会自动发送通知");
    expect(replay.success).toBe(true);
    expect(mutateApplicationEntity.mock.calls[0][1].requestId).toBe(mutateApplicationEntity.mock.calls[1][1].requestId);
    expect(mutateApplicationEntity.mock.calls[0][1]).toMatchObject({ action: "create_reminder", id: 7, source: "agent_chat" });
  });

  it("marks reminder completion only after this Run's requested count is read back", async () => {
    const context = {
      principal: { userId: "user-1" }, runId: "run-1", requestId: "request-1", allowlist: ["create_reminder"],
      taskContract: { target: "创建两个提醒：2026-12-02 14:00、2026-12-03 13:30" },
    };
    mutateApplicationEntity.mockResolvedValueOnce({
      success: true, replayed: false,
      data: { id: 7, reminders: [{ id: 10, requestId: "run-1:r:first", status: "pending" }] },
      entity: { id: 10 },
    });
    const first = await createReminderTool.handler({ id: 7, dueAt: "2026-12-02T14:00:00+08:00", title: "第一条", confirmed: true }, context);
    expect(first.data).toMatchObject({ requestedReminderCount: 2, runReminderCount: 1, allRequestedRemindersPersisted: false });

    mutateApplicationEntity.mockResolvedValueOnce({
      success: true, replayed: false,
      data: { id: 7, reminders: [{ id: 10, requestId: "run-1:r:first" }, { id: 11, requestId: "run-1:r:second" }] },
      entity: { id: 11 },
    });
    const second = await createReminderTool.handler({ id: 7, dueAt: "2026-12-03T13:30:00+08:00", title: "第二条", confirmed: true }, context);
    expect(second.data).toMatchObject({ requestedReminderCount: 2, runReminderCount: 2, allRequestedRemindersPersisted: true });

    mutateApplicationEntity.mockResolvedValueOnce({
      success: true, replayed: true,
      data: { id: 7, reminders: [{ id: 10, requestId: "run-1:r:first" }, { id: 11, requestId: "run-1:r:second" }] },
      entity: { id: 10 },
    });
    const replay = await createReminderTool.handler({ id: 7, dueAt: "2026-12-02T14:00:00+08:00", title: "第一条", confirmed: true }, context);
    expect(replay.data).toMatchObject({ replayed: true, allRequestedRemindersPersisted: true });
  });
});
