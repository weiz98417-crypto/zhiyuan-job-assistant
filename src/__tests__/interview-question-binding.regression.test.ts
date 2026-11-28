import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({
  memory: vi.fn(),
  llmRetry: vi.fn(),
  sessions: { create: vi.fn(), get: vi.fn(), list: vi.fn(), update: vi.fn() },
  jds: { get: vi.fn() },
  resumeDocuments: { list: vi.fn(), get: vi.fn(), getActive: vi.fn() },
}));

vi.mock("@/lib/agent/memory-context", () => ({ assembleAgentMemoryContext: boundaries.memory }));
vi.mock("@/lib/llm-retry", () => ({ llmRetry: boundaries.llmRetry }));
vi.mock("@/lib/data-repositories", () => ({ getDataRepositories: () => boundaries }));
vi.mock("@/lib/server/interview-trend", () => ({ recordWeaknessEvent: vi.fn(), sessionSurrogateFor: (sessionId: string) => sessionId }));

import { buildInterviewSummary, handleInterviewSessionTurnForAgent, getCurrentInterviewQuestionForAgent, startInterviewSessionForAgent, setInterviewServiceOverridesForTests } from "@/lib/server/interview-analysis-service";
import { generateInterviewQuestions } from "@/lib/agent/tools/interview-tools";
import { projectDurableInterviewEngineState } from "@/lib/agent/interview-session-state";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { bindToolResult } from "@/lib/agent/runtime/tool-result-binding";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";
import { projectDurableUiEvent } from "@/lib/agent/runtime/run-event-projection";

const intro = "先用一到两分钟做个自我介绍吧。";
const behavioral = "请讲一次你访谈用户、梳理流程，并用 Excel 和 SQL 核对口径的经历。";
const principal = { userId: "interview-owner" };

