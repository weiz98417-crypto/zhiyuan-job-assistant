import { describe, expect, it } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";

// 回归：20e55bd 把 optimize_resume_section 如实声明为写操作（它会写一份简历提案）。此后，带着
// “绝不能覆盖基础简历”的“只出草稿/提案”请求被推导成 writePolicy=forbidden，且 draft_only 的写入范围为空，
// 于是唯一能按 JD 逐节优化草稿的工具被治理拦下。正确语义是“只允许出提案，不允许动正式简历”。
const DRAFT_ONLY_REQUEST = "接下来为机会 B（杭州青禾品牌管理有限公司 - 商业数据分析师，JD #9 / 报告 #4）准备一份独立的定向简历版本（只针对机会 B 的要求调整「个人概述 summary」草稿或提案，绝不能覆盖机会 A 的定向版本和基础简历 v1，确保 A 与 B 各自独立、与对应 JD 绑定且历史快照继续可读）。";

const allowed = (taskContract: Parameters<typeof evaluateToolGovernance>[0]["taskContract"], toolName: string) =>
  evaluateToolGovernance({ toolName, taskContract }).allowed;

describe("draft-only resume request under a no-overwrite instruction", () => {
  it("is proposal-only: the section optimizer stays available and formal resume writes stay blocked", () => {
    const decision = admitAgentRun({ conversationId: 292, input: { content: DRAFT_ONLY_REQUEST } });
    const contract = decision.contract!;

    expect(decision.taskType).toBe("resume_edit");
    expect(decision.route?.resumeEditMode).toBe("draft_only");
    expect(contract.operation).toBe("draft");
    expect(contract.routing?.intentConstraints?.writePolicy).toBe("proposal_only");
    expect(contract.routing?.intentConstraints?.noResumeWrite).toBe(true);
    // 提案域是草稿模式唯一被授权的写入范围。
    expect(contract.writeScope).toEqual(["resume_proposal"]);

    expect(allowed(contract, "create_resume_draft")).toBe(true);
    expect(allowed(contract, "optimize_resume_section")).toBe(true);
    expect(allowed(contract, "get_recent_jd_context")).toBe(true);
    // 正式简历仍受“绝不能覆盖”保护。
    expect(allowed(contract, "commit_resume_draft")).toBe(false);
    expect(allowed(contract, "save_resume_section")).toBe(false);
    expect(allowed(contract, "save_profile")).toBe(false);
  });

  it.each([
    "分析我简历的问题，绝不能修改我的简历。",
    "看看这份简历还差什么，不要生成草稿，也不要提案，直接说结论。",
  ])("keeps a plain no-write instruction fully forbidden when no draft or proposal is requested: %s", (content) => {
    const decision = admitAgentRun({ conversationId: 293, input: { content } });
    const contract = decision.contract!;

    expect(decision.route?.resumeEditMode).not.toBe("draft_only");
    expect(contract.routing?.intentConstraints?.writePolicy).toBe("forbidden");
    expect(contract.writeScope).toEqual([]);
    expect(allowed(contract, "optimize_resume_section")).toBe(false);
    expect(allowed(contract, "create_resume_edit_proposal")).toBe(false);
  });
});
