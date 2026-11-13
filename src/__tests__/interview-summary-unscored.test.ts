import { describe, expect, it } from "vitest";
import { buildInterviewSummary } from "@/lib/server/interview-analysis-service";

type SessionArg = Parameters<typeof buildInterviewSummary>[0];
const rubric = { bands: {}, overallBand: 3, evidence: {}, states: {}, review: { effectiveEvidence: "", mainGaps: "", stateVerdict: "", betterStructure: "" } };
const answer = (extra: Record<string, unknown> = {}) => ({ questionId: "q", question: "", answer: "", followups: [], ...extra });

describe("票26 F19 复盘披露未评分题", () => {
  it("中途结束：未评分的题显式披露且不计入平均分", () => {
    const summary = buildInterviewSummary({ answers: [answer({ rubric }), answer()] } as unknown as SessionArg);
    expect(summary).toContain("共记录 2 道回答");
    expect(summary).toContain("3.0/4");
    expect(summary).toContain("其中 1 道未评分");
  });
  it("对照：全部已评分时不出现未评分提示", () => {
    const summary = buildInterviewSummary({ answers: [answer({ rubric }), answer({ rubric })] } as unknown as SessionArg);
    expect(summary).not.toContain("未评分");
    expect(summary).toContain("3.0/4");
  });
});
