import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";

describe("lifecycle profile guidance tool governance", () => {
  it.each([undefined, "start", "answer", "stage_prompt"])("delivers %s guidance without inventing a write verification receipt", async (action) => {
    const registry = new ToolRegistry();
    registry.register({
      name: "mine_profile", description: "Guide career positioning", category: "action", parameters: {},
      handler: async () => ({ success: true, data: { done: false, stage: 0, prompt: "你最希望从这次探索中得到什么？" } }),
      formatResult: (result) => JSON.stringify(result.data),
    });
    registry.seal();
    const executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore());
    const outcome = await executor.execute({
      principal: { userId: "lifecycle-guidance-owner" }, runId: "lifecycle-guidance-run", workerId: "worker", fencingToken: 1,
      toolName: "mine_profile", args: action === undefined ? {} : { action }, allowlist: ["mine_profile"],
      taskContract: createAgentTaskContract({ taskType: "career_positioning_guidance", target: "从零探索方向，不保存画像" }),
    });
    expect(outcome.attempt.result).toMatchObject({
      success: true, data: { done: false, stage: 0, prompt: "你最希望从这次探索中得到什么？" },
    });
    expect(outcome.attempt.result?.data).not.toHaveProperty("readBackVerified");
    expect(outcome.attempt.result?.verifiedAction).toBeUndefined();
    expect(outcome.attempt.capability).toMatchObject({
      risk: "low", cancellation: "cooperative", reconciliation: "none", verification: "none",
    });
    expect(outcome.attempt.effectState).toBe("not_executed");
    expect(outcome.runDirective).toBe("continue");
  });

  it.each(["complete", "reset"])("still rejects %s success without independent read-back evidence", async (action) => {
    const registry = new ToolRegistry();
    registry.register({
      name: "mine_profile", description: "Write a confirmed profile", category: "action", parameters: {},
      handler: async () => ({ success: true, data: { done: action === "complete", reset: action === "reset" } }),
      formatResult: (result) => JSON.stringify(result.data),
    });
    registry.seal();
    expect(await registry.execute("mine_profile", { action })).toMatchObject({
      success: false, errorCategory: "permanent", uiPayload: { gatedByReadBack: true, readBackVerified: false },
    });
  });

  it.each(["complete", "reset"])("does not dispatch %s when the conversation only permits guidance", async (action) => {
    const handler = vi.fn(async () => ({ success: true, data: { readBackVerified: true } }));
    const registry = new ToolRegistry();
    registry.register({ name: "mine_profile", description: "Guide or save profile", category: "action", parameters: {},
      handler, formatResult: (result) => JSON.stringify(result.data) });
    const result = await registry.execute("mine_profile", { action }, {
      principal: { userId: "lifecycle-guidance-owner" }, runId: "lifecycle-guidance-run", allowlist: ["mine_profile"],
      taskContract: createAgentTaskContract({ taskType: "career_positioning_guidance", target: "只讨论，不保存" }),
    });
    expect(result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps simultaneous guidance and write capability plans isolated", async () => {
    const registry = new ToolRegistry();
    registry.register({ name: "mine_profile", description: "Guide or save profile", category: "action", parameters: {},
      handler: async () => ({ success: true, data: null }), formatResult: () => "" });
    const guidePlan = registry.get("mine_profile", { action: "start" });
    const writePlan = registry.get("mine_profile", { action: "complete" });
    expect(guidePlan?.capability).toMatchObject({ risk: "low", verification: "none", reconciliation: "none" });
    expect(writePlan?.capability).toMatchObject({ risk: "high", verification: "read_back", reconciliation: "manual" });
    expect(registry.get("mine_profile")?.capability).toEqual(writePlan?.capability);
    expect(registry.get("mine_profile", { action: "reset" })?.capability).toEqual(writePlan?.capability);
    expect(registry.get("mine_profile", { action: "unexpected" })?.capability).toEqual(writePlan?.capability);
  });

  it("preserves the declared capability of an externally registered write tool", () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "external_profile_write", description: "External guarded write", category: "action", parameters: {},
      governance: { name: "external_profile_write", effect: "high_risk_write", allowedTaskTypes: ["profile_update"],
        agentAllowlist: ["profile"], requiresUserConfirmation: true, requiresReadBack: true,
        successContract: "Approved and verified write", userVisibleNameZh: "外部写入", conflictPriority: 50 },
      capability: { risk: "critical", deadlineClass: "verified_write", deadlineMs: 90_000,
        cancellation: "after_dispatch_reconcile", idempotency: "request_key", reconciliation: "manual",
        verification: "verified_action", backgroundCapable: false, workerExecution: "server" },
      handler: async () => ({ success: true, data: null }), formatResult: () => "",
    });
    expect(registry.get("external_profile_write", { action: "start" })?.capability)
      .toEqual(registry.get("external_profile_write")?.capability);
  });
});
