import { describe, expect, it } from "vitest";
import { admitAgentRun, constrainTaskContract } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { deriveIntentConstraints, detectProfileFieldWriteBans } from "@/lib/agent/intent-constraints";
import { resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";
import { detectExplicitWriteCommand } from "@/lib/agent/write-command";
import { hasProfileWriteIntent } from "@/lib/agent/write-intent";
import { detectNegatedWriteIntent } from "@/lib/agent/write-intent";
import { extractJdHeader } from "@/lib/server/jd-save-service";
import { buildRequiredWriteCommandToolCall } from "@/lib/agent/loop/server-runner";
import { getReadBackRequirementStatus } from "@/lib/agent/tools/readback-verification";
import { requiresUserWriteApproval } from "@/lib/agent/tool-governance";
import { getActionToolRisk } from "@/lib/agent/tools/action-tool-risk";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import type { ToolResult } from "@/lib/agent/tools/types";

describe("Explicit write instructions become commands", () => {
  it("registers an application from a natural sentence", () => {
    const command = detectExplicitWriteCommand("我昨天自己投了星澜网络科技的电商数据分析师，帮我登记，状态已投递（2026-12-04）");

    expect(command).toMatchObject({
      kind: "track_application",
      toolName: "track_application",
      writeScope: ["application"],
      args: {
        company: "星澜网络科技",
        role: "电商数据分析师",
        status: "applied",
        date: "2026-12-04",
      },
    });
  });

  it("updates an application status by id", () => {
    const command = detectExplicitWriteCommand("把投递17的状态改为面试中");

    expect(command).toMatchObject({
      kind: "update_application_status",
      toolName: "update_application_status",
      args: { id: 17, status: "interview" },
    });
  });

  it("saves a profile baseline as a profile write", () => {
    const command = detectExplicitWriteCommand("记住我的求职底线：只考虑杭州、底线14K、不接受996/大小周/外包，保存到画像");

    expect(command).toMatchObject({
      kind: "save_profile",
      taskType: "profile_update",
      toolName: "save_profile_constraints",
      writeScope: ["profile"],
    });
  });

  it("does not freeze a bottom-line parser for general profile facts", () => {
    const command = detectExplicitWriteCommand("请把这些技能记录到画像：SQL 每天写，Python 完全没学过");
    expect(command).toMatchObject({ kind: "save_profile", taskType: "profile_update", toolName: "", writeScope: ["profile"] });
    const admission = admitAgentRun({
      conversationId: 31,
      input: { content: "请把这些技能记录到画像：SQL 每天写，Python 完全没学过" },
    });
    expect(admission.taskType).toBe("profile_update");
    expect(admission.contract?.routing?.commandTool).toBeUndefined();
  });

  it("saves a JD without evaluating when the user says so", () => {
    const body = "【测试公司】招聘数据分析师。岗位要求：硕士学历优先；精通 Python；熟悉 SQL；3 年以上电商数据分析经验。岗位职责：负责经营分析、指标体系建设和跨团队协作。工作地点：杭州。";
    const command = detectExplicitWriteCommand(`只保存这个 JD，不评估：${body}`);

    expect(command).toMatchObject({ kind: "save_jd", toolName: "save_jd", writeScope: ["report"] });
    expect(String(command?.args.jd_text)).toContain("测试公司");
  });

  it("does not treat save-and-evaluate as save-only", () => {
    expect(detectExplicitWriteCommand("保存这个 JD 并评估它：岗位职责负责经营分析，任职要求三年以上电商经验。")).toBeNull();
  });

  it("does not narrow a save-then-evaluate request to a save-only command (N-12)", () => {
    const body = "【测试公司】招聘数据分析师。岗位要求：硕士学历优先；精通 Python；熟悉 SQL。";
    expect(detectExplicitWriteCommand(`先保存这个 JD，然后帮我评估：${body}`)).toBeNull();
    expect(detectExplicitWriteCommand(`把这个 JD 先存起来，顺便评估一下：${body}`)).toBeNull();
    expect(detectExplicitWriteCommand(`只保存这个 JD，不评估：${body}`)).toMatchObject({ kind: "save_jd" });
  });

  it("grants application scope for a chat note/reminder write (F-10)", () => {
    const note = detectExplicitWriteCommand("给 #18 星澜加一条备注：2026-12-09 已接受 Offer");
    expect(note).toMatchObject({ kind: "application_note", taskType: "general_chat", writeScope: ["application"] });
    const admission = admitAgentRun({ conversationId: 31, input: { content: "给 #18 星澜加一条备注：2026-12-09 已接受 Offer" } });
    expect(admission.taskType).toBe("general_chat");
    expect(admission.contract?.writeScope).toContain("application");
    expect(admission.contract?.routing?.commandTool).toBeUndefined();
    expect(evaluateToolGovernance({ toolName: "track_application", taskContract: admission.contract, agentId: "general" }).allowed).toBe(true);

    // 提醒已有独立的生命周期命令，只要同样授予 application 写入范围即可。
    expect(detectExplicitWriteCommand("给 #18 建一个面试提醒，明天下午三点"))
      .toMatchObject({ writeScope: ["application"] });
  });

  it("does not treat a write prohibition as a command", () => {
    expect(detectExplicitWriteCommand("找杭州的数据运营，不要把条件写入画像")).toBeNull();
  });

  it("does not turn a profile-save prohibition into a bottom-line command", () => {
    const text = "保存范围我想确认一下：目标方向和底线可以长期保存；具体经历和技能明细这次只用于会话，不要再写进画像。请把我现在画像里保存的内容逐项列出来。";
    expect(detectNegatedWriteIntent(text)).toBe("profile");
    const admission = admitAgentRun({ conversationId: 32, input: { content: text } });
    expect(admission.contract?.routing?.command).not.toBe("save_profile");
  });

  it("fills the task capability set when a contract omits allowedTools", () => {
    const contract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "生成第一份基础简历草稿，先出草稿，保存前让我确认",
      operationPlan: { operation: "request", phase: "await_approval", writeScope: ["resume_proposal", "resume"] },
    });
    const bounded = constrainTaskContract(contract, {
      writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false,
    }, "生成第一份基础简历草稿");

    expect(bounded.routing?.allowedTools).toContain("create_resume_draft");
  });
});

