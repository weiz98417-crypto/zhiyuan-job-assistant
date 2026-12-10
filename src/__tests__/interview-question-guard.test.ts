import { describe, expect, it } from "vitest";
import { INTRO_QUESTION, isDuplicateQuestion, isFollowUpLikeQuestion } from "@/lib/agent/interview/question-guard";

describe("G-01 main-question / follow-up guard", () => {
  it("flags explicit follow-up phrasing", () => {
    expect(isFollowUpLikeQuestion("你刚才提到周报提效，具体做了哪些调整？", "你简历里写到要保证口径一致，举一个例子。")).toBe(true);
    expect(isFollowUpLikeQuestion("接着上一题，再展开说说你的动作。", "介绍一个你主导的项目。")).toBe(true);
    expect(isFollowUpLikeQuestion("补充一下刚才那个口径分歧的处理。", "介绍一次跨团队协作。")).toBe(true);
  });

  it("flags a question that embeds the previous question", () => {
    expect(isFollowUpLikeQuestion(
      "请介绍一个你主导的项目里的具体行动和结果。",
      "请介绍一个你主导的项目。",
    )).toBe(true);
  });

  it("keeps a new main question on a different capability", () => {
    expect(isFollowUpLikeQuestion(
      "JD 要求 Power BI，你会怎么设计一个经营分析看板？",
      "你简历里写到要保证同一指标在不同报表里口径一致，举一个具体例子。",
    )).toBe(false);
    expect(isFollowUpLikeQuestion(INTRO_QUESTION, "请介绍一个你主导的项目。")).toBe(false);
  });

  it("detects exact and near-duplicate questions", () => {
    expect(isDuplicateQuestion("介绍一个你主导的项目。", ["介绍一个你主导的项目。"])).toBe(true);
    expect(isDuplicateQuestion("介绍一个你主导的项目", ["介绍一个你主导的项目。"])).toBe(true);
    expect(isDuplicateQuestion("你如何做活动复盘？", ["你如何做口径对齐？"])).toBe(false);
  });
});
