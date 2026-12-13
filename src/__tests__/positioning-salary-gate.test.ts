import { describe, expect, it } from "vitest";
import { salaryNumbersInK } from "@/lib/server/profile-fact-service";

// 回归：事实写“最低月薪 14000”，定位写“14K”时，事实门曾判成“未经事实支持的薪资数字”。
describe("positioning salary normalization", () => {
  it("treats 14K, 14 千 and 14000 as the same salary", () => {
    for (const text of ["14K", "14k", "14 千", "月薪 14000"]) {
      expect(salaryNumbersInK(text)).toContain(14);
    }
  });

  it("converts 万 and ignores unrelated small numbers", () => {
    expect(salaryNumbersInK("年包 30 万")).toContain(300);
    expect(salaryNumbersInK("6 年经验")).toEqual([]);
  });
});
