import { describe, expect, it } from "vitest";
import { formatToolLimitSummary } from "@/lib/agent/loop/tool-limit-summary";
import { validateDocumentFieldContent } from "@/lib/agent/verified-action";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";
import { latestApplicationEvents } from "@/lib/agent/tools/query/get-application-context";
import { bodiesLikelyEqual } from "@/lib/server/jd-evaluation-persistence";

describe("2026-12-09 rerun follow-ups", () => {
  it("N-22 summarizes the tool-call limit without leaking internal tags", () => {
    const summary = formatToolLimitSummary([
      { tool: "save_profile_facts", summary: "已从长期画像撤回 1 条事实", category: "ok" },
      { tool: "read_file", summary: "已读取简历", category: "ok" },
    ], 2);
    expect(summary).toContain("画像事实");
    expect(summary).not.toContain("[ok]");
    expect(summary).not.toContain("save_profile_facts");
    expect(summary).toContain("2 次成功");
  });

  it("N-24 explains a Markdown heading rejection in actionable Chinese", () => {
    const result = validateDocumentFieldContent("# 技能清单\nSQL 熟练", { minCompactLength: 1, targetLabel: "skills" });
    const messages = result.checks.filter((check) => !check.ok).map((check) => check.message).join("；");
    expect(messages).toContain("不能包含 Markdown 标题");
    expect(messages).toContain("普通文本");
  });

  it("N-25 keeps applied/rolled-back proposal content through projection", () => {
    const applied = projectToolResultForUser({
      toolName: "apply_resume_edit_proposal",
      success: true,
      uiPayload: { type: "resume_edit_proposal_applied", id: "rep_1", sectionId: "skills", previousContent: "旧内容", appliedContent: "新内容" },
    });
    expect(applied.uiPayload).toMatchObject({ previousContent: "旧内容", appliedContent: "新内容" });

    const rolledBack = projectToolResultForUser({
      toolName: "rollback_resume_edit_proposal",
      success: true,
      uiPayload: { type: "resume_edit_proposal_rolled_back", id: "rep_1", sectionId: "skills", restoredContent: "恢复内容" },
    });
    expect(rolledBack.uiPayload).toMatchObject({ restoredContent: "恢复内容" });
  });

  it("N-26 returns newest events plus the real total", () => {
    const events = Array.from({ length: 9 }, (_, index) => ({ id: 60 - index }));
    const latest = latestApplicationEvents(events);
    expect(latest.total).toBe(9);
    expect(latest.events).toHaveLength(8);
    expect(latest.events[0].id).toBe(60);
    expect(latest.note).toContain("共 9 条");
    expect(latestApplicationEvents(events.slice(0, 3)).note).toBeUndefined();
  });

  it("N-27 treats the same JD body with small header/space drift as one JD", () => {
    const saved = "公司：澄海数据科技\n岗位：商业分析师\n职责：负责经营分析、指标体系建设、跨部门协作。";
    const evaluated = "澄海数据科技\n商业分析师\n\n职责：负责经营分析、指标体系建设、跨部门协作。";
    expect(bodiesLikelyEqual(saved, evaluated)).toBe(true);
    expect(bodiesLikelyEqual("要求：3 年以上电商经验；熟练 SQL 和 Excel。", "要求：3 年以上电商经验；熟练使用 SQL 和 Excel。")).toBe(true);
    expect(bodiesLikelyEqual(saved, "完全不同的岗位描述，负责销售与渠道拓展，三年以上经验。")).toBe(false);
  });
});
