import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("failure observability gate", () => {
  it("rejects silent catches and empty-string fallbacks in critical paths", () => {
    expect(() => execFileSync(process.execPath, ["scripts/check-failure-observability.mjs"], {
      cwd: process.cwd(),
      stdio: "pipe",
    })).not.toThrow();
  });
});
