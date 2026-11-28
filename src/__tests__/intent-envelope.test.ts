import { afterEach, describe, expect, it, vi } from "vitest";

const completeMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ai/model-gateway", () => ({
  complete: completeMock,
  getThinkModelChain: vi.fn(() => []),
}));

import { resolveIntentEnvelope } from "@/lib/agent/intent-envelope";
import { routeAgentTask } from "@/lib/agent/task-routing";
import { isExplicitGuidedTaskCancel, readGuidedSession, startOrContinueGuidedSession } from "@/lib/agent/guided-session-state";

function llmReply(primaryTask: string, confidence: "high" | "medium" | "low"): string {
  return JSON.stringify({ primaryTask, confidence });
}

afterEach(() => {
  completeMock.mockReset();
});

describe("IntentEnvelope (M2)", () => {
  const activeInterview = startOrContinueGuidedSession({ taskType: "interview_coaching", phase: "answering_question" });
  const activePositioning = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });

  it("preserves explicit task exits while not confusing stopped questions with cancellation", () => {
    expect(isExplicitGuidedTaskCancel("不用继续问我问题了，先总结。")).toBe(false);
    expect(isExplicitGuidedTaskCancel("停止当前自我定位")).toBe(true);
  });

  it("does not let a finished positioning lock hide a later guided task", () => {
    const resume = startOrContinueGuidedSession({ taskType: "resume_edit" });
    expect(readGuidedSession({ serverGuidedSession: { ...activePositioning, status: "cancelled" }, guidedSession: resume })?.taskType).toBe("resume_edit");
    expect(readGuidedSession({ serverGuidedSession: activePositioning, guidedSession: resume })?.taskType).toBe("career_positioning_guidance");
  });

  it.each([
    "是我根据这80条工单做的分类和检索草图。第一版有没有推翻重来，我没有可靠记录，不想编。",
    "访谈原话和我当时预期的差异没有可靠记录，我不想编。能确认的是我整理了3位使用者的需求、核对周报口径；我自己的固定周报从5小时变为2小时，只是个人环节节省3小时。请基于这些已经确认的事实继续，不要把未知补成事实。",
    "我是在回答刚才的追问，不是在做模拟面试，请继续自我定位。",
  ])("keeps a positioning answer in its active task despite a high-confidence interview misclassification: %s", async (content) => {
    completeMock.mockResolvedValue({ text: llmReply("interview_coaching", "high"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content, activeGuidedSession: activePositioning });
    expect(resolution).toMatchObject({ kind: "resolved", envelope: { primaryTask: "career_positioning_guidance" } });
  });

  it("keeps a positioning direction request with no resume despite a high-confidence resume classification", async () => {
    completeMock.mockResolvedValue({ text: llmReply("resume_query", "high"), modelUsed: "test" });
    const content = "没有，我还没有具体在招岗位、心仪公司，也没有简历。请先基于我们已经聊过的经历和限制，给2到3个值得验证的方向，每个分清已有证据、可迁移的贡献、门槛、未知与反证。也请用已有经历检验‘运营支持没优势、快27岁转行太晚’这个担心，给一周8小时内可做的小验证；我现在26岁。不必替我选主方向，未验证的能力不要当成事实，仍只在本对话使用。";
    const resolution = await resolveIntentEnvelope({ content, activeGuidedSession: activePositioning });
    expect(resolution).toMatchObject({ kind: "resolved", envelope: { primaryTask: "career_positioning_guidance" } });
  });

  it("asks before switching positioning to an explicitly requested interview and honors confirmation", async () => {
    completeMock.mockResolvedValue({ text: llmReply("interview_coaching", "high"), modelUsed: "test" });
    expect(await resolveIntentEnvelope({ content: "先帮我做一次模拟面试", activeGuidedSession: activePositioning }))
      .toMatchObject({ kind: "clarify", question: expect.stringContaining("模拟面试") });
    expect(await resolveIntentEnvelope({ content: "确认切换到模拟面试", activeGuidedSession: activePositioning }))
      .toMatchObject({ kind: "resolved", envelope: { primaryTask: "interview_coaching" } });
  });

  it("asks about an explicit task switch even when the classifier says general chat", async () => {
    completeMock.mockResolvedValue({ text: llmReply("general_chat", "high"), modelUsed: "test" });
    expect(await resolveIntentEnvelope({ content: "帮我修改简历", activeGuidedSession: activePositioning }))
      .toMatchObject({ kind: "clarify", question: expect.stringContaining("简历修改") });
  });

  it.each(["我不知道", "下一题", "2"])("keeps the persisted interview for %s even if the model misroutes it", async (content) => {
    completeMock.mockResolvedValue({ text: llmReply("jd_evaluation", "low"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content, activeGuidedSession: activeInterview });
    expect(resolution).toMatchObject({ kind: "resolved", envelope: { primaryTask: "interview_coaching" } });
  });

  it("retains a substantive interview answer classified as general chat", async () => {
    completeMock.mockResolvedValue({ text: llmReply("general_chat", "high"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content: "我做过客服流程改进，先访谈再验证指标。不要更新画像。", activeGuidedSession: activeInterview });
    expect(resolution).toMatchObject({ kind: "resolved", envelope: { primaryTask: "interview_coaching", constraints: { noProfileWrite: true } } });
  });

  it("does not create a continuation from an agent hint or a completed session", async () => {
    completeMock.mockResolvedValue({ text: llmReply("general_chat", "low"), modelUsed: "test" });
    expect(await resolveIntentEnvelope({ content: "我不知道", agentId: "interview" })).toMatchObject({ kind: "clarify" });
    expect(await resolveIntentEnvelope({ content: "我不知道", activeGuidedSession: { ...activeInterview, status: "completed" } })).toMatchObject({ kind: "clarify" });
  });

  it("asks a specific task-switch question and allows a confirmed switch", async () => {
    completeMock.mockResolvedValue({ text: llmReply("resume_edit", "high"), modelUsed: "test" });
    expect(await resolveIntentEnvelope({ content: "帮我修改简历", activeGuidedSession: activeInterview })).toMatchObject({ kind: "clarify", question: expect.stringContaining("简历修改") });
    expect(await resolveIntentEnvelope({ content: "确认切换到简历修改", activeGuidedSession: activeInterview })).toMatchObject({ kind: "resolved", envelope: { primaryTask: "resume_edit" } });
  });

  it("PE2E-ROUTE-001: '不要更新画像，帮我做职业定位' keeps career positioning as the primary task", async () => {
    completeMock.mockResolvedValue({ text: llmReply("career_positioning_guidance", "high"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content: "不要更新画像，帮我做职业定位" });

    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") return;
    expect(resolution.source).toBe("llm");
    expect(resolution.envelope.primaryTask).toBe("career_positioning_guidance");
    expect(resolution.envelope.constraints.noProfileWrite).toBe(true);
    expect(resolution.envelope.constraints.writePolicy).not.toBe("allowed");

    const decision = routeAgentTask({
      agentId: "profile",
      content: "不要更新画像，帮我做职业定位",
      envelopeTask: resolution.envelope.primaryTask,
      envelopeAudit: resolution.envelope.audit,
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.auditSummary).toContain("envelope:career_positioning_guidance");
  });

  it("PE2E-ROUTE-002: '不要直接写入，创建一个待审批的简历提案' resolves to resume_edit, not resume_query", async () => {
    completeMock.mockResolvedValue({ text: llmReply("resume_edit", "high"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content: "不要直接写入，帮我创建一个待审批的简历优化提案" });

    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") return;
    expect(resolution.envelope.primaryTask).toBe("resume_edit");
    expect(resolution.envelope.constraints.noResumeWrite).toBe(true);
  });

  it("PE2E-ROUTE-003: anaphoric 'JD要求' does not flip an interview turn into jd_evaluation", async () => {
    completeMock.mockResolvedValue({ text: llmReply("interview_coaching", "high"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content: "这个JD要求里说要有数据经验，第一题怎么回答更好？" });

    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") return;
    expect(resolution.envelope.primaryTask).toBe("interview_coaching");
    expect(resolution.envelope.referencedMaterials.some((m) => m.kind === "jd")).toBe(true);
  });

  it("PE2E-ROUTE-004: multi-turn career positioning answers record a concrete task, not general_chat", async () => {
    completeMock.mockResolvedValue({ text: llmReply("career_positioning_guidance", "high"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content: "我更倾向于稳定一点的平台" });

    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") return;
    expect(resolution.envelope.primaryTask).toBe("career_positioning_guidance");
  });

  it("keeps an explicit application reminder request out of LLM clarification", async () => {
    completeMock.mockResolvedValue({ text: llmReply("general_chat", "low"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({
      content: "只为申请13创建两个提醒：2026-12-02 14:00 UTC+8、2026-12-03 13:30 UTC+8",
    });
    expect(resolution).toMatchObject({ kind: "resolved", source: "fast_path", envelope: { primaryTask: "general_chat", confidence: "high" } });
    expect(completeMock).not.toHaveBeenCalled();
  });

  it("low model confidence asks one precise question instead of guessing", async () => {
    completeMock.mockResolvedValue({ text: llmReply("jd_evaluation", "low"), modelUsed: "test" });
    const resolution = await resolveIntentEnvelope({ content: "帮我看一下这个" });

    expect(resolution.kind).toBe("clarify");
    if (resolution.kind !== "clarify") return;
    expect(resolution.question.length).toBeGreaterThan(8);
  });

  it("LLM unavailable falls back to the audited regex chain, not clarification storms", async () => {
    completeMock.mockRejectedValue(new Error("no key"));
    const resolution = await resolveIntentEnvelope({ content: "帮我优化一下简历的个人概述" });

    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") return;
    expect(resolution.source).toBe("regex_fallback");
    expect(resolution.envelope.primaryTask).toBe("resume_edit");
    expect(resolution.envelope.audit.some((entry) => entry.startsWith("envelope.llm_unavailable"))).toBe(true);
  });

  it("'换一批' takes the zero-ambiguity fast path without any LLM call", async () => {
    const resolution = await resolveIntentEnvelope({ content: "换一批" });

    expect(completeMock).not.toHaveBeenCalled();
    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") return;
    expect(resolution.source).toBe("fast_path");
    expect(resolution.envelope.primaryTask).toBe("job_search");
  });
});
