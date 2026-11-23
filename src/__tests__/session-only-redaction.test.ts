import { describe, expect, it } from "vitest";
import { redactSessionOnlyProfileText } from "@/lib/agent/session-only-redaction";

describe("session-only profile redaction", () => {
  it("removes age, financial buffer and learning-time values from stored quotes", () => {
    const quote = "我叫林澄，26岁。我有3 个月经济缓冲，每周 8 小时学习安排，担心 27 岁转行太晚。";
    const redacted = redactSessionOnlyProfileText(quote);
    expect(redacted).not.toContain("26岁");
    expect(redacted).not.toContain("3 个月");
    expect(redacted).not.toContain("每周 8");
    expect(redacted).toContain("我叫林澄");
  });

  it("keeps ordinary evidence text unchanged", () => {
    const quote = "2022年7月到2026年8月在禾木服务公司做运营支持专员，做过 SQL 和 Excel 周报。";
    expect(redactSessionOnlyProfileText(quote)).toBe(quote);
  });
});
