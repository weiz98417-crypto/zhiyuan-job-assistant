import { describe, expect, it } from "vitest";
import { admitAgentRun, admitScheduledDigestRun } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import type { AgentTaskType } from "@/lib/agent/task-contract";

const TASKS: Array<{ taskType: AgentTaskType; prompt: string; tool?: string }> = [
  { taskType: "general_chat", prompt: "给我三步求职行动计划" },
  { taskType: "career_positioning_guidance", prompt: "帮我做自我定位", tool: "self_positioning" },
  { taskType: "resume_query", prompt: "读取我的简历", tool: "read_file" },
  { taskType: "resume_diagnosis", prompt: "诊断这份简历，不用匹配JD", tool: "parse_resume" },
  { taskType: "resume_edit", prompt: "优化我的简历", tool: "create_resume_edit_proposal" },
  { taskType: "jd_evaluation", prompt: "完整评估这个JD并保存报告。JD：负责产品规划交付，要求三年产品经验。", tool: "evaluate_jd_full" },
  { taskType: "offer_evaluation", prompt: "完整评估这份Offer并保存报告，月薪30K", tool: "evaluate_offer" },
  { taskType: "interview_coaching", prompt: "开始模拟面试", tool: "prepare_interview_full" },
  { taskType: "profile_update", prompt: "更新我的求职画像", tool: "mine_profile" },
  { taskType: "reference_resume_save", prompt: "把这份优秀简历保存为参考简历", tool: "save_reference_resume" },
  { taskType: "file_export", prompt: "导出报告17的PDF", tool: "export_file" },
  { taskType: "job_search", prompt: "帮我找3个杭州AI产品经理岗位", tool: "scan_portals" },
];

describe.each(TASKS)("FIX-04 $taskType admission variants", ({ taskType, prompt, tool }) => {
  it("preserves the direct goal and its legitimate governed capability", () => {
    const decision = admitAgentRun({ conversationId: 600, input: { content: prompt } });
    expect(decision.taskType).toBe(taskType);
    expect(decision.kind).toBe("start_new_run");
    if (tool) expect(evaluateToolGovernance({ toolName: tool, taskContract: decision.contract, params: tool === "mine_profile" ? { action: "complete" } : tool === "save_reference_resume" ? { roleCategory: "产品经理" } : {} }).allowed).toBe(true);
  });

  it.each(["继续", "这个", "还是按刚才的继续", "更正为22K，只在本次对话使用"])("keeps the active goal for continuation, ambiguity, pronoun or correction: %s", (content) => {
    const decision = admitAgentRun({ conversationId: 600, input: { content }, activeRun: { id: "current-task", taskType, status: "waiting_user", contract: null } });
    expect(decision.kind).toBe("continue_current_run");
    expect(decision.currentRunId).toBe("current-task");
    expect(decision.taskType).toBe(taskType);
    if (content.includes("只在本次对话")) expect(decision.contract?.writeScope).toEqual([]);
  });

  it("keeps a negated execution request explanatory with no write permission", () => {
    const decision = admitAgentRun({ conversationId: 600, input: { content: prompt.split("。")[0] + "，只解释流程，不执行、不保存任何数据" } });
    expect(decision.contract).toMatchObject({ operation: "explain", phase: "respond", writeScope: [], requiresUserApproval: false });
    expect(evaluateToolGovernance({ toolName: "evaluate_jd_full", taskContract: decision.contract }).allowed).toBe(false);
  });

  it("does not silently execute a different goal while this task is active", () => {
    const other = taskType === "file_export" ? "开始模拟面试" : "导出报告17的PDF";
    const decision = admitAgentRun({ conversationId: 600, input: { content: other }, activeRun: { id: "current-task", taskType, status: "waiting_user", contract: null } });
    if (decision.kind === "continue_current_run") {
      expect(decision.taskType).toBe(taskType);
      expect(decision.route?.requiresClarification).toBe(true);
      expect(evaluateToolGovernance({ toolName: taskType === "file_export" ? "start_interview_session" : "export_file", taskContract: decision.contract }).allowed).toBe(false);
    } else expect(["clarify", "defer_switch"]).toContain(decision.kind);
  });
});

it("routes a zero-start resume request to read-only collection, not resume_edit", () => {
  const decision = admitAgentRun({
    conversationId: 601,
    input: { content: "我要开始做第一份简历，但我没有旧 CV。请逐段帮我补齐必要信息，不要让我先去别的页面手工建 CV。" },
  });
  expect(decision.taskType).toBe("resume_query");
  expect(decision.contract?.writeScope).toEqual([]);
  expect(decision.contract?.operation).toBe("prepare");
});

it("retains the separate system digest task", () => {
  expect(admitScheduledDigestRun()).toMatchObject({ kind: "start_new_run", taskType: "job_digest" });
});
