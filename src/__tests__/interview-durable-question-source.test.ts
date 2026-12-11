import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateInterviewQuestionsForAgent, readDurableInterviewQuestionForAgent, scoreInterviewAnswerForAgent } = vi.hoisted(() => ({
  generateInterviewQuestionsForAgent: vi.fn(),
  readDurableInterviewQuestionForAgent: vi.fn(),
  scoreInterviewAnswerForAgent: vi.fn(),
}));

vi.mock("@/lib/server/interview-analysis-service", () => ({
  generateInterviewQuestionsForAgent,
  readDurableInterviewQuestionForAgent,
  scoreInterviewAnswerForAgent,
}));

import { generateInterviewQuestions } from "@/lib/agent/tools/interview-tools";
const actualService = await vi.importActual<typeof import("@/lib/server/interview-analysis-service")>(
  "@/lib/server/interview-analysis-service",
);

const baseSession = {
  id: "iv_test",
  company: "星澜网络科技",
  role: "电商数据分析师",
  phase: "intro",
  questionIndex: 0,
  questions: [],
  answers: [],
  currentQuestion: { id: "q_intro_0_1", text: "请用 1-2 分钟做一个自我介绍。" },
  currentFollowups: [],
  status: "active",
  checkpointVersion: 1,
};

describe("G-07 projectDurableInterviewQuestion gating", () => {
  it("projects the pending main question while the interview is active", () => {
    expect(actualService.projectDurableInterviewQuestion(360, baseSession)).toMatchObject({
      sessionId: "360",
      phase: "intro",
      question: "请用 1-2 分钟做一个自我介绍。",
      questionIndex: 0,
      company: "星澜网络科技",
      role: "电商数据分析师",
    });
  });

  it("prefers a pending follow-up over the main question", () => {
    const snapshot = actualService.projectDurableInterviewQuestion(360, {
      ...baseSession,
      currentFollowups: ["能具体说数据规模吗？"],
    });
    expect(snapshot?.question).toBe("能具体说数据规模吗？");
  });

  it("returns nothing once the interview is finished or awaiting review", () => {
    expect(actualService.projectDurableInterviewQuestion(360, { ...baseSession, phase: "done", status: "completed" })).toBeUndefined();
    expect(actualService.projectDurableInterviewQuestion(360, { ...baseSession, status: "abandoned" })).toBeUndefined();
    expect(actualService.projectDurableInterviewQuestion(360, {
      ...baseSession,
      legacyRecovery: { requiresReview: true, originalState: {}, reason: "legacy" },
    })).toBeUndefined();
  });
});

const context = {
  principal: { userId: "user-1" },
  runId: "run-1",
  conversationId: 360,
  allowlist: ["generate_interview_questions"],
};

describe("G-07 durable interview question is the only question source", () => {
  beforeEach(() => {
    generateInterviewQuestionsForAgent.mockReset();
    readDurableInterviewQuestionForAgent.mockReset();
  });

  it("returns the durable current question instead of generating a parallel one", async () => {
    readDurableInterviewQuestionForAgent.mockResolvedValue({
      sessionId: "360",
      phase: "intro",
      question: "请用 1-2 分钟做一个自我介绍，重点说明你与这个岗位最相关的一段经历。",
      questionIndex: 0,
      company: "星澜网络科技",
      role: "电商数据分析师",
    });

    const result = await generateInterviewQuestions.handler(
      { company: "星澜网络科技", role: "电商数据分析师", mode: "behavioral", count: 1 },
      context,
    );

    expect(generateInterviewQuestionsForAgent).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    const data = result.data as { questions: Array<{ question: string; category: string }>; durable: boolean; sessionId: string };
    expect(data.durable).toBe(true);
    expect(data.sessionId).toBe("360");
    expect(data.questions).toHaveLength(1);
    expect(data.questions[0].question).toContain("自我介绍");
    expect(data.questions[0].category).toBe("behavioral");
    expect(result.uiPayload).toMatchObject({ type: "interview_questions" });
    expect(result.llmSummary).toContain("不要重新出题");
  });

  it("falls back to generation when no durable interview is running", async () => {
    readDurableInterviewQuestionForAgent.mockResolvedValue(undefined);
    generateInterviewQuestionsForAgent.mockResolvedValue({
      questions: [{ category: "technical", question: "请讲一次取数经历。", context: "", storyHint: "", source: "bank" }],
      company: "星澜网络科技",
      role: "电商数据分析师",
    });

    const result = await generateInterviewQuestions.handler(
      { company: "星澜网络科技", role: "电商数据分析师", mode: "behavioral", count: 1 },
      context,
    );

    expect(generateInterviewQuestionsForAgent).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect((result.data as { questions: unknown[] }).questions).toHaveLength(1);
  });
});