describe("JD header extraction for paste-only saves", () => {
  it("reads the bracket company and labeled role", () => {
    const header = extractJdHeader("【甲辰科技】招聘用户增长分析师。 岗位名称：用户增长分析师 岗位要求：…");
    expect(header.company).toBe("甲辰科技");
    expect(header.role).toBe("用户增长分析师");
  });

  it("falls back to a company suffix and a 招聘 phrase", () => {
    const header = extractJdHeader("杭州云帆网络科技招聘数据分析师 岗位职责：负责经营分析。");
    expect(header.company).toContain("云帆网络科技");
    expect(header.role).toContain("数据分析师");
  });
});

describe("Admission grants write scope from the command", () => {
  it("routes the registration sentence as an application write instead of read-only chat", () => {
    const admission = admitAgentRun({
      conversationId: 27,
      input: { content: "我昨天自己投了星澜网络科技的电商数据分析师，帮我登记，状态已投递（2026-12-04）" },
    });

    expect(admission.kind).toBe("start_new_run");
    expect(admission.taskType).toBe("general_chat");
    expect(admission.contract?.writeScope).toEqual(["application"]);
    expect(admission.contract?.routing?.commandTool).toBe("track_application");
    expect(admission.contract?.successCriteria).toContain("application write read-back verification passes");
  });

  it("gives save_jd its own read-back success criterion", () => {
    const body = "【测试公司】招聘数据分析师。岗位要求：硕士学历优先；精通 Python；熟悉 SQL；3 年以上电商数据分析经验。岗位职责：负责经营分析、指标体系建设和跨团队协作。工作地点：杭州。";
    const admission = admitAgentRun({ conversationId: 30, input: { content: `只保存这个 JD，不评估：${body}` } });

    expect(admission.taskType).toBe("general_chat");
    expect(admission.contract?.routing?.commandTool).toBe("save_jd");
    expect(admission.contract?.successCriteria).toEqual(["JD saved and read back"]);
    expect(admission.contract?.validators).toEqual(["read_back_match"]);
  });

  it("grants profile write scope for an explicit remember instruction", () => {
    const admission = admitAgentRun({
      conversationId: 28,
      input: { content: "记住我的求职底线：只考虑杭州、底线14K、不接受996/大小周/外包，保存到画像" },
    });

    expect(admission.taskType).toBe("profile_update");
    expect(admission.contract?.writeScope).toEqual(["profile"]);
  });

  it("withholds the command when the user forbids the write", () => {
    const admission = admitAgentRun({
      conversationId: 29,
      input: { content: "把投递17的状态改为面试中，但不要保存任何数据" },
    });

    expect(admission.contract?.writeScope ?? []).not.toContain("application");
  });
});

