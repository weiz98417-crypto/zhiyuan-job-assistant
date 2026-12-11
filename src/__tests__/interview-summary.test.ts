import { describe, expect, it } from "vitest";
import { buildInterviewSummary } from "@/lib/server/interview-analysis-service";

type SummarySession = Parameters<typeof buildInterviewSummary>[0];

function answer(question: string, overallBand: number, states: Record<string, string>, mainGaps = "", betterStructure = "") {
  return {
    question,
    answer: "回答",
    followups: [],
    rubric: {
      bands: { structure: overallBand, specificity: overallBand, highlight: overallBand, timing: overallBand },
      overallBand,
      evidence: {},
      states,
      review: { effectiveEvidence: "", mainGaps, stateVerdict: "", betterStructure },
    },
  };
}

describe("G-05 structured interview summary", () => {
  it("projects all answers into four quadrants, dimension averages, gaps and practice", () => {
    const session = {
      id: "iv_test", company: "星澜", role: "数据分析师", phase: "done", questionIndex: 0,
      questions: [], currentFollowups: [], status: "completed",
      answers: [
        answer("自我介绍", 4, { structure: "none", specificity: "none", highlight: "none", timing: "none" }, "无", "保持"),
        answer("口径对齐例子", 2, { structure: "none", specificity: "did_not_articulate", highlight: "none", timing: "none" }, "缺少量化差异", "先给差异量级再讲动作"),
        answer("Power BI 看板", 3, { structure: "none", specificity: "none", highlight: "not_on_resume", timing: "none" }, "没有实战经验", "先做端到端 demo"),
        answer("催数怎么办", 1, { structure: "none", specificity: "none", highlight: "none", timing: "does_not_know" }, "没有风险提示流程", "先发带风险提示的快报"),
      ],
    } as unknown as SummarySession;

    const summary = buildInterviewSummary(session);
    expect(summary).toContain("共记录 4 道回答");
    expect(summary).toContain("平均 2.5/4");
    expect(summary).toContain("四象限");
    expect(summary).toContain("准备充分且答得好 1");
    expect(summary).toContain("准备充分但答得弱 1");
    expect(summary).toContain("没准备但答得好 1");
    expect(summary).toContain("没准备且答得弱 1");
    expect(summary).toContain("维度均分");
    expect(summary).toContain("主要缺口：");
    expect(summary).toContain("练习计划：");
    // 不再把整条单题反馈原样拼进来。
    expect(summary.length).toBeLessThan(1600);
  });

  it("keeps an honest fallback when nothing was scored", () => {
    const session = {
      id: "iv_test", company: "星澜", role: "数据分析师", phase: "done", questionIndex: 0,
      questions: [], currentFollowups: [], status: "completed",
      answers: [{ question: "自我介绍", answer: "回答", followups: [] }],
    } as unknown as SummarySession;
    const summary = buildInterviewSummary(session);
    expect(summary).toContain("评分服务暂不可用");
    expect(summary).not.toContain("四象限");
  });
});
