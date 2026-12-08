import { describe, expect, it } from "vitest";
import { extractDsmlToolCalls } from "@/lib/agent/loop/dsml-tool-calls";
import { projectAssistantText } from "@/lib/agent/assistant-text-projection";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { buildResumeEditProposalActionPlan } from "@/lib/agent/resume-save-guard";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { deriveToolCapability } from "@/lib/agent/tools/tool-capability";
import { TOOL_GOVERNANCE_REGISTRY } from "@/lib/agent/tool-governance";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { getRecentJDContext } from "@/lib/agent/tools/query/get-recent-jd-context";
import { exportFile } from "@/lib/agent/tools/action/export-file";

describe("E-group root cause regressions (LF-36 to LF-43)", () => {
  it("LF-40: parses DSML <｜｜DSML｜｜ calls> with spaces and strips raw protocol tags", () => {
    const raw = `好的，我先读取你的简历。
<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="read_file">
<｜｜DSML｜｜ parameter name="path">我的简历</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`;

    const dsml = extractDsmlToolCalls(raw);
    expect(dsml.detected).toBe(true);
    expect(dsml.invalid).toBe(false);
    expect(dsml.toolCalls).toHaveLength(1);
    expect(dsml.toolCalls[0].name).toBe("read_file");
    expect(JSON.parse(dsml.toolCalls[0].arguments)).toEqual({ path: "我的简历" });
    expect(dsml.text).not.toContain("DSML");
    expect(dsml.text).not.toContain("invoke");

    const projected = projectAssistantText(raw);
    expect(projected.internalProtocolDetected).toBe(true);
    expect(projected.text).not.toContain("DSML");
    expect(projected.text).not.toContain("read_file");
  });

  it("LF-39: routes explicit proposal approval rep_* to resume_edit apply mode with apply_resume_edit_proposal allowed", () => {
    const prompt = "我已审阅并批准提案 rep_f49894442f9e56fee57b919123721b93（只修改 summary 一栏，其余 4 个板块保持不动），请正式应用这条修改提案并独立读回校验更新后的版本与哈希。";
    const plan = buildResumeEditProposalActionPlan([{ role: "user", content: prompt }]);
    expect(plan).toEqual({
      action: "apply",
      proposalId: "rep_f49894442f9e56fee57b919123721b93",
    });

    const decision = admitAgentRun({
      conversationId: 292,
      input: { content: prompt },
    });
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.route?.resumeEditMode).toBe("apply");
    expect(decision.contract?.routing?.allowedTools).toContain("apply_resume_edit_proposal");
    expect(decision.contract?.writeScope).toContain("resume");
  });

  it("LF-37: referencing saved JD #5 for resume conservative-expression advice is not hijacked into jd_evaluation", () => {
    const prompt = "针对机会 A（JD #5，星河消费品·电商业务分析师）里要求但我在基础简历 v1 中证据不足的地方——比如 Power BI 只做过 demo、Python 完全没学过、双 11 复盘没有确切 GMV/ROI 增幅数字——请告诉我如果要把简历定向改给机会 A，哪些地方必须保守表达不能硬写、哪些地方我可以补一条具体材料？请只做说明与保守改写建议，不要虚构任何数字或技能，暂不直接改动正式简历 v1。";
    const decision = admitAgentRun({
      conversationId: 292,
      input: { content: prompt },
    });
    expect(decision.taskType).not.toBe("jd_evaluation");
    expect(["resume_diagnosis", "resume_query", "resume_edit"]).toContain(decision.taskType);
    expect(decision.contract?.routing?.allowedTools).toContain("get_recent_jd_context");
    expect(decision.contract?.routing?.allowedTools).toContain("read_file");
  });

  it("LF-42 & LF-40: resume_query allows read-only get_recent_jd_context, read_file, and check_ats_compatibility", () => {
    const contract = createAgentTaskContract({ taskType: "resume_query", target: "检查简历与 JD 匹配度" });
    for (const toolName of ["get_recent_jd_context", "read_file", "check_ats_compatibility"]) {
      const res = evaluateToolGovernance({ toolName, taskContract: contract });
      expect(res.allowed, `resume_query should allow ${toolName}`).toBe(true);
    }

    const lf42 = "接下来为机会 B（杭州青禾品牌管理有限公司 - 商业数据分析师，JD #9 / 报告 #4）准备一份独立的定向简历版本（只针对机会 B 的要求调整「个人概述 summary」草稿或提案，绝不能覆盖机会 A 的定向版本和基础简历 v1，确保 A 与 B 各自独立、与对应 JD 绑定且历史快照继续可读）。";
    const decision = admitAgentRun({
      conversationId: 292,
      input: { content: lf42 },
    });
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.route?.resumeEditMode).toBe("draft_only");
    expect(decision.contract?.routing?.allowedTools).toContain("get_recent_jd_context");
    expect(decision.contract?.routing?.allowedTools).toContain("optimize_resume_section");
  });

  it("LF-36: optimize_resume_section gets sufficient foreground deadline (>= 90s)", () => {
    const cap = deriveToolCapability("optimize_resume_section", TOOL_GOVERNANCE_REGISTRY.optimize_resume_section);
    expect(cap).toBeDefined();
    expect(cap!.deadlineMs).toBeGreaterThanOrEqual(90_000);
  });

  it("LF-41 & LF-43: export_file advertises pdf format and get_recent_jd_context advertises company/role hints", () => {
    expect(exportFile.description).toContain("pdf");
    expect(exportFile.parameters.format.description).toContain("pdf");
    expect(getRecentJDContext.parameters.company).toBeDefined();
    expect(getRecentJDContext.parameters.role).toBeDefined();
  });
});
