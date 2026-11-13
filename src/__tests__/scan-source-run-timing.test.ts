import { describe, expect, it } from "vitest";
import { withSourceRunTiming } from "../../lib/scan/worker-store.mjs";

describe("票33 F11 扫描来源运行耗时", () => {
  it("有 startedAt 时落库开始时间并计算 durationMs（非零耗时）", () => {
    const now = Date.parse("2026-11-13T06:00:20.000Z");
    const timing = withSourceRunTiming({ startedAt: "2026-11-13T06:00:00.000Z", metrics: { companies: ["字节"] } }, now);
    expect(timing.startedAt).toBe("2026-11-13T06:00:00.000Z");
    expect(timing.metrics.durationMs).toBe(20000);
    expect(timing.metrics.companies).toEqual(["字节"]);
  });

  it("对照：没有 startedAt（如 skipped 来源）不伪造耗时", () => {
    const timing = withSourceRunTiming({ attempted: 0, status: "skipped" }, Date.now());
    expect(timing.startedAt).toBeNull();
    expect(timing.metrics.durationMs).toBeUndefined();
  });

  it("非法 startedAt 不产生时间戳，耗时不为负", () => {
    expect(withSourceRunTiming({ startedAt: "not-a-date" }, Date.now()).startedAt).toBeNull();
    const now = Date.parse("2026-11-13T06:00:00.000Z");
    expect(withSourceRunTiming({ startedAt: "2026-11-13T06:00:20.000Z" }, now).metrics.durationMs).toBe(0);
  });
});
