import { describe, expect, it } from "vitest";
import {
  DEFAULT_FALLBACK_TIMEOUT_MS,
  fallbackTimeoutMessage,
  isFallbackTimeoutError,
  resolveFallbackTimeoutMs,
} from "../../lib/scan/fallback-timeout.mjs";

describe("scan fallback timeout", () => {
  it("defaults to 120s and accepts an override", () => {
    expect(DEFAULT_FALLBACK_TIMEOUT_MS).toBe(120_000);
    expect(resolveFallbackTimeoutMs({})).toBe(120_000);
    expect(resolveFallbackTimeoutMs({ SCAN_FALLBACK_TIMEOUT_MS: "45000" })).toBe(45_000);
    expect(resolveFallbackTimeoutMs({ SCAN_FALLBACK_TIMEOUT_MS: "nope" })).toBe(120_000);
  });

  it("states the fallback was incomplete instead of reporting a platform source failure", () => {
    const message = fallbackTimeoutMessage(120_000);
    expect(message).toContain("平台补扫未完成");
    expect(message).toContain("手动补充");
    expect(isFallbackTimeoutError(new Error("来源超时（120000ms）"))).toBe(true);
    expect(isFallbackTimeoutError(new Error("captcha"))).toBe(false);
  });
});
