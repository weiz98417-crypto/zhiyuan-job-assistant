import { describe, expect, it } from "vitest";
import { extractStartDateFromOfferText, offerTextMatchesOffer, sanitizeOfferBenefits } from "@/lib/offer-benefits";

describe("offer benefits and start date", () => {
  it("keeps a short benefits paragraph and drops a JD body", () => {
    expect(sanitizeOfferBenefits("HR 明确：正编直签；双休写入合同；2027-01-10 入职不变。")).toContain("正编直签");
    expect(sanitizeOfferBenefits("岗位职责：\n1、梳理AI产品需求\n2、负责体验设计")).toBe("");
    expect(sanitizeOfferBenefits("更多相似职位 >\n今日回复10+次\n职位详情")).toBe("");
    expect(sanitizeOfferBenefits("x".repeat(501))).toBe("");
  });

  it("extracts only explicit start dates", () => {
    expect(extractStartDateFromOfferText("2027-01-05 入职")).toBe("2027-01-05");
    expect(extractStartDateFromOfferText("2027年1月10日到岗")).toBe("2027-01-10");
    expect(extractStartDateFromOfferText("2027/1/5 报到")).toBe("2027-01-05");
    expect(extractStartDateFromOfferText("预计 2027 年 1 月 10 日入职")).toBe("2027-01-10");
    expect(extractStartDateFromOfferText("1月10日入职")).toBe("");
    expect(extractStartDateFromOfferText("2027 年 1 月 10 日")).toBe("");
    expect(extractStartDateFromOfferText("月薪 20-40K，15 薪")).toBe("");
  });

  it("recognizes whether text belongs to the same offer", () => {
    expect(offerTextMatchesOffer("字节跳动 AI产品经理-豆包 岗位职责", "杭州星澜网络科技有限公司", "电商数据分析师")).toBe(false);
    expect(offerTextMatchesOffer("星澜网络科技 电商数据分析师 22K×14", "杭州星澜网络科技有限公司", "电商数据分析师")).toBe(true);
    expect(offerTextMatchesOffer("月薪涨到 24K", "杭州星澜网络科技有限公司", "电商数据分析师")).toBe(false);
  });
});
