import { describe, expect, it } from "vitest";
import { applyEmploymentFormFilter, inferEmploymentForm } from "../../lib/scan/employment-form-filter.mjs";

const jobs = [
  { title: "数据分析师（全职）" },
  { title: "数据分析实习生" },
  { title: "数据标注（劳务派遣）" },
  { title: "数据运营（外包驻场）" },
  { title: "数据分析师" },
];

describe("employment form filter", () => {
  it("is off by default even when criteria carry a form", () => {
    expect(applyEmploymentFormFilter(jobs, "full_time")).toHaveLength(5);
  });

  it("keeps unknown jobs and drops explicit other forms when enabled", () => {
    expect(applyEmploymentFormFilter(jobs, "full_time", { enabled: true }).map((job) => job.title)).toEqual([
      "数据分析师（全职）",
      "数据分析师",
    ]);
    expect(applyEmploymentFormFilter(jobs, "intern", { enabled: true }).map((job) => job.title)).toEqual([
      "数据分析实习生",
      "数据分析师",
    ]);
  });

  it("does not filter unknown or unrestricted forms", () => {
    expect(applyEmploymentFormFilter(jobs, "unknown", { enabled: true })).toHaveLength(5);
    expect(applyEmploymentFormFilter(jobs, null, { enabled: true })).toHaveLength(5);
  });

  it("infers explicit declarations from title and snippet", () => {
    expect(inferEmploymentForm({ title: "数据分析师（全职）" })).toBe("full_time");
    expect(inferEmploymentForm({ title: "后端开发", jd_snippet: "本岗位为劳务派遣" })).toBe("dispatch");
    expect(inferEmploymentForm({ title: "数据分析师" })).toBeNull();
  });
});
