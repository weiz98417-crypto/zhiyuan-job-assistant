import { describe, expect, it } from "vitest";
import { buildCvHtml } from "@/lib/server/cv-pdf-html";
import { localDateStamp } from "@/lib/date-time";

describe("user-facing file output", () => {
  it("renders Chinese section labels and no English placeholder name", () => {
    const html = buildCvHtml({
      sections: [{ id: "summary", title: "个人简介", content: "六年电商数据分析经验。" }],
      profile: {},
    });
    expect(html).not.toContain("Your Name");
    expect(html).not.toContain("Professional Summary");
    expect(html).toContain("个人简介");
    expect(html).toContain("候选人");
  });

  it("formats export dates in local calendar time, not UTC", () => {
    const lateEvening = new Date(2026, 11, 31, 23, 30);
    expect(localDateStamp(lateEvening)).toBe("2026-12-31");
  });
});
