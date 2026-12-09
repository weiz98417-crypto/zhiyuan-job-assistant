import { describe, expect, it } from "vitest";
import {
  activeDraftFacts,
  deriveSkillLevelFromQuote,
  mergeDraftFacts,
  validateProfileFact,
  type PositioningFactTurn,
} from "@/lib/agent/profile-facts";

const TURNS: PositioningFactTurn[] = [
  { itemId: "t1", content: "我 29 岁，在杭州，做电商数据 6 年，本科市场营销，2020 年毕业。" },
  { itemId: "t2", content: "Excel 透视表我每天用，独立做；SQL 多表关联和窗口函数每天写；Power BI 只做过一个练习 demo；Python 完全没学过。" },
  { itemId: "t3", content: "薪资底线 14K 月薪，税前；只在杭州；必须全职；不接受 996、大小周和外包派遣，也不接受纯取数岗位。" },
  { itemId: "t4", content: "双 11 复盘是我牵头，跑数调度是 IT 同事部署的。我喜欢分析业务为什么变化。" },
  { itemId: "t5", content: "我可以接受 996 和大小周。" },
  { itemId: "t6", content: "更正一下：SQL 我写得很熟练，多表关联和窗口函数都没问题。" },
  { itemId: "t7", content: "保存画像底线：城市=杭州；最低月薪=14000元（税前）；雇佣形式=全职；排除项=996、大小周、外包、劳务派遣、纯销售、纯取数。" },
];

function fact(input: Parameters<typeof validateProfileFact>[0]) {
  const result = validateProfileFact(input, TURNS, "2026-12-07T00:00:00.000Z");
  if (!result.ok) throw new Error(result.error);
  return result.fact;
}

describe("profile facts validation", () => {
  it("derives skill levels from the user's clause instead of trusting the model", () => {
    expect(deriveSkillLevelFromQuote(TURNS[1].content, "SQL")).toBe("practiced");
    expect(deriveSkillLevelFromQuote(TURNS[1].content, "Power BI")).toBe("aware");
    expect(deriveSkillLevelFromQuote(TURNS[1].content, "Python")).toBe("none");
    expect(deriveSkillLevelFromQuote(TURNS[1].content, "Excel")).toBe("practiced");
  });

  it("keeps Python as none and records the exact source quote", () => {
    const python = fact({
      kind: "skill", sourceQuote: "Python 完全没学过", sourceTurnId: "t2",
      detail: { name: "Python", level: "none" },
    });
    expect(python.level).toBe("none");
    expect(python.sourceTurnId).toBe("t2");
    expect(python.detail.levelLabel).toBe("没学过");
    expect(python.key).toBe("skill:python");
  });

  it("clamps an overstated skill level to what the quote supports", () => {
    const powerBi = fact({
      kind: "skill", sourceQuote: "Power BI 只做过一个练习 demo", sourceTurnId: "t2",
      detail: { name: "Power BI", level: "proficient" },
    });
    expect(powerBi.level).toBe("aware");
    expect(powerBi.detail.levelAdjusted).toBe(true);
    const python = fact({
      kind: "skill", sourceQuote: "Python 完全没学过", sourceTurnId: "t2",
      detail: { name: "Python", level: "learning" },
    });
    expect(python.level).toBe("none");
    expect(python.statement).toContain("没学过");
  });

  it("accepts the model's category/value shape without a kind field", () => {
    const python = validateProfileFact({
      category: "skills",
      sourceQuote: "Python 完全没学过",
      value: { name: "Python", level: "无：完全没学过" },
    }, TURNS, "2026-12-07T00:00:00.000Z");
    expect(python.ok).toBe(true);
    if (python.ok) {
      expect(python.fact.kind).toBe("skill");
      expect(python.fact.level).toBe("none");
      expect(python.fact.key).toBe("skill:python");
    }
    const note = validateProfileFact({
      category: "basic", sourceQuote: "我 29 岁", value: 29, key: "age",
    }, TURNS, "2026-12-07T00:00:00.000Z");
    expect(note.ok).toBe(true);
    if (note.ok) expect(note.fact.kind).toBe("note");
  });

  it("rejects a source quote that is not in the user's own turns", () => {
    expect(() => fact({
      kind: "skill", sourceQuote: "我精通 Python 和机器学习", sourceTurnId: "t2",
      detail: { name: "Python", level: "proficient" },
    })).toThrow(/不在当前会话的用户发言中/);
  });

  it("grounds constraints in the same clause and keeps negation scope", () => {
    const city = fact({ kind: "constraint", sourceQuote: TURNS[2].content, detail: { field: "city", value: "杭州" } });
    expect(city.key).toBe("constraint:city");
    const salary = fact({
      kind: "constraint", sourceQuote: TURNS[2].content,
      detail: { field: "salary_min", value: 14000, period: "month" },
    });
    expect(salary.detail.value).toBe(14000);
    expect(salary.detail.period).toBe("month");
    const breaker = fact({
      kind: "constraint", sourceQuote: TURNS[2].content,
      detail: { field: "deal_breaker", value: "996" },
    });
    expect(breaker.detail.value).toBe("996");
    expect(() => fact({
      kind: "constraint", sourceQuote: "我可以接受 996 和大小周", detail: { field: "deal_breaker", value: "996" },
    })).toThrow(/没有否定词/);
  });

  it("accepts an explicit employment-form assignment as a positive constraint", () => {
    const employment = fact({
      kind: "constraint",
      sourceQuote: "雇佣形式=全职",
      sourceTurnId: "t7",
      detail: { field: "employment_type", value: "全职" },
    });
    expect(employment.detail.value).toBe("全职");
  });

  it("rejects a salary value that does not appear in the quote", () => {
    expect(() => fact({
      kind: "constraint", sourceQuote: TURNS[2].content,
      detail: { field: "salary_min", value: 20000, period: "month" },
    })).toThrow(/原句中没有出现薪资数值/);
  });

  it("supersedes the old fact on correction while keeping unrelated facts", () => {
    const observed = fact({
      kind: "skill", sourceQuote: "SQL 多表关联和窗口函数每天写", detail: { name: "SQL", level: "practiced" },
    });
    const other = fact({
      kind: "skill", sourceQuote: "Power BI 只做过一个练习 demo", detail: { name: "Power BI", level: "aware" },
    });
    const corrected = fact({
      kind: "skill", sourceQuote: "SQL 我写得很熟练，多表关联和窗口函数都没问题", detail: { name: "SQL", level: "proficient" },
    });
    const merged = mergeDraftFacts([observed, other], [corrected]);
    expect(activeDraftFacts(merged)).toHaveLength(2);
    expect(activeDraftFacts(merged).find((item) => item.key === "skill:sql")?.level).toBe("proficient");
    expect(activeDraftFacts(merged).find((item) => item.key === "skill:power bi")?.level).toBe("aware");
    expect(merged.find((item) => item.id === observed.id)?.status).toBe("superseded");
  });

  it("retracts a fact by key without touching the rest", () => {
    const sql = fact({ kind: "skill", sourceQuote: "SQL 多表关联和窗口函数每天写", detail: { name: "SQL", level: "practiced" } });
    const excel = fact({ kind: "skill", sourceQuote: "Excel 透视表我每天用", detail: { name: "Excel", level: "practiced" } });
    const merged = mergeDraftFacts([sql, excel], [], ["skill:sql"]);
    expect(activeDraftFacts(merged).map((item) => item.key)).toEqual(["skill:excel"]);
  });
});
