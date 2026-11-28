import { describe, expect, it } from "vitest";
import { resolvePastedJDEvaluationText } from "@/lib/agent/loop/server-runner";

describe("pasted JD evaluation routing", () => {
  it("accepts a complete pasted JD for deterministic first-tool injection", () => {
    const jd = "岗位职责：负责 AI 产品规划、需求分析、数据产品设计与跨团队落地。任职要求：熟悉数据产品和大模型应用，有完整项目推进经验，能够独立推进从调研到上线的完整产品闭环。";
    expect(resolvePastedJDEvaluationText(`请评估这份 JD：${jd}`)).toContain("岗位职责");
  });

  it("rejects short text and pure links instead of inventing JD content", () => {
    expect(resolvePastedJDEvaluationText("请评估这份JD")).toBe("");
    expect(resolvePastedJDEvaluationText("https://example.com/jobs/1")).toBe("");
  });
});
