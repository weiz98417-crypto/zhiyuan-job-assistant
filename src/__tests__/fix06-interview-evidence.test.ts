import { describe, expect, it, vi } from "vitest";
import { scoreAnswerWithRubric } from "@/lib/server/interview-rubric";

describe("FIX-06 answer evidence boundaries", () => {
  it.each(["给个示例", "你是根据哪份JD和简历出题的？", "结束面试"])("never scores a standalone control: %s", async (answer) => {
    const completion = vi.fn(async () => ({ text: JSON.stringify({ bands: { structure: 1, specificity: 1, highlight: 1, timing: 1 },
      evidence: { structure: answer, specificity: answer, highlight: answer, timing: answer } }) }));
    expect(await scoreAnswerWithRubric({ question: "项目经历", answer }, { completion })).toMatchObject({ unscored: true });
    expect(completion).not.toHaveBeenCalled();
  });
  it("does not treat a citation crossing separate answer turns as a continuous quote", async () => {
    const result = await scoreAnswerWithRubric({
      question: "介绍你的行动", answer: "我分析需求\n\n我实现SQL", answerSegments: ["我分析需求", "我实现SQL"],
    }, { completion: async () => ({ text: JSON.stringify({
      bands: { structure: 2, specificity: 2, highlight: 2, timing: 2 },
      evidence: { structure: "我分析需求\n\n我实现SQL", specificity: "我实现SQL", highlight: "我分析需求", timing: "我实现SQL" },
    }) }) });
    expect(result).toMatchObject({ unscored: true });
  });
});
