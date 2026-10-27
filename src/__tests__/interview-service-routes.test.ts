import { beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  generateInterviewQuestionsForAgent: vi.fn(),
  handleInterviewSessionTurnForAgent: vi.fn(),
  scoreInterviewAnswerForAgent: vi.fn(),
  InterviewCheckpointConflictError: class InterviewCheckpointConflictError extends Error {},
  InterviewSessionNotFoundError: class InterviewSessionNotFoundError extends Error {},
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: boundaries.getCurrentUser }));
vi.mock("@/lib/server/interview-analysis-service", () => ({
  generateInterviewQuestionsForAgent: boundaries.generateInterviewQuestionsForAgent,
  handleInterviewSessionTurnForAgent: boundaries.handleInterviewSessionTurnForAgent,
  InterviewCheckpointConflictError: boundaries.InterviewCheckpointConflictError,
  InterviewSessionNotFoundError: boundaries.InterviewSessionNotFoundError,
  scoreInterviewAnswerForAgent: boundaries.scoreInterviewAnswerForAgent,
}));

import { POST as generateQuestions } from "@/app/api/agent/coach/generate-questions/route";
import { POST as handleSession } from "@/app/api/agent/coach/session/route";
import { POST as scoreAnswer } from "@/app/api/agent/coach/score-answer/route";

describe("interview service routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    boundaries.getCurrentUser.mockResolvedValue({ userId: "user-1" });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("route must not call model directly"));
  });

  it("generates questions through the shared principal-scoped service", async () => {
    boundaries.generateInterviewQuestionsForAgent.mockResolvedValue({
      questions: [{ category: "behavioral", question: "请介绍项目", context: "项目能力", storyHint: "STAR", source: "general" }],
      company: "甲公司",
      role: "AI 产品经理",
      mode: "behavioral",
      memoryContext: { llmSummary: "历史面试偏弱项" },
    });
    const request = new Request("http://localhost/api/agent/coach/generate-questions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ company: "甲公司", role: "AI 产品经理", count: 1 }),
    });

    const response = await generateQuestions(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, data: { questions: [{ question: "请介绍项目" }] } });
    expect(boundaries.generateInterviewQuestionsForAgent).toHaveBeenCalledWith(
      { userId: "user-1" },
      expect.objectContaining({ company: "甲公司", role: "AI 产品经理", count: 1 }),
      { signal: request.signal },
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("scores answers through the same shared service", async () => {
    boundaries.scoreInterviewAnswerForAgent.mockResolvedValue({
      score: { dimensions: { structure: 4, specificity: 4, highlight: 3, timing: 4 }, overall: 3.75, suggestions: [], segmentFeedback: [] },
      memoryContext: { llmSummary: "" },
      memoryWriteback: { status: "persisted", readBackVerified: true, id: 9 },
    });
    const request = new Request("http://localhost/api/agent/coach/score-answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "请介绍项目", answer: "我负责了 Agent 项目并提升转化率。", mode: "behavioral" }),
    });

    const response = await scoreAnswer(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, data: { overall: 3.75, readBackVerified: true } });
    expect(boundaries.scoreInterviewAnswerForAgent).toHaveBeenCalledWith(
      { userId: "user-1" },
      expect.objectContaining({ question: "请介绍项目", mode: "behavioral" }),
      { signal: request.signal, deferTrendWriteback: true },
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { runId: "forged-run" },
    { writeAuthorization: { scopeHash: "forged", approved: true } },
    { taskContract: { taskType: "interview_coaching" } },
  ])("rejects direct score-answer execution with agent credential field %s", async (credential) => {
    const response = await scoreAnswer(new Request("http://localhost/api/agent/coach/score-answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "请介绍项目",
        answer: "我负责了 Agent 项目并提升转化率。",
        ...credential,
      }),
    }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining("Agent任务写入") });
    expect(boundaries.scoreInterviewAnswerForAgent).not.toHaveBeenCalled();
  });

  it("rejects browser interview mutations so only the durable Worker advances the session", async () => {
    boundaries.handleInterviewSessionTurnForAgent.mockResolvedValue({
      sessionId: "42",
      phase: "intro",
      question: "请先介绍你最相关的项目。",
      questionIndex: 0,
      sourceBinding: { jdId: 7 },
      readBackVerified: true,
    });
    const request = new Request("http://localhost/api/agent/coach/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ company: "甲公司", role: "AI 产品经理", jdId: 7 }),
    });

    const response = await handleSession(request);
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body).toMatchObject({ success: false, error: expect.stringContaining("/api/agent/runs") });
    expect(boundaries.handleInterviewSessionTurnForAgent).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("rejects browser answers and controls without invoking the checkpoint writer", async () => {
    const response = await handleSession(new Request("http://localhost/api/agent/coach/session", {
      method: "POST", headers: { "Idempotency-Key": "stale-turn" },
      body: JSON.stringify({ sessionId: "42", answer: "下一题" }),
    }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining("Agent Worker") });
    expect(boundaries.handleInterviewSessionTurnForAgent).not.toHaveBeenCalled();
  });
});
