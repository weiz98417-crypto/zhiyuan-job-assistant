import { describe, expect, it } from "vitest";
import {
  extractJobDiscoveryConditions,
  formatJobDiscoverySalary,
  normalizeJobDiscoveryCriteria,
} from "@/lib/job-discovery-criteria";

describe("Job discovery title vocabulary", () => {
  it("recognizes 分析师 / 数据分析师 instead of falling back to the whole sentence", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "帮我在杭州找数据分析师，最多 5 个" });

    expect(criteria.titlePositive).toContain("数据分析师");
    expect(criteria.titlePositive).not.toContain("帮我在杭州找数据分析师，最多 5 个");
  });

  it("keeps compound role modifiers like 电商业务分析 / 业务分析师 intact", () => {
    const criteria = normalizeJobDiscoveryCriteria({
      query: "帮我搜杭州的「电商业务分析 / 业务分析师」岗位：薪资不低于 14K 月薪税前、必须全职、排除 996、大小周、外包派遣和纯取数岗位，最多找 10 个岗位。",
    });

    expect(criteria.titlePositive).toEqual(expect.arrayContaining(["电商业务分析", "业务分析师"]));
    expect(criteria.titleNegative).toEqual(["996", "大小周", "外包派遣", "纯取数岗位"]);
  });

  it("keeps keywords empty when no title is recognized, so the card can ask for them", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "帮我看看有没有合适的" });

    expect(criteria.titlePositive).toEqual([]);
  });
});

describe("Job discovery result-count parsing", () => {
  it.each([
    ["先看 3-5 个", 5],
    ["先看 3 个", 3],
    ["最多 4 个岗位", 4],
  ])("extracts maxResults from %s (LF-22)", (text, expected) => {
    expect(extractJobDiscoveryConditions(text).maxResults).toBe(expected);
  });
});

describe("Job discovery salary operators", () => {
  it.each([
    ["月薪22K以上", { min: 22000, max: null }],
    ["至少15K", { min: 15000, max: null }],
    ["不低于 15K", { min: 15000, max: null }],
    ["15-20K", { min: 15000, max: 20000 }],
    ["月薪15-20K", { min: 15000, max: 20000 }],
    ["薪资范围20-30K", { min: 20000, max: 30000 }],
    ["不高于20K", { min: null, max: 20000 }],
  ])("parses %s", (text, expected) => {
    const salary = extractJobDiscoveryConditions(text).salary;

    expect(salary).toMatchObject(expected);
  });

  it("does not silently freeze a bare amount into min = max", () => {
    const salary = extractJobDiscoveryConditions("月薪22K").salary;

    expect(salary).toMatchObject({ min: null, max: null, originalText: "月薪22K" });
    expect(formatJobDiscoverySalary(salary!)).toContain("待确认");
  });

  it("marks 面议 instead of inventing bounds", () => {
    const salary = extractJobDiscoveryConditions("薪资面议").salary;

    expect(salary).toMatchObject({ min: null, max: null, originalText: "面议" });
  });
});

describe("Control sentences are not job criteria", () => {
  it("does not turn a write prohibition into an exclude keyword", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "找杭州的数据运营，不要把条件写入画像" });

    expect(criteria.titleNegative).toEqual([]);
    expect(criteria.titlePositive).toContain("数据运营");
  });

  it("keeps real exclusions", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "找杭州的数据运营，不要外包" });

    expect(criteria.titleNegative).toContain("外包");
  });

  it.each([
    "帮我在杭州找电商数据分析师，先给我确认卡，不要直接扫描",
    "找杭州数据运营，先别扫，等我确认条件",
    "找杭州数据运营，不要现在开始扫描",
  ])("does not turn an operational control into an exclude keyword: %s", (query) => {
    const criteria = normalizeJobDiscoveryCriteria({ query });

    expect(criteria.titleNegative).not.toContain("直接扫描");
    expect(criteria.titleNegative).not.toContain("先给我确认卡");
    expect(criteria.titleNegative).not.toContain("先别扫");
    expect(criteria.titleNegative).not.toContain("不要现在开始扫描");
  });
});

describe("Employment form", () => {
  it.each([
    ["只要正式全职的数据分析师", "full_time"],
    ["找实习岗位", "intern"],
    ["可以接受外包合同工", "contract"],
  ])("reads %s", (text, expected) => {
    expect(extractJobDiscoveryConditions(text).employmentForm).toBe(expected);
  });

  it("carries the form through criteria so the card and scan snapshot see it", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "找杭州全职数据运营" });

    expect(criteria.employmentForm).toBe("full_time");
  });

  it("reads the production sentence with only-consider wording", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "帮我找杭州的数据分析师岗位，月薪22K以上，只考虑正式全职，不要外包，最多3个" });

    expect(criteria.employmentForm).toBe("full_time");
    expect(criteria.titleNegative).toEqual(["外包"]);
    expect(criteria.salary).toMatchObject({ min: 22000, max: null });
    expect(criteria.maxResults).toBe(3);
  });
});
