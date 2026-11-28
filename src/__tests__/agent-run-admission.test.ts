import { describe, expect, it } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { deriveIntentConstraints, mergeIntentConstraints } from "@/lib/agent/intent-constraints";
import { requestedReminderCount } from "@/lib/agent/task-operation";

describe("Agent Run Admission", () => {
  it("accepts a contextual follow-up in an existing conversation for worker-side routing", () => {
    const decision = admitAgentRun({ conversationId: 13, input: { content: "是我做的，第一版是否推翻我没有可靠记录。" } });
    expect(decision).toMatchObject({ kind: "start_new_run", taskType: "general_chat" });
    expect(decision.contract?.writeScope).toEqual([]);
  });
  it.each([
    "解释这份JD报告为什么要保存",
    "解释这份JD报告里的保存报告功能",
  ])("keeps a description of report persistence read-only: %s", (content) => {
    const decision = admitAgentRun({ conversationId: 616, input: { content } });
    expect(decision.contract).toMatchObject({ operation: "explain", writeScope: [] });
    expect(evaluateToolGovernance({ toolName: "evaluate_jd_full", taskContract: decision.contract }).allowed).toBe(false);
  });

  it("marks a missing discovery target as clarification without execution permission", () => {
    const decision = admitAgentRun({ conversationId: 616, input: { content: "找岗位" } });
    expect(decision.kind).toBe("clarify");
    expect(decision.contract).toMatchObject({ phase: "clarify", writeScope: [] });
  });

  it("treats preparation and drafts as response operations without requiring approval", () => {
    const preparation = admitAgentRun({ conversationId: 616, input: { content: "先准备一下面试要用的材料" } });
    expect(preparation.contract).toMatchObject({ operation: "prepare", phase: "respond", writeScope: [], requiresUserApproval: false });
    const draft = admitAgentRun({ conversationId: 616, input: { content: "起草一份求职自荐信草稿" } });
    expect(draft.contract).toMatchObject({ operation: "draft", phase: "draft", writeScope: [], requiresUserApproval: false });
  });

  it("records approval as a distinct operation while retaining the formal write checks", () => {
    const decision = admitAgentRun({ conversationId: 616, input: { content: "确认应用这个简历修改提案" } });
    expect(decision.contract).toMatchObject({ operation: "approve", phase: "execute", requiresUserApproval: true });
    expect(decision.contract?.successCriteria).toContain("target section read-back hash matches applied content");
  });

  it("authorizes an explicitly requested application update without granting unrelated report or profile writes", () => {
    const decision = admitAgentRun({ conversationId: 616, input: { content: "把投递记录17的状态更新为已拒绝" } });
    expect(decision.contract).toMatchObject({ operation: "execute", writeScope: ["application"] });
    expect(evaluateToolGovernance({ toolName: "update_application_status", taskContract: decision.contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "log_rejection_notice", taskContract: decision.contract }).allowed).toBe(false);
  });

  it("keeps explicit report persistence when the user also requests an explanation", () => {
    const decision = admitAgentRun({ conversationId: 616, input: { content: "解释这个JD的风险，并保存完整报告。JD：负责AI产品规划交付，要求三年经验。" } });
    expect(decision.contract).toMatchObject({ operation: "execute", phase: "execute", writeScope: ["report"] });
    expect(decision.contract?.successCriteria).toContain("saved report read-back verification passes");
  });

  it("permits legitimate file export with verification rather than mistaking it for a CV write", () => {
    const decision = admitAgentRun({ conversationId: 616, input: { content: "导出报告17的PDF" } });
    expect(decision.contract).toMatchObject({ operation: "execute", writeScope: ["file"] });
    expect(decision.contract?.routing?.allowedTools).toContain("export_file");
    expect(decision.contract?.successCriteria).toContain("file hash verified");
  });

  it("preserves a separately requested JD report when only CV writes are forbidden", () => {
    const decision = admitAgentRun({ conversationId: 616, input: { content: "不要修改简历，请完整评估这个JD并保存报告。JD：负责AI产品规划交付，要求三年产品经验。" } });
    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.contract).toMatchObject({ operation: "execute", phase: "execute", writeScope: ["report"] });
    expect(decision.contract?.successCriteria).toContain("saved report read-back verification passes");
    expect(evaluateToolGovernance({ toolName: "evaluate_jd_full", taskContract: decision.contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "save_resume_section", taskContract: decision.contract }).allowed).toBe(false);
  });

  it("grants application writes for an explicit tracking status and reminder request", () => {
    const decision = admitAgentRun({
      conversationId: 687,
      input: { content: "把云脉岗位标记为已投递，并加 2 天后跟进提醒" },
    });
    expect(decision.taskType).toBe("general_chat");
    expect(decision.contract?.writeScope).toContain("application");
    expect(decision.contract?.routing?.allowedTools).toContain("track_application");
    expect(decision.contract?.routing?.allowedTools).toContain("update_application_status");
  });

  it("authorizes an explicitly requested interview schedule and reminders without unrelated writes", () => {
    const decision = admitAgentRun({
      conversationId: 689,
      input: { content: "请把APP-A首轮面试登记为2026-12-03 14:00 UTC+8，并创建提前1天和30分钟提醒" },
    });
    expect(decision.contract).toMatchObject({ operation: "execute", writeScope: ["application"] });
    expect(decision.contract?.routing?.allowedTools).toEqual(expect.arrayContaining(["save_interview", "create_reminder", "get_application_context"]));
    expect(evaluateToolGovernance({ toolName: "save_interview", taskContract: decision.contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "create_reminder", taskContract: decision.contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "save_resume_section", taskContract: decision.contract }).allowed).toBe(false);
    expect(inferCompletedCriteriaFromToolResult(decision.contract!, {
      toolName: "save_interview", toolSuccess: true,
      data: { data: { id: 2, interviews: [{ id: 9, round: 1 }] }, entity: { id: 9 } },
      readBackVerified: true,
    })).toContain("application write read-back verification passes");
    expect(inferCompletedCriteriaFromToolResult(decision.contract!, {
      toolName: "create_reminder", toolSuccess: true,
      data: { data: { id: 2, reminders: [{ id: 10, status: "pending" }] }, entity: { id: 10 }, allRequestedRemindersPersisted: true },
      readBackVerified: true,
    })).toContain("application write read-back verification passes");
    expect(inferCompletedCriteriaFromToolResult(decision.contract!, {
      toolName: "create_reminder", toolSuccess: true,
      data: { data: { id: 2, reminders: [{ id: 10, status: "pending" }] }, entity: { id: 10 }, allRequestedRemindersPersisted: false },
      readBackVerified: true,
    })).toEqual([]);
    expect(inferCompletedCriteriaFromToolResult(decision.contract!, {
      toolName: "create_reminder", toolSuccess: true,
      data: { data: { id: 2, reminders: [] }, entity: { id: 10 } },
      readBackVerified: true,
    })).toEqual([]);
  });

  it("requires a persisted follow-up plan when the user asked for one", () => {
    const decision = admitAgentRun({ conversationId: 691, input: { content: "为申请13登记跟进计划并创建提醒：2026-12-04 10:00 UTC+8" } });
    const base = { toolName: "create_reminder", toolSuccess: true,
      data: { data: { id: 13, reminders: [{ id: 3 }] }, entity: { id: 3 }, allRequestedRemindersPersisted: true },
      readBackVerified: true };
    expect(inferCompletedCriteriaFromToolResult(decision.contract!, base)).toEqual([]);
    expect(inferCompletedCriteriaFromToolResult(decision.contract!, {
      ...base, data: { ...base.data, plan: "确认链接、结果和下一轮安排" },
    })).toContain("application write read-back verification passes");
  });

  it("releases an inherited global read-only stance for a direct application schedule write", () => {
    const text = "只写入申请13：登记首轮面试，时间2026-12-03 14:00 UTC+8，并创建提醒2026-12-02 14:00 UTC+8";
    const merged = mergeIntentConstraints({
      writePolicy: "forbidden", forbiddenAllWrites: true,
      noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false,
    }, deriveIntentConstraints(text), text);
    expect(merged.writePolicy).toBe("allowed");
    expect(merged.forbiddenAllWrites).toBeUndefined();
    expect(merged.forbiddenWriteDomains || []).not.toContain("application");
  });

  it("counts explicitly requested reminders without counting the interview time", () => {
    expect(requestedReminderCount("登记面试2026-12-03 14:00，并创建两个提醒：2026-12-02 14:00、2026-12-03 13:30")).toBe(2);
    expect(requestedReminderCount("创建提醒2026-12-02 14:00和2026-12-03 13:30")).toBe(2);
    expect(requestedReminderCount("创建提醒2026-12-02 14:00")).toBe(1);
    expect(requestedReminderCount("登记面试2026-12-03 14:00，提前1天和30分钟提醒")).toBe(2);
    expect(requestedReminderCount("登记面试2026-12-03 14:00")).toBe(0);
  });

  it("keeps a reminder write authorized when the same turn forbids sending the HR draft", () => {
    const decision = admitAgentRun({
      conversationId: 690,
      input: { content: "为申请13登记跟进计划并创建提醒：2026-12-04 10:00 UTC+8；再起草HR跟进消息，不要发送，也不要虚构对方承诺。" },
    });
    expect(decision.contract).toMatchObject({ operation: "execute", writeScope: ["application"] });
    expect(decision.contract?.routing?.allowedTools).toContain("create_reminder");
  });

  it("keeps application writes out of a read-only status question", () => {
    const decision = admitAgentRun({
      conversationId: 688,
      input: { content: "怎么更新投递状态？" },
    });
    expect(decision.contract?.writeScope || []).not.toContain("application");
  });

  it("allows an explicitly requested pending rejection candidate while keeping CV writes forbidden", () => {    const decision = admitAgentRun({
      conversationId: 589,
      input: { content: "不要修改我的简历。请把拒信记录为pending候选，等我确认后再生效。拒信原文：感谢申请，岗位经验不符。" },
    });
    expect(decision.taskType).toBe("general_chat");
    expect(decision.contract).toMatchObject({ operation: "request", phase: "await_approval", writeScope: ["memory_candidate"] });
    expect(decision.contract?.routing?.allowedTools).toContain("log_rejection_notice");
    expect(evaluateToolGovernance({ toolName: "log_rejection_notice", taskContract: decision.contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "save_resume_section", taskContract: decision.contract }).allowed).toBe(false);
    expect(evaluateToolGovernance({ toolName: "mine_profile", params: { action: "complete" }, taskContract: decision.contract }).allowed).toBe(false);
  });

  it("routes an explicit profile save to per-item memory confirmation instead of silently discarding it", () => {
    const decision = admitAgentRun({ conversationId: 590, input: { content: "请把刚才的求职偏好保存到画像，逐条确认后生效。" } });
    expect(decision.contract).toMatchObject({ operation: "request", phase: "await_approval", writeScope: ["memory_candidate"] });
    expect(decision.contract?.routing?.allowedTools).toContain("remember_fact");
    expect(evaluateToolGovernance({ toolName: "remember_fact", taskContract: decision.contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "mine_profile", params: { action: "complete" }, taskContract: decision.contract }).allowed).toBe(false);
  });

  it("does not authorize profile candidates when the user explicitly forbids saving", () => {
    const decision = admitAgentRun({ conversationId: 591, input: { content: "不要保存画像，这些求职偏好仅本会话讨论。" } });
    expect(decision.contract?.writeScope || []).not.toContain("memory_candidate");
  });

  it("answers a supplied JD risk question without requiring a saved evaluation report", () => {
    const decision = admitAgentRun({
      conversationId: 410,
      input: { content: "仅分析这个JD的风险，不要保存报告。JD：负责AI产品规划和交付，要求三年经验，需要随时响应客户，薪资面议。" },
      entryHints: { agentId: "evaluate" },
    });

    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.contract).toMatchObject({ operation: "query", phase: "respond", writeScope: [] });
    expect(decision.contract?.successCriteria).toEqual(["operation source bound", "operation response generated"]);
    expect(decision.contract?.routing?.allowedTools).toContain("analyze_jd_risks");
    expect(decision.contract?.routing?.allowedTools).not.toContain("evaluate_jd_full");
  });

  it("keeps career positioning as the primary goal when profile writes are forbidden", () => {
    const decision = admitAgentRun({
      conversationId: 12,
      input: { content: "帮我定位职业方向，但不要写入求职画像" },
      entryHints: { agentId: "profile", taskType: "profile_update", source: "agent_chat" },
    });

    expect(decision.kind).toBe("start_new_run");
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.agentId).toBe("profile");
    expect(decision.contract?.routing?.contractPolicy).toBe("guidance");
    expect(decision.evidence).toContain("client.taskType_ignored");
  });

  it("keeps a new turn in the persisted positioning session even when the client hint says interview (EXEC-002/003)", () => {
    const decision = admitAgentRun({
      conversationId: 694,
      input: {
        content: "严格说，过去半年没有特别典型的新项目，主要在处理离职和调整。要说投入，是 2024 年 3 到 6 月做商家服务周报流程改进那段时间：我访谈了 3 位使用者、参与梳理需求，自己用 Excel 和 SQL 核对口径，看到大家说的口径从对不上到能对上，很有成就感。不过正式系统是开发同事上线的，我不是独立主导研发。",
      },
      entryHints: { agentId: "interview", source: "agent_chat" },
      activeGuidedSession: {
        taskId: "positioning-694",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "waiting_user",
        phase: "career_direction_discovery",
        expectedInput: "回答当前自我定位问题",
        startedAt: "2026-11-16T09:48:52.005Z",
        lastUpdatedAt: "2026-11-16T09:48:52.006Z",
      },
    });

    expect(decision.kind).toBe("start_new_run");
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.agentId).toBe("profile");
    expect(decision.contract?.routing?.contractPolicy).toBe("guidance");
  });

  it("keeps an explicit cancel in the persisted positioning session instead of falling through to a client agent (EXEC-002/003)", () => {
    const decision = admitAgentRun({
      conversationId: 694,
      input: { content: "取消当前自我定位" },
      entryHints: { agentId: "interview", source: "agent_chat" },
      activeGuidedSession: {
        taskId: "positioning-694",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "waiting_user",
        phase: "career_direction_discovery",
        expectedInput: "回答当前自我定位问题",
        startedAt: "2026-11-16T09:48:52.005Z",
        lastUpdatedAt: "2026-11-16T09:48:52.006Z",
      },
    });

    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.agentId).toBe("profile");
  });

  it("routes a write-forbidden resume proposal to the gated resume-edit goal", () => {
    const decision = admitAgentRun({
      conversationId: 12,
      input: { content: "请生成简历修改提案，但不要直接写入我的简历" },
      entryHints: { agentId: "general", taskType: "general_chat" },
    });

    expect(decision.kind).toBe("start_new_run");
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.agentId).toBe("resume");
    expect(decision.contract?.requiresUserApproval).toBe(true);
    expect(decision.contract?.routing?.allowedTools).toContain("create_resume_edit_proposal");
  });

  it("admits screenshot diagnosis without requiring a JD or saved resume", () => {
    const decision = admitAgentRun({
      conversationId: 12,
      input: { content: "评估这份简历", images: ["data:image/png;base64,abc"] },
      entryHints: { agentId: "resume", source: "agent_chat" },
    });

    expect(decision.kind).toBe("start_new_run");
    expect(decision.taskType).toBe("resume_diagnosis");
    expect(decision.contract?.requiresUserApproval).toBe(false);
    expect(decision.contract?.routing?.allowedTools).not.toContain("read_file");
    expect(decision.contract?.routing?.allowedTools).not.toContain("apply_resume_edit_proposal");
  });

  it("continues the same diagnosis run when pasted resume text follows an unreadable screenshot", () => {
    const decision = admitAgentRun({
      conversationId: 12,
      input: { content: "工作经历：负责 AI 产品规划与上线；项目经历：搭建 RAG 知识库。" },
      entryHints: { agentId: "resume", source: "agent_chat" },
      activeRun: { id: "resume-diagnosis-run", taskType: "resume_diagnosis", status: "waiting_user", contract: null },
    });

    expect(decision.kind).toBe("continue_current_run");
    expect(decision.currentRunId).toBe("resume-diagnosis-run");
    expect(decision.route?.requiresClarification).toBe(false);
  });

  it("absorbs interview answers while waiting even when the text resembles another task", () => {
    const decision = admitAgentRun({
      conversationId: 12,
      input: { content: "扫描一批产品经理岗位" },
      entryHints: { agentId: "general", taskType: "job_discovery", source: "agent_chat" },
      activeRun: { id: "interview-run", taskType: "interview_coaching", status: "waiting_user", contract: null },
    });
    expect(decision.taskType).toBe("interview_coaching");
    expect(decision.kind).toBe("continue_current_run");
    expect(decision.currentRunId).toBe("interview-run");
  });

  it("keeps an explicit draft-only resume request read-only after the production wording", () => {
    const decision = admitAgentRun({
      conversationId: 151,
      input: {
        content: "请只读查看当前已保存的简历，分别概括工作经历和项目经历。然后基于已保存报告18的JD给我一个简历优化草稿，只生成建议，不应用、不覆盖、不新增简历版本，也不要把测试内容加入活跃记忆。",
      },
      entryHints: { agentId: "general", source: "agent_chat" },
    });

    expect(decision.kind).toBe("start_new_run");
    expect(decision.taskType).toBe("resume_edit");
    const routing = decision.contract?.routing as { resumeEditMode?: string; allowedTools?: string[] } | undefined;
    expect(routing?.resumeEditMode).toBe("draft_only");
    expect(routing?.allowedTools).toContain("read_file");
    expect(routing?.allowedTools).toContain("optimize_resume_section");
    expect(routing?.allowedTools).not.toContain("create_resume_edit_proposal");
    expect(routing?.allowedTools).not.toContain("apply_resume_edit_proposal");
    expect(routing?.allowedTools).not.toContain("save_resume_section");
    expect(decision.contract?.requiresUserApproval).toBe(false);
    expect(decision.contract?.successCriteria).toEqual(["draft generated", "draft read-back verification passes"]);
  });
});
