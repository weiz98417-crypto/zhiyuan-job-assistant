import { describe, expect, it, vi } from "vitest";
import { findJDEvaluationContradictions } from "@/lib/server/jd-evaluation-factuality";
import { evaluateJobDescription } from "@/lib/server/jd-evaluation-service";

vi.mock("@/lib/server/salary-benchmarks-store", () => ({ lookupBenchmark: vi.fn(async () => null), detectLevelBand: () => undefined }));
vi.mock("@/lib/server/question-bank", () => ({ familyForRole: () => "tech_general", composeInterview: async () => ({ questions: [] }) }));

const jdText = "岗位要求：硕士学历优先；精通 Python；熟悉 SQL 查询与数据建模；负责经营分析。";
const cvText = "学历：本科。技能：SQL查询、数据清洗。项目：协助团队完成报表，处理时间从5天降到2天。";

function report(blocks: Record<string, string>) {
  return {
    blocks: { a: "", b: "", c: "", d: "", e: "", f: "", g: "", ...blocks },
    skillGaps: [],
    differentiationTips: [],
    levelMatch: { level: "P5", match: "match", note: "" },
    keywordCoverage: { overall: 50, items: [] },
  };
}

describe("JD factuality distinguishes JD requirements from candidate claims", () => {
  it("allows the report to quote JD requirements and flag an unrecorded skill as 'needs verification'", () => {
    const errors = findJDEvaluationContradictions(report({
      b: "JD 要求精通 Python、硕士学历优先。你的简历未记载 Python，属于需核实的缺口；SQL 已记载，但复杂建模深度证据不足。",
      e: "学历门槛：硕士，你是本科，建议补充相关项目证据。",
    }), cvText, jdText);

    expect(errors).toEqual([]);
  });

  it("still rejects asserting that the candidate lacks an unrecorded skill", () => {
    const errors = findJDEvaluationContradictions(report({
      b: "候选人不会 Python。",
    }), cvText, jdText);

    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toContain("Python");
  });

  it("still rejects claiming a degree the CV does not support", () => {
    const errors = findJDEvaluationContradictions(report({
      b: "你拥有硕士学历，非常匹配。",
    }), cvText, jdText);

    expect(errors.join("\n")).toContain("硕士");
  });

  it("recognizes mastery when the CV lists tool details in parentheses", () => {
    const cv = "技能：Excel（数据透视表、VLOOKUP、Power Query）：熟练，日常工作使用；SQL（MySQL 多表关联）：熟练。";
    const errors = findJDEvaluationContradictions(report({
      b: "候选人精通 Excel，也能用 SQL 做多表分析。",
      e: "PPT 缺失，建议补充项目汇报材料。",
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("Excel");
    expect(errors.join("\n")).not.toContain("SQL");
  });

  it("allows a gap wording for a skill the CV never records but rejects personal inability", () => {
    const gapOnly = findJDEvaluationContradictions(report({ b: "Python：材料未记载，需核实。" }), cvText, jdText);
    expect(gapOnly.join("\n")).not.toContain("Python");

    const inability = findJDEvaluationContradictions(report({ b: "候选人不会 Python。" }), cvText, jdText);
    expect(inability.join("\n")).toContain("Python");
  });

  it("keeps the CV-vs-gap contradiction check when the CV does mention the skill", () => {
    const errors = findJDEvaluationContradictions(report({
      b: "SQL 缺失。",
    }), cvText, jdText);

    expect(errors.join("\n")).toContain("SQL");
  });

  it("treats a list-shared negative verdict as absence for each named term", () => {
    const cv = "技能：Excel：熟练；SQL：熟练；Python / R / 机器学习：不会。";
    const errors = findJDEvaluationContradictions(report({
      b: "Python、R、机器学习材料未记载或明确不会，属于能力缺口；SQL 和 Excel 已记载。",
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("Python：材料未记载不等于本人没有");
    expect(errors.join("\n")).not.toContain("R：材料未记载不等于本人没有");
  });
});

describe("JD evaluation parse failures are diagnosable", () => {
  it("keeps finishReason, content length and a sanitized head", async () => {
    const failure = await evaluateJobDescription(
      { jdText: `${jdText}${"补充说明。".repeat(10)}`, cvText },
      { completion: { complete: async () => ({ content: "这不是 JSON，但包含一段很长的模型输出。".repeat(4), finishReason: "length" }) } },
    ).catch((error: unknown) => error) as Error & { contentLength?: number; contentHead?: string; finishReason?: string };

    expect(failure.name).toBe("JDEvaluationParseError");
    expect(failure.finishReason).toBe("length");
    expect(failure.contentLength).toBeGreaterThan(0);
    expect(failure.contentHead).toContain("这不是 JSON");
    expect(failure.message).toContain("finishReason=length");
  });
});
