import { describe, expect, it } from "vitest";
import { mergeProfileHistory } from "@/lib/profile-history";

const entry = (timestamp: string, event: string, changes: string[]) => ({ timestamp, event, changes });

describe("mergeProfileHistory", () => {
  it("collapses repeated engine summaries instead of appending duplicates", () => {
    const first = entry("2026-12-06T01:00:00.000Z", "画像分析完成", ["识别 0 项可信技能", "竞争力分数 0"]);
    const second = entry("2026-12-06T02:00:00.000Z", "画像分析完成", ["识别 0 项可信技能", "竞争力分数 0"]);
    expect(mergeProfileHistory([first], [second])).toEqual([second]);
  });

  it("keeps distinct events and orders them chronologically by first appearance", () => {
    const analysis = entry("2026-12-06T01:00:00.000Z", "画像分析完成", ["识别 2 项可信技能"]);
    const manual = entry("2026-12-06T03:00:00.000Z", "确认画像技能", ["已确认核心技能：SQL"]);
    expect(mergeProfileHistory([analysis], [manual])).toEqual([analysis, manual]);
  });

  it("ignores malformed history values", () => {
    expect(mergeProfileHistory("not-an-array", [{ event: "x" }, null, entry("t", "e", [])])).toEqual([entry("t", "e", [])]);
  });
});