describe("interview visible question binding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("DEEPSEEK_API_KEY", "test-only-interview-key");
    setInterviewServiceOverridesForTests({ rubricCompletion: undefined, followUpCompletion: undefined, questionBankStore: undefined, bankCompletion: undefined });
    boundaries.memory.mockResolvedValue({ llmSummary: "" });
    boundaries.jds.get.mockResolvedValue(undefined);
    boundaries.resumeDocuments.list.mockResolvedValue([]);
    boundaries.resumeDocuments.get.mockResolvedValue(undefined);
    boundaries.resumeDocuments.getActive.mockResolvedValue(undefined);
    let storedRow: Record<string, unknown> = { id: 42, interview_state_json: {}, agent_state_json: {}, messages_json: [] };
    boundaries.sessions.list.mockResolvedValue([]);
    boundaries.sessions.get.mockImplementation(async (_id: number, owner: string) => owner === principal.userId ? storedRow : undefined);
    boundaries.sessions.update.mockImplementation(async (_id: number, _owner: string, updates: Record<string, unknown>) => {
      storedRow = { ...storedRow, interview_state_json: updates.interviewState ?? storedRow.interview_state_json, agent_state_json: updates.agentState ?? storedRow.agent_state_json };
      return true;
    });
    boundaries.llmRetry.mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      questions: [{ category: "behavioral", question: boundaries.llmRetry.mock.calls.length === 1 ? intro : behavioral, source: "jd", context: "流程经历", storyHint: "个人贡献" }],
    }) } }] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  });

  afterEach(() => vi.unstubAllEnvs());

  it("renders the persisted current question when generation follows a durable session start", async () => {
    const started = await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "start-binding",
    });
    const generated = await generateInterviewQuestions.handler({ company: "合成公司", role: "业务流程产品助理", mode: "behavioral", count: 1 }, {
      principal, runId: "run-binding", conversationId: 42, signal: new AbortController().signal,
      allowlist: ["generate_interview_questions"],
    });
    const state = (await boundaries.sessions.get(42, principal.userId)).interview_state_json;
    expect(generated.error).toBeUndefined();
    expect((generated.uiPayload as { questions: { question: string }[] }).questions[0].question).toBe(state.currentQuestion.text);
    expect(state.currentQuestion.text).toBe(started.question);
    expect(generated.data).toMatchObject({ sessionId: "42", questionId: state.currentQuestion.id, readBackVerified: true });
    expect(boundaries.llmRetry).not.toHaveBeenCalled();
  });

  it("keeps the default intro question in the behavioral/self-introduction lane", async () => {
    const started = await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "intro-binding", focus: "all",
    });
    const state = (await boundaries.sessions.get(42, principal.userId)).interview_state_json;
    expect(started.phase).toBe("intro");
    expect(state.currentQuestion).toMatchObject({ phase: "intro", type: "behavioral" });
    expect(state.currentQuestion.text).toContain("介绍一下你自己");
    expect(state.currentQuestion.id).toMatch(/^q_intro_/);
    expect(boundaries.llmRetry).not.toHaveBeenCalled();
  });

  it("asks the candidate for a reverse question instead of another behavioral answer", async () => {
    const started = await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "reverse-binding", focus: "reverse",
    });
    const state = (await boundaries.sessions.get(42, principal.userId)).interview_state_json;
    expect(started.phase).toBe("reverse");
    expect(state.currentQuestion).toMatchObject({ phase: "reverse", type: "reverse" });
    expect(state.currentQuestion.text).toContain("向面试官了解");
    expect(boundaries.llmRetry).not.toHaveBeenCalled();
  });

  it("includes fallback numeric scores in the durable recap", () => {
    const session = {
      answers: [
        { question: "Q1", answer: "A1", score: 8, feedback: "F1", followups: [] },
        { question: "Q2", answer: "A2", score: 6, feedback: "F2", followups: [] },
      ],
    } as unknown as Parameters<typeof buildInterviewSummary>[0];
    const summary = buildInterviewSummary(session);
    expect(summary).toContain("共记录 2 道回答");
    expect(summary).toContain("2.8/4");
    expect(summary).not.toContain("未评分");
  });

  it("starts behavioral practice at the requested phase before persisting the first question", async () => {
    const started = await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "behavioral-binding", focus: "behavioral",
    });
    const state = (await boundaries.sessions.get(42, principal.userId)).interview_state_json;
    expect(started.phase).toBe("behavioral");
    expect(state.currentQuestion).toMatchObject({ phase: "behavioral", type: "behavioral", text: started.question });
    expect(state.currentQuestion.id).toMatch(/^q_behavioral_/);
    const prompt = JSON.stringify(boundaries.llmRetry.mock.calls[0]);
    expect(prompt).toContain("行为面");
    expect(prompt).not.toContain("自我介绍环节");
  });

  it("binds the visible behavioral question, answer and score across reload and the next question", async () => {
    const scoreInputs: string[] = [];
    setInterviewServiceOverridesForTests({
      followUpCompletion: async () => ({ text: JSON.stringify({ needsFollowUp: false }) }),
      rubricCompletion: async request => {
        scoreInputs.push(request.messages[0].content);
        return { text: JSON.stringify({
          bands: { structure: 3, specificity: 3, highlight: 3, timing: 3 }, overallBand: 3,
          evidence: { structure: "访谈3位使用者", specificity: "访谈3位使用者", highlight: "访谈3位使用者", timing: "访谈3位使用者" },
          review: { stateVerdict: "个人贡献和边界清楚", mainGaps: "缺少过程细节", betterStructure: "按情境、行动和结果陈述" },
        }) };
      },
    });
    await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "answer-binding", focus: "behavioral",
    });
    const visible = await getCurrentInterviewQuestionForAgent(principal, 42);
    const result = await handleInterviewSessionTurnForAgent(principal, {
      sessionId: "42", requestKey: "bound-answer",
      answer: "2024年我参与周报流程改进，访谈3位使用者，用Excel和SQL核对口径；开发同事上线。本人固定周报从5小时变2小时，不能推断全团队效率。",
    });
    const state = (await boundaries.sessions.get(42, principal.userId)).interview_state_json;
    const reloaded = projectDurableInterviewEngineState(JSON.stringify(state));
    expect(result.action).toBe("next");
    expect(state.answers[0]).toMatchObject({ questionId: visible.questionId, question: visible.questions[0].question });
    expect(scoreInputs[0]).toContain(`题目：${visible.questions[0].question}\n`);
    expect(reloaded?.questionGraph.find(question => question.id === visible.questionId)?.question).toBe(visible.questions[0].question);
    const next = await getCurrentInterviewQuestionForAgent(principal, 42);
    expect(next.questionId).not.toBe(visible.questionId);
    expect(next.questions[0].question).toBe(result.question);
  });

  it("returns the persisted follow-up without generating another question", async () => {
    setInterviewServiceOverridesForTests({ followUpCompletion: async () => ({ text: JSON.stringify({ needsFollowUp: true, gap: "缺少个人行动" }) }) });
    await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "followup-binding", focus: "behavioral",
    });
    const response = await handleInterviewSessionTurnForAgent(principal, { sessionId: "42", requestKey: "followup-answer", answer: "我参与流程改进" });
    const calls = boundaries.llmRetry.mock.calls.length;
    const visible = await getCurrentInterviewQuestionForAgent(principal, 42);
    expect(visible.questionId).toContain("_followup_1");
    expect(visible.questions[0].question).toBe(response.question);
    expect(boundaries.llmRetry).toHaveBeenCalledTimes(calls);
  });

  it("publishes complete natural-language feedback while preserving rubric states and answer evidence", async () => {
    const gap = `${"只说明个人这一环节省时，不推断团队整体效果。".repeat(30)}主要缺口末尾。`;
    setInterviewServiceOverridesForTests({
      followUpCompletion: async () => ({ text: JSON.stringify({ needsFollowUp: false }) }),
      rubricCompletion: async () => ({ text: JSON.stringify({
        bands: { structure: 3, specificity: 2, highlight: 3, timing: 3 }, overallBand: 3,
        evidence: { structure: "访谈3位使用者", specificity: "访谈3位使用者", highlight: "访谈3位使用者", timing: "访谈3位使用者" },
        states: { structure: "none", specificity: "did_not_articulate", highlight: "none", timing: "none" },
        review: {
          effectiveEvidence: "你说“访谈3位使用者”，有明确个人行动。",
          stateVerdict: "具体程度属 did_not_articulate，并非 does_not_know；结构为 none，not_on_resume 不适用。",
          mainGaps: gap,
          betterStructure: "先交代背景，再说明行动和个人结果。建议末尾。",
        },
      }) }),
    });
    await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "feedback-binding", focus: "behavioral",
    });
    const result = await handleInterviewSessionTurnForAgent(principal, {
      sessionId: "42", requestKey: "feedback-answer", answer: "我访谈3位使用者，核对周报口径；本人固定周报从5小时变2小时。",
    });
    const state = (await boundaries.sessions.get(42, principal.userId)).interview_state_json;
    expect(result.previousFeedback).toContain("有效证据：你说“访谈3位使用者”");
    expect(result.previousFeedback).toContain(`主要缺口：${gap}`);
    expect(result.previousFeedback).toContain("建议末尾。");
    expect(result.previousFeedback).toContain("没说清");
    expect(result.previousFeedback).not.toMatch(/did_not_articulate|does_not_know|not_on_resume|\bnone\b/);
    expect(state.answers[0].feedback).toBe(result.previousFeedback);
    expect(state.answers[0].rubric.states.specificity).toBe("did_not_articulate");
    expect(state.answers[0].rubric.evidence.specificity).toBe("访谈3位使用者");
    const projected = projectDurableUiEvent({ type: "text", content: `反馈：${result.previousFeedback}\n\n${result.question}` });
    expect(projected.content).toContain("主要缺口末尾。");
    expect(projected.content).toContain("建议末尾。");
    expect(projected.content).toContain(result.question);
  });

  it("does not create a shadow question before durable start or for another owner", async () => {
    const generated = await generateInterviewQuestions.handler({ company: "合成公司", role: "业务流程产品助理" }, {
      principal, runId: "run-empty", conversationId: 42, allowlist: ["generate_interview_questions"],
    });
    expect(generated.success).toBe(false);
    expect(generated.error).toContain("start_interview_session");
    expect(boundaries.llmRetry).not.toHaveBeenCalled();
    await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "owner-binding",
    });
    await expect(getCurrentInterviewQuestionForAgent({ userId: "other-owner" }, 42)).rejects.toThrow("启动并保存");
  });

  it("verifies the question receipt against persisted identity before publishing the card", async () => {
    await startInterviewSessionForAgent(principal, {
      company: "合成公司", role: "业务流程产品助理", conversationId: 42, requestKey: "receipt-binding", focus: "behavioral",
    });
    const registry = new ToolRegistry();
    registry.register({ ...generateInterviewQuestions, capability: {
      risk: "low", deadlineClass: "foreground_read", deadlineMs: 30_000, cancellation: "cooperative", idempotency: "none",
      reconciliation: "none", verification: "none", backgroundCapable: false, workerExecution: "server",
    } });
    registry.seal();
    const outcome = await new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore()).execute({
      principal, runId: "run-receipt", workerId: "worker-receipt", fencingToken: 1, conversationId: 42,
      toolName: "generate_interview_questions", allowlist: ["generate_interview_questions"], idempotencyKey: "receipt-1",
      args: { company: "合成公司", role: "业务流程产品助理", mode: "behavioral", count: 1 },
    });
    expect(outcome.attempt.result?.success).toBe(true);
    const result = outcome.attempt.result!;
    const current = await getCurrentInterviewQuestionForAgent(principal, 42);
    expect(projectToolResultForUser({ toolName: "generate_interview_questions", ...result }).uiPayload).toMatchObject({ questionId: current.questionId });
    const tampered = {
      ...result,
      data: { ...(result.data as Record<string, unknown>), questionId: "q_intro_foreign" },
      uiPayload: { ...result.uiPayload!, questionId: "q_intro_foreign" },
    };
    expect((await bindToolResult(tampered, outcome.attempt)).success).toBe(false);
  });
});
