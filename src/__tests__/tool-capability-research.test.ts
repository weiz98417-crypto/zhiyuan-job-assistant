import { describe, expect, it } from "vitest";
import { deriveToolCapability } from "@/lib/agent/tools/tool-capability";
import { getToolGovernance } from "@/lib/agent/tool-governance";

describe("research delegation capability", () => {
  it("allows the parent tool attempt to outlive the 60s child and 75s parent wait", () => {
    const capability = deriveToolCapability("delegate_research", getToolGovernance("delegate_research"));
    expect(capability?.deadlineMs).toBeGreaterThanOrEqual(90_000);
  });

  it("keeps ordinary foreground reads at the shorter budget", () => {
    const capability = deriveToolCapability("get_profile", getToolGovernance("get_profile"));
    expect(capability?.deadlineMs).toBe(30_000);
  });
});
