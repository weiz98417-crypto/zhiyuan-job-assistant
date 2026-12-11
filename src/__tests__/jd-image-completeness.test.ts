import { describe, expect, it } from "vitest";
import type { ImageIntakeResult } from "@/lib/agent/image-intake";
import { routeImageIntake } from "@/lib/agent/image-intake-router";
import {
  detectJdImageGrouping,
  detectJdTruncation,
  userInsistsIncompleteEvaluation,
} from "@/lib/agent/jd-image-completeness";

const truncatedJd = [
  "AI产品经理-豆包 20-40K·15薪",
  "上海·杨浦区·五角场",
  "职位详情",
  "岗位职责：",
  "1、梳理AI产品需求，参与用户调研、竞品分析，输出需求文档（PRD）与产品原型；",
  "2、负责AI产品的体验设计，包括用户流程规划、交互逻辑打磨；",
  "职位要求：",
  "1、对AI领域抱有强烈热情，持续关注AI大模型、生成式AI；",
  "2、拥有AI相关实践经验，曾参与 A… 查看更多",
].join("\n");

const completeJd = [
  "岗位职责：",
  "1、负责电商平台经营分析、报表体系和指标口径对齐。",
  "任职要求：",
  "1、3 年以上电商数据经验。",
  "2、熟练 SQL 和 Excel。",
  "3、沟通表达清晰，能把数据结论讲给业务方听。",
].join("\n");

function jdIntake(overrides: Partial<ImageIntakeResult> = {}): ImageIntakeResult {
  return {
    documentType: "jd",
    confidence: 0.9,
    extractedText: truncatedJd,
    structured: { company: "字节跳动", role: "AI产品经理-豆包" },
    ...overrides,
  };
}

describe("truncated JD screenshot completeness", () => {
  it("detects a truncated requirement section and names the missing part", () => {
    const result = detectJdTruncation(truncatedJd);
    expect(result.truncated).toBe(true);
    expect(result.missingSections.join("")).toContain("职位要求");
  });

  it("does not flag a complete short requirement list", () => {
    expect(detectJdTruncation(completeJd).truncated).toBe(false);
  });

  it("asks the user to complete the JD before evaluating", () => {
    const decision = routeImageIntake("帮我评估这个 JD", jdIntake());
    expect(decision.route).toBe("clarify_intent");
    expect(decision.clarificationQuestion).toContain("按现有内容评估");
    expect(decision.jdAnalysis?.truncated).toBe(true);
  });

  it("evaluates with incomplete input only after the user insists", () => {
    expect(userInsistsIncompleteEvaluation("按现有内容评估吧")).toBe(true);
    const decision = routeImageIntake("按现有内容评估吧", jdIntake());
    expect(decision.route).toBe("evaluate_jd");
    expect(decision.jdAnalysis?.truncated).toBe(true);
  });

  it("treats two continuation screenshots as the same JD", () => {
    const grouping = detectJdImageGrouping([
      { index: 0, documentType: "jd", confidence: 0.9, extractedTextLength: 500, company: "字节跳动", role: "AI产品经理-豆包", textTail: "岗位职责：1、梳理AI产品需求……职位要求：" },
      { index: 1, documentType: "jd", confidence: 0.9, extractedTextLength: 300, company: "字节跳动", role: "AI产品经理-豆包", textHead: "职位要求：1、对AI领域抱有强烈热情", textTail: "2、拥有AI相关实践经验" },
    ]);
    expect(grouping.sameJd).toBe(true);
    const decision = routeImageIntake("帮我评估这个 JD", jdIntake({ perImage: [
      { index: 0, documentType: "jd", confidence: 0.9, extractedTextLength: 500, company: "字节跳动", role: "AI产品经理-豆包" },
      { index: 1, documentType: "jd", confidence: 0.9, extractedTextLength: 300, company: "字节跳动", role: "AI产品经理-豆包" },
    ] }));
    expect(decision.route).toBe("clarify_intent"); // 仍缺要求部分
    expect(decision.clarificationQuestion).toContain("按现有内容评估");
  });

  it("asks which JD to evaluate when the screenshots are different jobs", () => {
    const intake = jdIntake({
      perImage: [
        { index: 0, documentType: "jd", confidence: 0.9, extractedTextLength: 500, company: "字节跳动", role: "AI产品经理-豆包" },
        { index: 1, documentType: "jd", confidence: 0.9, extractedTextLength: 400, company: "星澜网络科技", role: "电商数据分析师" },
      ],
      extractedText: completeJd,
    });
    const decision = routeImageIntake("帮我评估这两个岗位", intake);
    expect(decision.route).toBe("clarify_intent");
    expect(decision.reason).toContain("不是同一岗位");
    expect(decision.clarificationQuestion).toContain("哪一个");
  });

  it("treats legal-entity and brand company names as the same employer", () => {
    const grouping = detectJdImageGrouping([
      { index: 0, documentType: "jd", confidence: 0.9, extractedTextLength: 500, company: "字节跳动", role: "AI产品经理-豆包" },
      { index: 1, documentType: "jd", confidence: 0.9, extractedTextLength: 300, company: "北京字跳网络技术有限公司（字节跳动）", role: "AI产品经理-豆包" },
    ]);
    expect(grouping.sameJd).toBe(true);
  });

  it("prefers a continuation signal over company-name differences", () => {
    const grouping = detectJdImageGrouping([
      { index: 0, documentType: "jd", confidence: 0.9, extractedTextLength: 500, company: "字节跳动", role: "AI产品经理-豆包", textTail: "职位详情 岗位职责：1、梳理需求 职位要求：" },
      { index: 1, documentType: "jd", confidence: 0.9, extractedTextLength: 300, company: "北京字跳网络技术有限公司", role: "AI产品经理-豆包", textHead: "职位要求：1、对AI领域抱有强烈热情" },
    ]);
    expect(grouping.sameJd).toBe(true);
  });

  it("detects a requirement section that only contains App UI buttons", () => {
    const text = [
      "AI产品经理-豆包 20-40K·15薪",
      "职位详情",
      "岗位职责：",
      "1、梳理AI产品需求，参与用户调研、竞品分析，输出需求文档（PRD）与产品原型；",
      "2、负责AI产品的体验设计，包括用户流程规划、交互逻辑打磨；",
      "3、开展AI策略相关的评测工作，设计评测方案、搭建评估指标。",
      "职位要求：",
      "",
      "立即沟通",
    ].join("\n");
    expect(detectJdTruncation(text).truncated).toBe(true);
    const decision = routeImageIntake("帮我评估一个JD：", jdIntake({ extractedText: text }));
    expect(decision.route).toBe("clarify_intent");
    expect(decision.clarificationQuestion).toContain("按现有内容评估");
  });
});
