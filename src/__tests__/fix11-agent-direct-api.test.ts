import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(async () => ({ userId: "fix11-direct-api-user" })),
}));

vi.mock("@/lib/server/interview-analysis-service", () => ({
  scoreInterviewAnswerForAgent: vi.fn(),
}));

vi.mock("@/lib/server/jd-evaluation-persistence", () => ({
  persistJDEvaluation: vi.fn(),
  PersistJDEvaluationVerificationError: class PersistJDEvaluationVerificationError extends Error {},
}));

vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: vi.fn(),
}));

import { POST as persistEvaluation } from "@/app/api/agent/persist-eval/route";
import { POST as evaluatePipeline } from "@/app/api/agent/evaluate-pipeline/route";
import { POST as scoreAnswer } from "@/app/api/agent/coach/score-answer/route";

const credentials = [
  { runId: "forged-run" },
  { writeAuthorization: { scopeHash: "forged", approved: true } },
  { approvalScopeHash: "forged-scope" },
  { taskContract: { taskType: "jd_evaluation" } },
];

function request(path: string, body: Record<string, unknown>) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("FIX-11 direct Agent API boundaries", () => {
  it.each(credentials)("rejects persist-eval without a Worker approval credential: %j", async (credential) => {
    const response = await persistEvaluation(request("/api/agent/persist-eval", {
      company: "甲公司", role: "AI 产品经理", overallScore: 3, ...credential,
    }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining("Agent任务写入") });
  });

  it.each(credentials)("rejects evaluate-pipeline without a Worker approval credential: %j", async (credential) => {
    const response = await evaluatePipeline(request("/api/agent/evaluate-pipeline", {
      jd_text: "负责 AI 产品规划、Agent 工作流设计、RAG 知识库建设和跨团队落地。", ...credential,
    }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining("Agent任务写入") });
  });

  it.each(credentials)("rejects score-answer without a Worker approval credential: %j", async (credential) => {
    const response = await scoreAnswer(request("/api/agent/coach/score-answer", {
      question: "请介绍项目", answer: "我负责了 Agent 项目并提升转化率。", ...credential,
    }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining("Agent任务写入") });
  });
});
