import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ retry: vi.fn() }));
vi.mock("@/lib/llm-retry", () => ({ llmRetry: boundary.retry }));

import { scoreAnswerWithRubric } from "@/lib/server/interview-rubric";

const answer = "我先说了背景，然后讲了我的动作，转化率提升了20%，我主动推动了跨部门对齐，控制在两分钟内讲完。";
const complete = {
  bands: { structure: 3, specificity: 3, highlight: 2, timing: 3 }, overallBand: 3,
  evidence: { structure: "我先说了背景", specificity: "转化率提升了20%", highlight: "我主动推动了跨部门对齐", timing: "控制在两分钟内讲完" },
  states: { structure: "none", specificity: "none", highlight: "none", timing: "none" },
  review: { effectiveEvidence: "有数字有结构", mainGaps: "亮点不足", stateVerdict: "没有知识缺口", betterStructure: "先结果后动作" },
};

function response(content: string, finishReason: string) {
  return { json: async () => ({ choices: [{ message: { content }, finish_reason: finishReason }] }) } as unknown as Response;
}

describe("interview rubric provider completion boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("DEEPSEEK_API_KEY", "test-rubric-provider-key");
  });

  it("retries a provider-truncated rubric instead of salvaging and saving a partial review", async () => {
    boundary.retry
      .mockResolvedValueOnce(response(JSON.stringify(complete).slice(0, -4), "length"))
      .mockResolvedValueOnce(response(JSON.stringify(complete), "stop"));
    const result = await scoreAnswerWithRubric({ question: "介绍一个项目", answer });
    expect(boundary.retry).toHaveBeenCalledTimes(2);
    expect(result).not.toMatchObject({ unscored: true });
    if (!("unscored" in result)) expect(result.review.mainGaps).toBe("亮点不足");
  });

  it("uses a third compact retry when the first two rubric responses cannot be parsed", async () => {
    boundary.retry
      .mockResolvedValueOnce(response("not-json", "stop"))
      .mockResolvedValueOnce(response("{truncated", "stop"))
      .mockResolvedValueOnce(response(JSON.stringify(complete), "stop"));
    const result = await scoreAnswerWithRubric({ question: "介绍一个项目", answer });
    expect(boundary.retry).toHaveBeenCalledTimes(3);
    expect(result).not.toMatchObject({ unscored: true });
  });

  it("records unscored when every provider response is truncated", async () => {
    boundary.retry.mockResolvedValue(response(JSON.stringify(complete).slice(0, -4), "length"));
    const result = await scoreAnswerWithRubric({ question: "介绍一个项目", answer });
    expect(boundary.retry).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({ unscored: true });
  });

  it("fails closed when the provider omits a completion reason", async () => {
    boundary.retry.mockResolvedValue({ json: async () => ({ choices: [{ message: { content: JSON.stringify(complete) } }] }) } as unknown as Response);
    const result = await scoreAnswerWithRubric({ question: "介绍一个项目", answer });
    expect(boundary.retry).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({ unscored: true });
  });
});
