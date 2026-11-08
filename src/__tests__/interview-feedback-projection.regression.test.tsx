// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InterviewScoreCard } from "@/components/agent/assistant-ui/InterviewTrustCards";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";
import { projectDurableInterviewEngineState } from "@/lib/agent/interview-session-state";

vi.mock("@/lib/server/perception-client", () => ({ recordPerceptionEvent: vi.fn().mockResolvedValue(undefined) }));

afterEach(() => cleanup());

const rubric = {
  bands: { structure: 3, specificity: 2, highlight: 3, timing: 3 }, overallBand: 3,
  evidence: { structure: "我访谈3位使用者", specificity: "我访谈3位使用者", highlight: "本人周报从5小时到2小时", timing: "我访谈3位使用者" },
  states: { structure: "none", specificity: "did_not_articulate", highlight: "not_on_resume", timing: "none" },
  review: {
    effectiveEvidence: "访谈人数和本人环节耗时有回答原文依据。",
    mainGaps: `${"具体访谈过程尚未说清，不能因此推断不会。".repeat(30)}缺口末尾。`,
    stateVerdict: "整体 did_not_articulate 而非 does_not_know；亮点为 not_on_resume，其余 none。",
    betterStructure: "保持个人贡献边界，再补充实际核对口径的方法。结构建议末尾。",
  },
};

describe("interview feedback user projection", () => {
  it("projects typed rubric states into natural Chinese without changing the persisted source", () => {
    const original = JSON.stringify(rubric);
    const view = projectToolResultForUser({ toolName: "score_interview_answer", success: true, uiPayload: { type: "interview_score", ...rubric } });
    const review = view.uiPayload?.review as typeof rubric.review;
    expect(review.stateVerdict).toContain("具体程度：没说清");
    expect(review.stateVerdict).toContain("亮点突出：简历未呈现");
    expect(review.stateVerdict).toContain("不能据此判断不会");
    expect(review.stateVerdict).not.toContain("知识或经验尚需补足");
    expect(review.stateVerdict).not.toMatch(/did_not_articulate|does_not_know|not_on_resume|\bnone\b/);
    expect(review.mainGaps).toBe(rubric.review.mainGaps);
    expect(review.betterStructure).toBe(rubric.review.betterStructure);
    expect(view.uiPayload?.states).toEqual(rubric.states);
    expect(JSON.stringify(rubric)).toBe(original);
  });

  it("shows the full review tail after expanding a historical score card", () => {
    const { container } = render(<InterviewScoreCard payload={rubric} />);
    fireEvent.click(screen.getByRole("button", { name: "查看评分依据" }));
    expect(container.textContent).toContain("缺口末尾。");
    expect(container.textContent).toContain("结构建议末尾。");
    expect(container.textContent).toContain("具体程度：没说清");
    expect(container.textContent).not.toMatch(/did_not_articulate|does_not_know|not_on_resume|\bnone\b/);
  });

  it("rebuilds a historical durable feedback view from its full rubric without rewriting evidence", () => {
    const stored = {
      id: "iv_feedback", company: "合成公司", role: "业务流程产品助理", phase: "behavioral", questionIndex: 1, status: "active",
      questions: [{ id: "question-1", text: "讲一次流程改进经历。", phase: "behavioral", type: "behavioral" }],
      answers: [{ questionId: "question-1", question: "讲一次流程改进经历。", answer: "我访谈3位使用者，本人周报从5小时到2小时。", score: 8, feedback: "反馈 did_not_articulate", followups: [], rubric }],
    };
    const original = JSON.stringify(stored);
    const projected = projectDurableInterviewEngineState(original);
    const score = projected?.scoreArtifacts?.[0]?.score;
    expect(score?.feedback).toContain("缺口末尾。");
    expect(score?.feedback).toContain("结构建议末尾。");
    expect(score?.feedback).not.toContain("did_not_articulate");
    expect(score?.states).toEqual(rubric.states);
    expect(score?.evidence).toEqual(rubric.evidence);
    expect(JSON.stringify(stored)).toBe(original);
  });

  it("uses structured states rather than interpreting negated enum names inside model prose", () => {
    const view = projectToolResultForUser({ toolName: "score_interview_answer", success: true, uiPayload: {
      type: "interview_score", ...rubric,
      states: { structure: "does_not_know", specificity: "none", highlight: "none", timing: "none" },
    } });
    const review = view.uiPayload?.review as typeof rubric.review;
    expect(review.stateVerdict).toContain("结构完整度：回答显示此项知识或经验尚需补足");
    expect(review.stateVerdict).not.toContain("具体程度：没说清");
    expect(review.stateVerdict).not.toContain("简历未呈现");
  });

  it("preserves natural review explanations and avoids inventing a state for incomplete historical data", () => {
    const natural = projectToolResultForUser({ toolName: "score_interview_answer", success: true, uiPayload: {
      type: "interview_score", ...rubric, review: { ...rubric.review, stateVerdict: "个人贡献已说清，仍需说明实际核对方法。" },
    } });
    expect((natural.uiPayload?.review as typeof rubric.review).stateVerdict).toBe("个人贡献已说清，仍需说明实际核对方法。");
    const missing = projectToolResultForUser({ toolName: "score_interview_answer", success: true, uiPayload: {
      type: "interview_score", ...rubric, states: undefined,
    } });
    expect((missing.uiPayload?.review as typeof rubric.review).stateVerdict).toContain("未记录可核验的分项判定");
  });
});
