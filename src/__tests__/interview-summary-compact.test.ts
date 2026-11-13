import { describe, expect, it } from "vitest";
import { buildInterviewSummary } from "@/lib/server/interview-analysis-service";
import { splitGapItems } from "@/lib/agent/interview-recap-compact";

type SessionArg = Parameters<typeof buildInterviewSummary>[0];
const answer = (extra: Record<string, unknown> = {}) => ({ questionId: "q", question: "", answer: "", followups: [], ...extra });

const mainGaps = [
  "第一，检索策略这块只有结论，没有讲过程，评测集怎么切、向量和关键词怎么取舍都没有交代。",
  "第二，bad case 还缺少几个关键数字：每周抽多少条、三类各占多少、改完之后怎么回测。",
  "第三，86% 的统计口径没有说清：200 条黄金集够不够、标注一致性怎么保证。",
  "第四，贡献边界需要主动澄清：哪些是你独立决策、哪些由算法同学主导。",
  "第五，企业级迁移只给了结论，没有给出推理依据，权限过滤的影响没有展开。",
].join("");
const review = {
  effectiveEvidence: "回答确实按题目要求展开了，动因和角色先交代清楚，评测集和检索策略有实际内容。",
  mainGaps,
  stateVerdict: "结构与亮点部分讲清楚了，属于正常作答；检索策略和 bad case 闭环的具体做法属于没说清。",
  betterStructure: "建议按以下顺序讲：① 用一句话讲清动因和基线；② 明确职责边界；③ 评测集怎么建。",
};
const rubric = {
  bands: { specificity: 3 },
  overallBand: 3,
  evidence: { specificity: "我用真实咨询日志标了 200 条黄金集" },
  states: { specificity: "did_not_articulate", structure: "none" },
  review,
};

describe("票27 F20 复盘卡片不再倾倒全文", () => {
  it("只保留三态判定与主要缺口前 2 条，全文不进摘要", () => {
    const summary = buildInterviewSummary({ answers: [answer({ rubric })] } as unknown as SessionArg);
    expect(summary).toContain("三态判定：具体程度：没说清");
    expect(summary).toContain("主要缺口（前 2 条，共 5 条）");
    expect(summary).toContain("检索策略这块只有结论");
    expect(summary).toContain("bad case 还缺少几个关键数字");
    expect(summary).not.toContain("统计口径没有说清");
    expect(summary).not.toContain("建议按以下顺序讲");
    expect(summary).not.toContain(review.effectiveEvidence);
  });

  it("长反馈摘要长度受控（对照：原实现拼入三段全文）", () => {
    const summary = buildInterviewSummary({
      answers: [answer({ rubric }), answer({ rubric }), answer({ rubric })],
    } as unknown as SessionArg);
    expect(summary.length).toBeLessThan(900);
    expect(summary).toContain("完整复盘");
  });

  it("无 rubric 的旧会话：仍给截断后的重点改进", () => {
    const summary = buildInterviewSummary({
      answers: [answer({ feedback: `${review.effectiveEvidence}${mainGaps}${review.betterStructure}` })],
    } as unknown as SessionArg);
    expect(summary).toContain("重点改进：");
    expect(summary.length).toBeLessThan(400);
    expect(summary).not.toContain("建议按以下顺序讲");
  });
});

describe("splitGapItems", () => {
  it("按「第N，」拆分并剔除编号", () => {
    expect(splitGapItems(mainGaps)).toHaveLength(5);
    expect(splitGapItems(mainGaps)[0]).toMatch(/^检索策略/);
  });

  it("无编号时按句号兜底；空文本返回空数组", () => {
    expect(splitGapItems("先说结论。再讲过程。最后给数字。")).toEqual(["先说结论。", "再讲过程。", "最后给数字。"]);
    expect(splitGapItems("")).toEqual([]);
  });
});
