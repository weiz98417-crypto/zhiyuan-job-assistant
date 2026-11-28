import { describe, expect, it } from "vitest";
import { extractSalaryFromJD } from "@/lib/server/salary-extraction";

describe("JD salary extraction regression", () => {
  it("preserves the 35K–50K range and 14-month pay", () => {
    expect(extractSalaryFromJD("岗位职责：负责产品规划。任职要求：三年经验。薪资：月薪35K–50K·14薪。")).toMatchObject({
      minMonthly: 35_000, maxMonthly: 50_000, bonusMonths: 14,
    });
  });

  it("preserves the 30K–60K range", () => {
    expect(extractSalaryFromJD("岗位职责：负责产品规划。任职要求：三年经验。薪资：月薪30K–60K。")).toMatchObject({
      minMonthly: 30_000, maxMonthly: 60_000, bonusMonths: null,
    });
  });

  it("keeps unknown salary unknown instead of inventing a range", () => {
    expect(extractSalaryFromJD("岗位职责：负责产品规划。任职要求：三年经验。薪资面议。")).toMatchObject({
      minMonthly: null, maxMonthly: null, negotiable: true,
    });
  });
});
