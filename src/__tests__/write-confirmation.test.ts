import { describe, expect, it } from "vitest";
import { isAffirmativeUserConfirmation } from "@/lib/server/write-confirmation-service";

describe("F2-08 user confirmation utterances", () => {
  it("accepts explicit confirmations", () => {
    for (const text of [
      "确认，按 12-13 10:00 保存",
      "对，第 2 轮就是 2026-12-13",
      "是的，就这么记",
      "可以，按这个时间写",
      "没问题，保存吧",
      "OK，记上",
    ]) {
      expect(isAffirmativeUserConfirmation(text), text).toBe(true);
    }
  });

  it("rejects refusals and ambiguous messages", () => {
    for (const text of [
      "先不保存，我再看看",
      "不要写，时间不对",
      "算了，取消",
      "不对，应该是 12-14",
      "再想想",
      "",
    ]) {
      expect(isAffirmativeUserConfirmation(text), text).toBe(false);
    }
  });
});
