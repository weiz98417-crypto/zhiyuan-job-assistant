import { describe, expect, it } from "vitest";
import { classifyInterviewControl } from "@/lib/agent/interview/engine";
import { detectCommandPriority, shouldBypassInterviewShortcut, shouldPreemptInterviewTurn } from "@/lib/agent/command-priority";
import { detectExplicitWriteCommand, isSalaryNegotiationStatement } from "@/lib/agent/write-command";
import { admitAgentRun, constrainTaskContract } from "@/lib/agent/run-admission";
import { isPlausibleApplicationIdentity } from "@/lib/application-workflow";
import { deriveIntentConstraints } from "@/lib/agent/intent-constraints";
import { isCompletedRequiredWriteCommand } from "@/lib/agent/loop/server-runner";
import { createAgentTaskContract } from "@/lib/agent/task-contract";

describe("N-36 command priority over an active interview turn", () => {
  it("lets an explicit resume command pre-empt the interview shortcut", () => {
    const priority = shouldPreemptInterviewTurn("把 2022 会员复购移到橙海/提交简历");
    expect(priority).toMatchObject({ taskType: "resume_edit", explicit: true });
  });

  it("lets an explicit job discovery command pre-empt the interview shortcut", () => {
    expect(shouldPreemptInterviewTurn("帮我找杭州的数据运营岗位")).toMatchObject({ taskType: "job_search" });
  });

  it("keeps interview answers on the interview path", () => {
    expect(shouldPreemptInterviewTurn("我负责需求分析，上线后客服自动解决率提升了20%")).toBeNull();
    expect(shouldPreemptInterviewTurn("我会把简历改成更偏分析的样子，再讲结果")).toBeNull();
    expect(shouldPreemptInterviewTurn("谈薪时我会先确认底薪结构")).toBeNull();
    expect(shouldPreemptInterviewTurn("我会把反馈记录到投递 #18 的备注里")).toBeNull();
  });

  it("does not treat interview controls as cross-domain commands", () => {
    expect(shouldPreemptInterviewTurn("先结束这场面试，给我复盘和练习计划")).toBeNull();
    expect(detectCommandPriority("先结束这场面试，给我复盘和练习计划")).toBeNull();
  });

  it("bypasses the deterministic interview answer turn for a real interview record write (F2)", () => {
    const content = "把星澜二面的真实反馈记到投递 #18";
    expect(shouldBypassInterviewShortcut(content)).toMatchObject({ taskType: "interview_coaching", kind: "interview_record" });
    // 不切换契约：仍由面试任务自己的写工具处理。
    expect(shouldPreemptInterviewTurn(content)).toBeNull();
    // 回答句不跳过。
    expect(shouldBypassInterviewShortcut("我会把反馈记录到投递 #18 的备注里")).toBeNull();
  });
});

describe("N-37 finish/review controls with a trailing request", () => {
  it("recognizes finish + review/practice request", () => {
    expect(classifyInterviewControl("先结束这场面试，给我复盘和练习计划")).toBe("finish");
    expect(classifyInterviewControl("帮我结束本场模拟面试，然后做个总结")).toBe("finish");
    expect(classifyInterviewControl("这轮面试就到这吧，帮我总结一下")).toBe("finish");
    expect(classifyInterviewControl("面试结束了，帮我复盘")).toBe("finish");
    expect(classifyInterviewControl("给我复盘和练习计划")).toBe("finish");
    expect(classifyInterviewControl("复盘一下")).toBe("finish");
  });

  it("keeps ordinary answers as answers", () => {
    expect(classifyInterviewControl("上一场面试结束时 HR 说会再联系我，我当时的做法是……")).toBeUndefined();
    expect(classifyInterviewControl("我负责需求分析，上线后客服自动解决率提升了20%")).toBeUndefined();
  });
});

describe("N-38 track_application rejects instruction fragments", () => {
  it("rejects sentence fragments as company/role", () => {
    expect(isPlausibleApplicationIdentity("把刚才两轮面试的反馈写回投递", "company")).toBe(false);
    expect(isPlausibleApplicationIdentity("把决定记录到 #18 的备注里", "company")).toBe(false);
    expect(isPlausibleApplicationIdentity("请继续面试", "role")).toBe(false);
    expect(isPlausibleApplicationIdentity("", "role")).toBe(false);
  });

  it("accepts real company/role names", () => {
    expect(isPlausibleApplicationIdentity("星澜网络科技有限公司", "company")).toBe(true);
    expect(isPlausibleApplicationIdentity("电商数据分析师", "role")).toBe(true);
    expect(isPlausibleApplicationIdentity("Acme AI", "company")).toBe(true);
    expect(isPlausibleApplicationIdentity("AI Product Manager", "role")).toBe(true);
  });
});

