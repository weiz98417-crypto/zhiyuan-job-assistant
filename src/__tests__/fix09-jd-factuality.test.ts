import { describe, expect, it, vi } from "vitest";
import { evaluateJobDescription } from "@/lib/server/jd-evaluation-service";

vi.mock("@/lib/server/salary-benchmarks-store", () => ({ lookupBenchmark: vi.fn(async () => null), detectLevelBand: () => undefined }));
vi.mock("@/lib/server/question-bank", () => ({ familyForRole: () => "tech_general", composeInterview: async () => ({ questions: [] }) }));

const jdText = "杭州数据分析师，薪资24–42K。负责经营分析、SQL查询、指标建设和跨团队协作，要求能独立完成分析并清晰说明结论依据，欢迎提供真实项目案例。";
const cvText = "学历：本科。技能：SQL查询和数据清洗；React正在学习；不会Python。项目：只协助数据清洗，团队把处理时间从5天降到2天。";
function response(blocks: Record<string, string> = {}) {
  return JSON.stringify({ company: "测试公司", role: "数据分析师", overallScore: 4,
    scores: { a: 4, b: 4, c: 4, d: 4, e: 4, f: 4, g: "待核对" },
    blocks: { a: "JD要求独立分析，需用项目进一步验证。", b: "简历已记载SQL；复杂查询和优化深度证据不足。Python尚未掌握。", ...blocks } });
}

describe("FIX-09 JD evaluation evidence boundary", () => {
  it("retries a CV contradiction and returns the corrected report from the same source", async () => {
    const complete = vi.fn().mockResolvedValueOnce(response({ b: "候选人简历没有SQL技能，学历层次未提供。" }))
      .mockResolvedValueOnce(response());
    const report = await evaluateJobDescription({ jdText, cvText }, { completion: { complete } });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[1][0].userContent).toContain(cvText);
    expect(report.blocks.b).toContain("简历已记载SQL");
    expect(JSON.parse(report.fullMarkdown).blocks.b).toBe(report.blocks.b);
  });

  it.each([
    "候选人缺乏SQL技能。", "候选人精通Python。",
    "你是博士毕业。", "候选人博士学历。", "你的Python技能娴熟。", "候选人具备丰富的Python开发经验。", "建议把协助改写为独立负责整个项目。",
  ])("rejects repeated unsupported personal conclusions before returning a report: %s", async (claim) => {
    const complete = vi.fn(async () => response({ e: claim }));
    await expect(evaluateJobDescription({ jdText, cvText }, { completion: { complete } })).rejects.toThrow("事实核对失败");
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("rejects a degree-absence claim only when the CV records no degree at all", async () => {
    const noDegreeCv = "技能：SQL查询和数据清洗；不会Python。项目：协助数据清洗。";
    const complete = vi.fn(async () => response({ e: "候选人没有硕士学历。" }));
    await expect(evaluateJobDescription({ jdText, cvText: noDegreeCv }, { completion: { complete } })).rejects.toThrow("事实核对失败");
  });

  it("separates the JD range midpoint from unsupported market statistics in every report representation", async () => {
    const report = await evaluateJobDescription({ jdText, cvText }, { completion: { complete: async () => response({ d: "市场薪资中位数38765元/月，你应按此谈薪。" }) } });
    expect(report.blocks.d).toContain("24000–42000 元/月");
    expect(report.blocks.d).toContain("33000");
    expect(report.blocks.d).toContain("区间中点");
    expect(report.blocks.d).toContain("市场数据不足");
    expect(report.fullMarkdown).not.toContain("38765");
    expect(JSON.parse(report.fullMarkdown).blocks.d).toBe(report.blocks.d);
  });

  it.each(["keywordCoverage", "skillGaps"])("checks structured %s against the same CV evidence", async (field) => {
    const payload = JSON.parse(response());
    payload[field] = field === "keywordCoverage" ? { overall: 0, items: [{ keyword: "SQL", status: "missing" }] }
      : [{ skill: "SQL", importance: "high", substitution: "用Excel替代" }];
    await expect(evaluateJobDescription({ jdText, cvText }, { completion: { complete: async () => JSON.stringify(payload) } })).rejects.toThrow("事实核对失败");
  });

  it("allows explicit uncertainty and warnings against inventing experience", async () => {
    const report = await evaluateJobDescription({ jdText, cvText }, { completion: { complete: async () => response({
      b: "简历已记载本科和SQL，SQL复杂查询深度证据不足。其他学历未记载，不代表没有硕博学历。",
      e: "不要把正在学习写成精通React。不要把协助写成独立负责。",
    }) } });
    expect(report.blocks.b).toContain("不代表没有硕博学历");
  });

  it("keeps an explicit denial of leadership from authorizing a leadership claim", async () => {
    await expect(evaluateJobDescription({ jdText, cvText: `${cvText}没有独立主导项目。` }, {
      completion: { complete: async () => response({ e: "候选人独立负责整个项目。" }) },
    })).rejects.toThrow("事实核对失败");
  });

  it.each(["税后", "税前", "未说明"])("preserves the JD tax basis instead of inventing one: %s", async (basis) => {
    const report = await evaluateJobDescription({ jdText: jdText.replace("薪资24", `${basis === "未说明" ? "薪资" : `${basis}月薪`}24`), cvText }, {
      completion: { complete: async () => response() },
    });
    expect(report.blocks.d).toContain(basis === "未说明" ? "税前/税后未说明" : basis);
    if (basis === "税后") expect(report.blocks.d).not.toContain("CNY/month，税前");
  });

  it.each(["salary USD 24–42K per year", "薪资24–42K美元/月", "年薪24–42K"])("does not invent CNY monthly amounts for unsupported salary units: %s", async (salary) => {
    const report = await evaluateJobDescription({ jdText: jdText.replace("薪资24–42K", salary), cvText }, {
      completion: { complete: async () => response() },
    });
    expect(report.blocks.d).not.toContain("24000–42000 元/月");
    expect(report.blocks.d).toContain(salary);
    expect(report.blocks.d).toContain("未知");
  });

  it("keeps the English salary block in English and excludes unscored salary evidence from the total", async () => {
    const payload = JSON.parse(response());
    payload.scores.d = 1;
    const report = await evaluateJobDescription({ jdText, cvText, language: "en" }, { completion: { complete: async () => JSON.stringify(payload) } });
    expect(report.blocks.d).toContain("24000–42000 CNY/month");
    expect(report.blocks.d).toContain("arithmetic midpoint 33000");
    expect(report.blocks.d).toContain("excluded from the overall score");
    expect(report.scores.d).toBe(0);
    expect(report.overallScore).toBe(4);
  });

  it("allows an advisory line that explicitly says the candidate did NOT lead", async () => {
    const report = await evaluateJobDescription({ jdText, cvText }, {
      completion: { complete: async () => response({ f: "4. 产品全流程 → 如实说明非产品全流程主导。" }) },
    });
    expect(report.blocks.f).toContain("非产品全流程主导");
  });
});