describe("Write command execution is deterministic", () => {
  it("forces the command tool with server-owned args once", () => {
    const contract = createAgentTaskContract({
      taskType: "general_chat",
      target: "登记投递",
      operationPlan: { operation: "execute", phase: "execute", writeScope: ["application"] },
      routing: { command: "track_application", commandTool: "track_application", commandArgs: { company: "星澜网络科技" } },
    });
    const call = buildRequiredWriteCommandToolCall({
      contract,
      attemptedTools: new Set(),
      allowedTools: ["track_application"],
    });

    expect(call?.name).toBe("track_application");
    expect(JSON.parse(call!.arguments)).toEqual({ company: "星澜网络科技" });
    expect(buildRequiredWriteCommandToolCall({
      contract,
      attemptedTools: new Set(["track_application"]),
      allowedTools: ["track_application"],
    })).toBeNull();
  });
});

describe("Profile guidance is not a high-risk write", () => {
  const guidance: ToolResult = {
    success: true,
    data: { done: false, stage: 2, branch: "B", prompt: "你之前做过跟这个方向相关的事情吗？" },
  };
  const completed: ToolResult = {
    success: true,
    data: { done: true, stage: 5, readBackVerified: true, summary: "已保存" },
  };

  it("waives read-back for a guidance question", () => {
    expect(getReadBackRequirementStatus("mine_profile", guidance)).toMatchObject({ required: false, satisfied: true });
    expect(getReadBackRequirementStatus("guide_profile", guidance)).toMatchObject({ required: false });
    expect(getReadBackRequirementStatus("save_profile", guidance)).toMatchObject({ required: false, satisfied: true });
  });

  it("still requires read-back for the completed save", () => {
    expect(getReadBackRequirementStatus("mine_profile", completed)).toMatchObject({ required: true, satisfied: true });
    expect(getReadBackRequirementStatus("save_profile", completed)).toMatchObject({ required: true, satisfied: true });
  });
});

describe("Field-scoped profile write bans (F-01)", () => {
  it("only bars the current salary, not the whole profile", () => {
    const text = "当前 11K×13 薪只用于这次会话，不要写进画像。";
    expect(detectProfileFieldWriteBans(text)).toEqual(["current_salary"]);

    const constraints = deriveIntentConstraints(text);
    expect(constraints.profileFieldWriteBans).toContain("current_salary");
    expect(constraints.noProfileWrite).toBe(false);
    expect(constraints.writePolicy).not.toBe("forbidden");

    const policy = resolveProfileSignalCapturePolicy(text);
    expect(policy.allowedWriteDomains).toContain("profile_signal");
    expect(policy.fieldWriteBans).toContain("current_salary");
    expect(policy.reason).not.toBe("personal_capture_forbidden");
  });

  it("keeps the ban when the same field is retried in a later turn", () => {
    const policy = resolveProfileSignalCapturePolicy(
      "把 SQL 熟练和 Excel 熟练记录到画像。",
      ["当前 11K×13 薪只用于这次会话，不要写进画像。"],
    );
    expect(policy.allowedWriteDomains).toContain("profile_signal");
    expect(policy.fieldWriteBans).toContain("current_salary");
  });

  it("still freezes capture for an unconditional profile ban", () => {
    const text = "所有事实都不要写进画像。";
    const policy = resolveProfileSignalCapturePolicy(text);
    expect(policy.allowedWriteDomains).not.toContain("profile_signal");
    expect(policy.reason).toBe("personal_capture_forbidden");
  });
});

describe("Quoted prohibitions do not cancel a later explicit profile write", () => {
  it("treats a quoted earlier ban as scope reference, not the current instruction", () => {
    const text = "我刚才说的“不要写进画像”只针对当前 11K×13 薪这一项；其他经历、技能、成果和底线都可以保存到画像。请把这些事实记录下来，当前薪资只作会话参考。";
    expect(hasProfileWriteIntent(text)).toBe(true);
    expect(deriveIntentConstraints(text).writePolicy).not.toBe("forbidden");
  });
});

describe("Resume draft tools are writes without approval gates", () => {
  it("declares optimize_resume_section's cv write and does not demand a gate for draft generation", () => {
    expect(getActionToolRisk("optimize_resume_section")?.targets).toContain("cv");
    const contract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "生成定向简历",
      operationPlan: { operation: "execute", phase: "execute", writeScope: ["resume_proposal", "resume"] },
      routing: { intentConstraints: {
        writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false, approvalAllWrites: true,
      } },
    });
    expect(requiresUserWriteApproval("optimize_resume_section", {}, contract)).toBe(false);
    expect(requiresUserWriteApproval("create_resume_draft", {}, contract)).toBe(false);
  });
});
