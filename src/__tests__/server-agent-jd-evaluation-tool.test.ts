import { beforeEach, describe, expect, it, vi } from "vitest";

const { runDurableJDEvaluation, markScanJobsEvaluatedForJdForUser } = vi.hoisted(() => ({
  runDurableJDEvaluation: vi.fn(),
  markScanJobsEvaluatedForJdForUser: vi.fn(async () => ({ updated: 1 })),
}));

vi.mock("@/lib/server/durable-jd-evaluation", () => ({
  DurableJDEvaluationInputError: class DurableJDEvaluationInputError extends Error {},
  runDurableJDEvaluation,
}));

vi.mock("@/lib/scan-data", () => ({ markScanJobsEvaluatedForJdForUser }));

import { evaluateJDFull } from "@/lib/agent/tools/action/evaluate-jd-full";

// b19de49: evaluateJDFull.handler gained a JD-completeness guard before the durable module. A JD that only has
// 岗位职责 and no 任职要求 is treated as a truncated screenshot and clarified instead of evaluated, so this fixture
// is a complete JD. The same commit made the orchestrator pass the user's current turn as latestUserInput, which the
// handler reads to decide whether the user insisted on evaluating an incomplete JD.
const completeJd = [
  "公司：纸鸢科技",
  "岗位：高级产品经理",
  "岗位职责：",
  "1、负责 AI 产品的规划与跨团队交付，推动需求落地并验证业务结果。",
  "2、负责用户研究与数据分析，输出需求文档与产品方案。",
  "任职要求：",
  "1、本科及以上学历，三年以上产品经理经验。",
  "2、熟练使用 SQL 做数据分析，有真实项目经验。",
].join("\n");

function serverContext(latestUserInput = "帮我评估这份 JD") {
  return { principal: { userId: "user-1" }, runId: "run-1", allowlist: ["evaluate_jd_full"], requestId: "request-1", latestUserInput };
}

describe("evaluate_jd_full server execution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runDurableJDEvaluation.mockResolvedValue({
      company: "纸鸢科技",
      role: "高级产品经理",
      overallScore: 4.2,
      archetype: "AI 产品经理",
      reportNum: 12,
      jdId: 34,
      reportReadBackVerified: true,
      jdReadBackVerified: true,
      blocks: {},
      keywords: [],
      risks: [],
    });
  });

  it("uses the principal-scoped durable module without localhost HTTP", async () => {
    // b19de49: fixture updated to a complete JD + latestUserInput so the handler passes the completeness guard (see completeJd).
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("HTTP must not be used"));
    const result = await evaluateJDFull.handler(
      { jd_text: completeJd },
      serverContext(),
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runDurableJDEvaluation).toHaveBeenCalledWith(
      { userId: "user-1" },
      expect.objectContaining({ targetCompany: "", jdText: completeJd }),
      expect.objectContaining({ signal: undefined }),
    );
    expect(result).toEqual(expect.objectContaining({
      success: true,
      data: expect.objectContaining({ reportReadBackVerified: true, jdReadBackVerified: true }),
    }));
  });

  it("writes the linked discovery job back to evaluated after durable read-back succeeds", async () => {
    // b19de49: fixture updated to a complete JD + latestUserInput so the handler passes the completeness guard (see completeJd).
    const result = await evaluateJDFull.handler(
      { jd_text: completeJd, jd_id: 34 },
      serverContext(),
    );

    expect(result.success).toBe(true);
    expect(result.data).toEqual(expect.objectContaining({ scanJobStatus: "evaluated", scanJobsUpdated: 1 }));
    expect(markScanJobsEvaluatedForJdForUser).toHaveBeenCalledWith(34, "user-1");
  });

  it("leaves discovery status untouched when durable evaluation fails", async () => {
    // b19de49: fixture updated to a complete JD + latestUserInput so the handler passes the completeness guard (see completeJd).
    runDurableJDEvaluation.mockRejectedValueOnce(new Error("model unavailable"));

    const result = await evaluateJDFull.handler(
      { jd_text: completeJd, jd_id: 34 },
      serverContext(),
    );

    expect(result).toEqual(expect.objectContaining({
      success: false,
      errorCategory: "transient",
      recoverable: true,
    }));
    expect(runDurableJDEvaluation).toHaveBeenCalledTimes(1);
    expect(markScanJobsEvaluatedForJdForUser).not.toHaveBeenCalled();
  });

  it("clarifies instead of evaluating a duties-only JD, and only the user's own words waive the completion request", async () => {
    // b19de49: the handler blocks an incomplete JD (need_user_input) before the durable module; e983764: the waiver comes from
    // the user's current turn, not from a model-supplied allow_incomplete flag.
    const dutiesOnly = "公司：纸鸢科技。岗位职责：负责产品规划与交付。".repeat(3);

    const blocked = await evaluateJDFull.handler({ jd_text: dutiesOnly, jd_id: 34 }, serverContext());
    expect(blocked).toEqual(expect.objectContaining({
      success: false,
      errorCategory: "need_user_input",
      data: { jdIncomplete: true, missingSections: ["任职要求"] },
    }));
    expect(blocked.error).toContain("按现有内容评估");
    expect(runDurableJDEvaluation).not.toHaveBeenCalled();
    expect(markScanJobsEvaluatedForJdForUser).not.toHaveBeenCalled();

    const modelFlag = await evaluateJDFull.handler({ jd_text: dutiesOnly, jd_id: 34, allow_incomplete: true }, serverContext());
    expect(modelFlag).toMatchObject({ success: false, errorCategory: "need_user_input" });
    expect(runDurableJDEvaluation).not.toHaveBeenCalled();
    expect(markScanJobsEvaluatedForJdForUser).not.toHaveBeenCalled();

    const waived = await evaluateJDFull.handler({ jd_text: dutiesOnly, jd_id: 34 }, serverContext("不补了，按现有内容评估"));
    expect(waived).toMatchObject({ success: true });
    expect(runDurableJDEvaluation).toHaveBeenCalledTimes(1);
    expect(markScanJobsEvaluatedForJdForUser).toHaveBeenCalledWith(34, "user-1");
  });

  it("does not present an invalid historical score as a five-point result", () => {
    const summary = evaluateJDFull.formatResult({
      success: true,
      data: {
        company: "纸鸢科技",
        role: "产品经理",
        overallScore: 70,
        blocks: { a: { content: "岗位信息", score: 70 } },
      },
    });

    expect(summary).toContain("总分：待复核");
    expect(summary).toContain("A:待复核");
    expect(summary).not.toContain("70/5");
  });
});
