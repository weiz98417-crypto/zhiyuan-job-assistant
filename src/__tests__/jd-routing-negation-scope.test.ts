import { describe, expect, it } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";

// 回归：inferRequestedTaskFromText 用“否定词 + 8 个字以内出现 JD”识别“我不提供 JD”。
// 该规则曾跨过句号命中“不要保存报告。JD：…”，把带着 JD 正文的评估请求降级成普通对话。
const WITH_INLINE_JD = "JD：负责AI产品规划和交付，要求三年经验，需要随时响应客户。";

describe("JD routing negation scope", () => {
  it.each([
    "仅分析这个JD的风险，不要保存报告。",
    "不要保存报告。帮我完整评估这个JD。",
    "先不保存，看看这个JD怎么样。",
  ])("keeps a JD evaluation request on the evaluate path when the negation is about saving: %s", (lead) => {
    const decision = admitAgentRun({ conversationId: 640, input: { content: lead + WITH_INLINE_JD } });

    expect(decision.taskType).toBe("jd_evaluation");
  });

  it("keeps the explicit no-save instruction in force once the request is on the evaluate path", () => {
    const decision = admitAgentRun({ conversationId: 643, input: { content: "仅分析这个JD的风险，不要保存报告。" + WITH_INLINE_JD } });

    expect(decision.contract?.routing?.intentConstraints?.forbiddenWriteDomains).toContain("report");
    expect(evaluateToolGovernance({ toolName: "evaluate_jd_full", taskContract: decision.contract }).allowed).toBe(false);
  });

  it.each([
    ["诊断这份简历，不用匹配JD", "resume_diagnosis"],
    ["评估这份简历，不用匹配 JD", "resume_diagnosis"],
    ["我没有JD，帮我看看简历写得怎么样", "resume_query"],
  ] as const)("still honours a genuine refusal to use a JD: %s", (content, taskType) => {
    const decision = admitAgentRun({ conversationId: 641, input: { content } });

    expect(decision.taskType).not.toBe("jd_evaluation");
    expect(decision.taskType).toBe(taskType);
  });

  it("still honours a refused fictional JD when asking for a first resume draft", () => {
    const decision = admitAgentRun({
      conversationId: 642,
      input: { content: "不提供虚构 JD，请帮我生成第一份通用基础简历草稿（先只出草稿，暂不写入正式简历）" },
    });

    expect(decision.taskType).toBe("resume_edit");
    expect(decision.contract?.routing?.allowedTools).toContain("create_resume_draft");
  });
});
