import { describe, expect, it } from "vitest";
import { buildAnswerFeedback } from "@/lib/agent/interview/feedback";

describe("G-04 deterministic per-question feedback", () => {
  it("uses review text when it is present and complete", () => {
    const feedback = buildAnswerFeedback({
      bands: { structure: 3, specificity: 3, highlight: 2, timing: 3 },
      evidence: { structure: "我先说背景" },
      review: { stateVerdict: "表达清楚", mainGaps: "亮点不足", betterStructure: "先结果后动作" },
    });
    expect(feedback).toContain("表达清楚");
    expect(feedback).toContain("亮点不足");
  });

  it("falls back to bands and evidence when review is empty", () => {
    const feedback = buildAnswerFeedback({
      bands: { structure: 3, specificity: 2, highlight: 1, timing: 3 },
      evidence: { specificity: "支付转化率提升了20%" },
      review: { stateVerdict: "", mainGaps: "", betterStructure: "" },
      suggestions: ["补充量化结果"],
    });
    expect(feedback).toContain("本题评分");
    expect(feedback).toContain("结构 3/4");
    expect(feedback).toContain("具体性 2/4");
    expect(feedback).toContain("支付转化率提升了20%");
    expect(feedback).toContain("补充量化结果");
  });

  it("drops a truncated trailing clause instead of ending mid-sentence", () => {
    const feedback = buildAnswerFeedback({
      bands: { structure: 3, specificity: 3, highlight: 3, timing: 3 },
      review: { stateVerdict: "结构完整", mainGaps: "缺少数字", betterStructure: "先结论，再给证据；最后点出“先发后补”的" },
    });
    expect(feedback).toContain("结构完整");
    expect(feedback).toContain("缺少数字");
    expect(feedback).not.toMatch(/先发后补”的$/);
    expect(feedback.endsWith("。")).toBe(true);
  });

  it("maps internal rubric enums to user-facing Chinese and drops bare none", () => {
    const feedback = buildAnswerFeedback({
      review: {
        stateVerdict: "none",
        mainGaps: "did_not_articulate：有素材但没讲透",
        betterStructure: "not_on_resume → 先补一条简历证据",
      },
    });
    expect(feedback).toContain("有内容但没讲透");
    expect(feedback).toContain("简历未体现");
    expect(feedback).not.toMatch(/\bnone\b|\bdid_not_articulate\b|\bnot_on_resume\b/);
  });
});
