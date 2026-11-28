import { describe, expect, it } from "vitest";
import { findJDEvaluationContradictions } from "@/lib/server/jd-evaluation-factuality";

const cvText = "- Python：完全没经验也没在学\n- SQL：join、group by有工作实践\n- React：最近刚入门";
const report = {
  blocks: { a: "岗位职责：数据核对", b: "Python 缺失，属必须项；SQL 有实践", c: "", d: "", e: "", f: "", g: "" },
  keywordCoverage: { score: 40, items: [{ keyword: "Python", status: "missing" }] },
  skillGaps: [{ skill: "Python", importance: "must", substitution: "无经验，不能补造" }],
  differentiationTips: [],
  levelMatch: null,
} as never;

describe("JD evaluation factuality - explicit absence", () => {
  it("accepts Python as missing when the CV says 完全没经验", () => {
    const errors = findJDEvaluationContradictions(report, cvText);
    expect(errors.filter((error) => error.includes("Python"))).toEqual([]);
  });
});