describe("N-39 salary negotiation outranks profile capture", () => {
  const negotiation = "帮我准备和星澜谈薪：目标 20K×14，底线 19K×13。只用可证筹码，给我一段可直接发出的消息草稿（标注未发送）和 5 种回应预案。";

  it("does not turn a negotiation request into a profile command", () => {
    expect(isSalaryNegotiationStatement(negotiation)).toBe(true);
    expect(detectExplicitWriteCommand(negotiation)).toBeNull();
    expect(detectCommandPriority(negotiation)).toMatchObject({ taskType: "offer_evaluation", kind: "salary_negotiation" });
  });

  it("routes a new negotiation run to offer_evaluation", () => {
    const admission = admitAgentRun({ conversationId: 70, input: { content: negotiation } });
    expect(admission.taskType).toBe("offer_evaluation");
  });

  it("keeps salary parameters in an active offer run on offer_evaluation", () => {
    const admission = admitAgentRun({
      conversationId: 70,
      input: { content: "目标 20K×14，底线 19K×13" },
      activeRun: { id: "run-offer", taskType: "offer_evaluation", status: "waiting_user", contract: null },
    });
    expect(admission.kind).toBe("continue_current_run");
    expect(admission.taskType).toBe("offer_evaluation");
    expect(admission.contract?.taskType).toBe("offer_evaluation");
  });

  it("still saves an explicit profile baseline", () => {
    expect(detectExplicitWriteCommand("记住我的求职底线：只考虑杭州、底线14K、不接受996/大小周/外包，保存到画像"))
      .toMatchObject({ kind: "save_profile", taskType: "profile_update" });
  });
});

describe("N-40 final decision message is an application command, not a profile write", () => {
  const decision = "我决定接受星澜 #7（19K×13），放弃麦禾 #8；把这个决定记到投递 #18 的备注里，不要新建投递记录。";

  it("detects the decision as an application lifecycle command", () => {
    // 句子里带“记到投递 #18 的备注”，按备注命令授权 application 写入；关键是
    // 不能被识别成 save_profile / profile_update。
    const command = detectExplicitWriteCommand(decision);
    expect(command).toMatchObject({
      kind: "application_note",
      taskType: "general_chat",
      writeScope: ["application"],
      // N-40：明确写目标是 #18，冻结“只追加备注”的写命令，不再让模型猜 #7/#8。
      toolName: "update_application_status",
      args: { id: 18 },
    });
    expect(String(command?.args.appendNote)).toContain("接受星澜");
    expect(detectExplicitWriteCommand("我决定接受星澜 #7，放弃麦禾 #8，请记录决定")).toMatchObject({
      kind: "manage_application_lifecycle",
      taskType: "general_chat",
      writeScope: ["application"],
    });
    expect(detectCommandPriority(decision)).toMatchObject({ taskType: "general_chat", explicit: true });
  });

  it("admits the decision as an application write instead of profile_update", () => {
    const admission = admitAgentRun({ conversationId: 71, input: { content: decision } });
    expect(admission.taskType).toBe("general_chat");
    expect(admission.contract?.writeScope).toEqual(["application"]);
    expect(admission.contract?.routing?.commandTool).toBe("update_application_status");
    expect(admission.contract?.routing?.commandArgs).toMatchObject({ id: 18 });
    expect(admission.contract?.successCriteria).toContain("application write read-back verification passes");
    // “不要新建投递记录”只禁止再建一条，不能把 application 写入范围整段封掉。
    expect(deriveIntentConstraints(decision).forbiddenWriteDomains ?? []).not.toContain("application");
    expect(admission.contract?.routing?.allowedTools).toContain("update_application_status");
    const rebuilt = constrainTaskContract(admission.contract!, deriveIntentConstraints(decision), decision);
    expect(rebuilt.routing?.allowedTools).toContain("update_application_status");
  });

  it("still reads a note that names the id before the verb", () => {
    expect(detectExplicitWriteCommand("给 #18 星澜加一条备注：2026-12-09 已接受 Offer"))
      .toMatchObject({ kind: "application_note", writeScope: ["application"] });
  });

  it("ends the tool loop after the deterministic write receipt (N-40 residual)", () => {
    const admission = admitAgentRun({ conversationId: 72, input: { content: decision } });
    const contract = admission.contract!;
    expect(isCompletedRequiredWriteCommand({ callId: "forced-write-command-1", contract, success: true })).toBe(true);
    // 普通模型调用、失败回执、没有确定性命令时都不提前结束。
    expect(isCompletedRequiredWriteCommand({ callId: "call-1", contract, success: true })).toBe(false);
    expect(isCompletedRequiredWriteCommand({ callId: "forced-write-command-1", contract, success: false })).toBe(false);
    expect(isCompletedRequiredWriteCommand({ callId: "forced-write-command-1", contract: createAgentTaskContract({ taskType: "general_chat", target: "聊聊" }), success: true })).toBe(false);
  });
});
