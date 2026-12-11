import { describe, expect, it } from "vitest";
import { detectExplicitWriteCommand } from "@/lib/agent/write-command";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { TOOL_GOVERNANCE_REGISTRY, evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { createAgentTaskContract, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";

describe("F-group root cause regressions (LF-44 to LF-51)", () => {
  it("LF-48: pure read-only query mentioning '投递记录' is NOT hijacked into track_application", () => {
    const prompt = "帮我查一下我目前所有投递记录的真实进展、每条的 ID 和状态、下一步建议，以及有没有超过 7 天没动静的陈旧申请。";
    expect(detectExplicitWriteCommand(prompt)).toBeNull();
    const admission = admitAgentRun({ conversationId: 292, input: { content: prompt } });
    expect(admission.contract?.routing?.commandTool).toBeUndefined();
    expect(admission.contract?.writeScope ?? []).not.toContain("application");
  });

  it("LF-44 & LF-45: complex external application registration grants application writeScope without brittle regex scraping", () => {
    const lf44 = "我已经自己在外部渠道（Boss 直聘）向机会 A（杭州星河消费品有限公司 - 电商业务分析师，JD #5 / 报告 #3）提交了简历 v2，投递日期 2026-12-08。请帮我把这条外部投递登记到投递追踪里。";
    const cmd44 = detectExplicitWriteCommand(lf44);
    expect(cmd44?.kind).toBe("track_application");
    expect(cmd44?.writeScope).toEqual(["application"]);
    expect(cmd44?.toolName).toBe("");

    const lf45 = "另外我也自己在拉勾上向杭州青禾品牌管理有限公司的商业数据分析师（JD #9 / 报告 #4）提交了机会 B 定向简历草稿版，日期 2026-12-08，状态已投递。请单独登记为一条独立投递记录，不要和星河消费品合并。";
    const cmd45 = detectExplicitWriteCommand(lf45);
    expect(cmd45?.kind).toBe("track_application");
    expect(cmd45?.writeScope).toEqual(["application"]);
    expect(cmd45?.toolName).toBe("");
  });

  it("LF-46, LF-47, LF-49, LF-50: HR responses, interview scheduling, and reminders grant application writeScope without hijacking to track_application", () => {
    const lf46 = "刚收到杭州星河消费品有限公司（投递 #6，电商业务分析师）HR 陈女士在 Boss 直聘的回复（2026-12-08 14:30）。请帮我更新这条投递的状态为已回复（responded）并记录 HR 原文和时间。";
    const cmd46 = detectExplicitWriteCommand(lf46);
    expect(cmd46?.kind).toBe("manage_application_lifecycle");
    expect(cmd46?.writeScope).toEqual(["application"]);
    expect(cmd46?.toolName).toBe("");

    const lf47 = "星河消费品（投递 #6，电商业务分析师）的业务一面时间定了：2026-12-10 15:00（Asia/Shanghai），第一轮业务一面，腾讯会议线上，联系人 HR 陈女士。请帮我真实登记这场面试安排并设置一个面试前 2 小时的提醒。";
    const cmd47 = detectExplicitWriteCommand(lf47);
    expect(cmd47?.kind).toBe("manage_application_lifecycle");
    expect(cmd47?.writeScope).toEqual(["application"]);
    expect(cmd47?.toolName).toBe("");
  });

  it("LF-47 context-relative reminder grants application writeScope", () => {
    for (const prompt of [
      "给这条面试加一个提前一天 18:00 的提醒",
      "帮我设个提醒，面试前一天晚上六点",
      "明天提醒我一下",
    ]) {
      const command = detectExplicitWriteCommand(prompt);
      expect(command?.kind, prompt).toBe("manage_application_lifecycle");
      expect(command?.writeScope, prompt).toEqual(["application"]);
    }
  });

  it("F2-07: adding or re-dating an interview round grants application writeScope", () => {
    for (const prompt of [
      "#18 再加一轮终面，第 3 轮，2026-12-13 上午 10 点，视频面试，联系人还是 HR 陈女士。",
      "把 #18 第 3 轮终面的时间改一下：我记错了，其实是 2026-12-11T10:00:00+08:00。",
    ]) {
      const command = detectExplicitWriteCommand(prompt);
      expect(command?.kind, prompt).toBe("manage_application_lifecycle");
      expect(command?.writeScope, prompt).toEqual(["application"]);
    }
  });

  it("LF-47 & LF-49: save_application_interview and manage_application_reminder are governed under application writeDomain", () => {
    expect(TOOL_GOVERNANCE_REGISTRY.save_application_interview).toBeDefined();
    expect(TOOL_GOVERNANCE_REGISTRY.manage_application_reminder).toBeDefined();

    const writeContract = createAgentTaskContract({
      taskType: "general_chat",
      target: "保存面试安排并设置提醒",
      operationPlan: { operation: "execute", phase: "execute", writeScope: ["application"] },
    });
    expect(evaluateToolGovernance({ toolName: "save_application_interview", taskContract: writeContract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "manage_application_reminder", taskContract: writeContract }).allowed).toBe(true);

    const readOnlyContract = createAgentTaskContract({
      taskType: "general_chat",
      target: "查一下投递进展",
      operationPlan: { operation: "query", phase: "respond", writeScope: [] },
    });
    expect(evaluateToolGovernance({ toolName: "save_application_interview", taskContract: readOnlyContract }).allowed).toBe(false);
    expect(evaluateToolGovernance({ toolName: "manage_application_reminder", taskContract: readOnlyContract }).allowed).toBe(false);
  });

  it("LF-45: surface projection preserves application company/role in application_tracked uiPayload", () => {
    const projected = projectToolResultForUser({
      toolName: "track_application",
      success: true,
      uiPayload: {
        type: "application_tracked",
        readBackVerified: true,
        application: { id: 6, company: "杭州星河消费品有限公司", role: "电商业务分析师", status: "applied" },
        event: { id: 12 },
      },
    });
    expect(projected.uiPayload?.application).toMatchObject({
      id: 6,
      company: "杭州星河消费品有限公司",
      role: "电商业务分析师",
      status: "applied",
    });
  });

  it("F2-05 merge command grants application writeScope with frozen source and target ids", () => {
    const command = detectExplicitWriteCommand("把 #22 合并到 #18，重复投递以 #18 为准");
    expect(command).toMatchObject({
      kind: "manage_application_lifecycle",
      toolName: "merge_applications",
      writeScope: ["application"],
      args: { id: 22, targetId: 18 },
    });
    expect(detectExplicitWriteCommand("不要合并 #22 到 #18，先保留")).toBeNull();
  });

  it("F2-05 merge receipt satisfies the application write contract", () => {
    const contract = createAgentTaskContract({
      taskType: "general_chat",
      target: "把 #28 合并到 #18",
      operationPlan: { operation: "execute", phase: "execute", writeScope: ["application"] },
    });
    const criteria = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "merge_applications",
      toolSuccess: true,
      data: { data: { id: 18 }, entity: { id: 18 }, readBackVerified: true },
      readBackVerified: true,
      uiPayload: { readBackVerified: true },
    });
    expect(criteria).toContain("application write read-back verification passes");
  });
});
