import { describe, expect, it, vi } from "vitest";
import { findJDEvaluationContradictions } from "@/lib/server/jd-evaluation-factuality";
import { evaluateJobDescription } from "@/lib/server/jd-evaluation-service";

vi.mock("@/lib/server/salary-benchmarks-store", () => ({ lookupBenchmark: vi.fn(async () => null), detectLevelBand: () => undefined }));
vi.mock("@/lib/server/question-bank", () => ({ familyForRole: () => "tech_general", composeInterview: async () => ({ questions: [] }) }));

const jdText = "岗位要求：硕士学历优先；精通 Python；熟悉 SQL 查询与数据建模；负责经营分析。";
const cvText = "学历：本科。技能：SQL查询、数据清洗。项目：协助团队完成报表，处理时间从5天降到2天。";

function report(blocks: Record<string, string>, extra: Record<string, unknown> = {}) {
  return {
    blocks: { a: "", b: "", c: "", d: "", e: "", f: "", g: "", ...blocks },
    skillGaps: [],
    differentiationTips: [],
    levelMatch: { level: "P5", match: "match", note: "" },
    keywordCoverage: { overall: 50, items: [] },
    ...extra,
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

  it("accepts a missing verdict when the CV explicitly says the skill was not learned (N-28)", () => {
    const cv = "技能：Excel（数据透视表）：熟练；SQL：熟练；Python 未学习。";
    const errors = findJDEvaluationContradictions(report({
      b: "Python 属于明确缺口：简历写明未学习，建议先补基础；SQL 已记载，但建模深度证据不足。",
    }, {
      skillGaps: [{ skill: "Python", importance: "high", substitution: "简历明确未学习，需要从基础补起" }],
      keywordCoverage: { overall: 50, items: [{ keyword: "Python", status: "missing" }] },
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("Python");
  });

  it("treats a colon-less list verdict as explicit absence (N-28)", () => {
    const cv = "技能：Excel 熟练；SQL 熟练；Power BI 仅做过 demo；Python / R / 机器学习未学习。";
    const errors = findJDEvaluationContradictions(report({
      b: "Python 是明确缺口，简历写明未学习；SQL 和 Excel 已记载。",
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("Python");
    expect(errors.join("\n")).not.toContain("R：");
  });

  it("does not read JD requirements in a two-column report table as candidate claims (N-28)", () => {
    const cv = "技能：Excel（数据透视表）：熟练；SQL：熟练；Python / R / 机器学习：未学习，目前不具备相关能力。";
    const errors = findJDEvaluationContradictions(report({
      b: [
        "| JD 要求 | 你的情况 |",
        "| --- | --- |",
        "| 熟练使用 Python（pandas）处理数据 | 简历明确写“Python 未学习” |",
        "| 会用 Power BI 做报表 | 只做过 demo，属于了解级 |",
      ].join("\n"),
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("Python");
  });

  it("ignores proficiency questions written as preparation advice (N-28)", () => {
    const cv = "技能：Excel：熟练；SQL：熟练；Python / R / 机器学习：未学习，目前不具备相关能力。";
    const errors = findJDEvaluationContradictions(report({
      b: "- Python 熟练度？→ 如实说明使用场景\n- 建议先补 pandas 练习",
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("Python");
  });

  it("still rejects marking a skill missing when the CV records it as present (N-28 guard)", () => {
    const cv = "技能：Excel（数据透视表）：熟练；SQL：熟练；Python：熟练。";
    const errors = findJDEvaluationContradictions(report({ b: "SQL 深度证据不足。" }, {
      keywordCoverage: { overall: 50, items: [{ keyword: "Python", status: "missing" }] },
    }), cv, jdText);

    expect(errors.join("\n")).toContain("Python");
  });

  it("does not treat an explicit denial of leadership as a leadership claim (N-31)", () => {
    const cv = "项目：只协助数据清洗，团队把处理时间从5天降到2天。周报定时调度由 IT 部署，非本人负责。";
    const errors = findJDEvaluationContradictions(report({
      b: [
        "| 维度 | 情况 |",
        "| --- | --- |",
        "| 报表自动化 | ⚠️ 部分（自动化非本人主导） |",
      ].join("\n"),
      e: "不夸大自动化主导权；面试中明确分工。",
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("贡献");
  });

  it("does not flag advice or promotion criteria as leadership claims (N-31)", () => {
    const cv = "项目：只协助数据清洗，团队把处理时间从5天降到2天。";
    const errors = findJDEvaluationContradictions(report({
      b: "不包装为主导。",
      e: "明确晋升标准（如独立负责专项分析、Power BI 上线等）。",
    }), cv, jdText);

    expect(errors.join("\n")).not.toContain("贡献");
  });

  it("still rejects rewriting assistance into independent leadership (N-31 guard)", () => {
    const cv = "项目：只协助数据清洗，团队把处理时间从5天降到2天。";
    const errors = findJDEvaluationContradictions(report({
      b: "你独立负责了整个数据清洗项目并主导交付。",
    }), cv, jdText);

    expect(errors.join("\n")).toContain("贡献");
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
