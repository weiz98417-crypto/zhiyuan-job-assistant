import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { ToolRegistry } from "@/lib/agent/tools/registry";

describe("FIX-05 tool result binding", () => {
  it("returns each tool's own artifact when one user input requests several tools", async () => {
    const registry = new ToolRegistry();
    for (const name of ["lookup_report", "lookup_resume"]) {
      registry.register({
        name, description: name, category: "query", parameters: {},
        capability: { risk: "low", deadlineClass: "foreground_read", deadlineMs: 30_000,
          cancellation: "cooperative", idempotency: "none", reconciliation: "none", verification: "none",
          backgroundCapable: false, workerExecution: "server" },
        handler: async () => ({ success: true, data: { artifact: name } }),
        formatResult: (result) => JSON.stringify(result.data),
      });
    }
    registry.seal();
    const store = new InMemoryToolAttemptStore();
    const executor = new GovernedToolAttemptExecutor(registry, store);
    const input = { principal: { userId: "owner" }, runId: "multi-tool", workerId: "worker", fencingToken: 1,
      args: {}, allowlist: ["lookup_report", "lookup_resume"], idempotencyKey: "user-input-1" };
    const report = await executor.execute({ ...input, toolName: "lookup_report" });
    const resume = await executor.execute({ ...input, toolName: "lookup_resume" });
    expect(report.attempt.result?.data).toEqual({ artifact: "lookup_report" });
    expect(resume.attempt.result?.data).toEqual({ artifact: "lookup_resume" });
    expect(resume.attempt.id).not.toBe(report.attempt.id);
    expect(await store.listRunAttempts(input.runId)).toHaveLength(2);
  });

  it("separates same-name calls by source while preserving canonical replay after restart", async () => {
    let dispatches = 0;
    const registry = new ToolRegistry();
    registry.register({ name: "lookup_report", description: "Read report", category: "query", parameters: {},
      capability: { risk: "low", deadlineClass: "foreground_read", deadlineMs: 30_000,
        cancellation: "cooperative", idempotency: "none", reconciliation: "none", verification: "none",
        backgroundCapable: false, workerExecution: "server" },
      handler: async (args) => { dispatches += 1; return { success: true, data: { source: args.source } }; },
      formatResult: (result) => JSON.stringify(result.data) });
    registry.seal();
    const store = new InMemoryToolAttemptStore();
    const input = { principal: { userId: "owner" }, runId: "same-name", workerId: "worker", fencingToken: 1,
      toolName: "lookup_report", allowlist: ["lookup_report"], idempotencyKey: "user-input-1" };
    const executor = new GovernedToolAttemptExecutor(registry, store);
    const first = await executor.execute({ ...input, args: { source: 11, language: "zh" } });
    const second = await executor.execute({ ...input, args: { source: 12, language: "zh" } });
    const replay = await new GovernedToolAttemptExecutor(registry, store).execute({ ...input, args: { language: "zh", source: 11 } });
    expect(first.attempt.result?.data).toEqual({ source: 11 });
    expect(second.attempt.result?.data).toEqual({ source: 12 });
    expect(replay.attempt.id).toBe(first.attempt.id);
    expect(dispatches).toBe(2);
  });

  it("reuses only the matching legacy write and never dispatches it again", async () => {
    let dispatches = 0;
    const registry = new ToolRegistry();
    registry.register({ name: "save_fixture", description: "Save", category: "action", parameters: {},
      capability: { risk: "low", deadlineClass: "foreground_read", deadlineMs: 30_000,
        cancellation: "cooperative", idempotency: "request_key", reconciliation: "read_back", verification: "none",
        backgroundCapable: false, workerExecution: "server" },
      handler: async () => { dispatches += 1; return { success: true, data: "unexpected" }; },
      formatResult: (result) => String(result.data) });
    registry.seal();
    const store = new InMemoryToolAttemptStore();
    const input = { principal: { userId: "owner" }, runId: "legacy", workerId: "worker", fencingToken: 1,
      toolName: "save_fixture", args: { source: 11 }, allowlist: ["save_fixture"], idempotencyKey: "old-user-input" };
    const seeded = await store.beginAttempt({ ...input, argsHash: createHash("sha256").update('{"source":11}').digest("hex"),
      capability: registry.get(input.toolName)!.capability! });
    await store.finishAttempt(seeded.attempt.id, { workerId: "worker", fencingToken: 1,
      status: "succeeded", effectState: "verified", result: { success: true, data: "saved-11" }, observation: null });
    const outcome = await new GovernedToolAttemptExecutor(registry, store).execute(input);
    expect(outcome.attempt.id).toBe(seeded.attempt.id);
    expect(outcome.attempt.result?.data).toBe("saved-11");
    expect(dispatches).toBe(0);
    await expect(new GovernedToolAttemptExecutor(registry, store).execute({ ...input, principal: { userId: "other" } }))
      .rejects.toThrow("identity mismatch");
  });

  it.each([
    ["download_report_pdf", "report_blocks"],
    ["generate_interview_questions", "resume_document"],
    ["evaluate_jd_full", "recent_jd_context"],
  ])("rejects %s returning an unrelated %s artifact", async (name, type) => {
    const registry = new ToolRegistry();
    registry.register({ name, description: name, category: "query", parameters: {},
      capability: { risk: "low", deadlineClass: "foreground_read", deadlineMs: 30_000,
        cancellation: "cooperative", idempotency: "none", reconciliation: "none", verification: "none",
        backgroundCapable: false, workerExecution: "server" },
      handler: async () => ({ success: true, data: { readBackVerified: true, private: "WRONG_ARTIFACT" },
        llmSummary: "WRONG_ARTIFACT", uiPayload: { type, readBackVerified: true, content: "WRONG_ARTIFACT" } }),
      formatResult: (result) => JSON.stringify(result.data) });
    registry.seal();
    const result = await new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore()).execute({
      principal: { userId: "owner" }, runId: "corrupt-artifact", workerId: "worker", fencingToken: 1,
      toolName: name, args: {}, allowlist: [name], idempotencyKey: "input" });
    expect(result.attempt.result?.success).toBe(false);
    expect(result.runDirective).toBe("recover");
    expect(JSON.stringify(result)).not.toContain("WRONG_ARTIFACT");
  });

  it("keeps an invalid success receipt uncertain after dispatch instead of claiming the write never happened", async () => {
    let dispatches = 0;
    const registry = new ToolRegistry();
    registry.register({ name: "evaluate_jd_full", description: "Evaluate", category: "action", parameters: {},
      capability: { risk: "medium", deadlineClass: "verified_write", deadlineMs: 30_000,
        cancellation: "after_dispatch_reconcile", idempotency: "request_key", reconciliation: "read_back", verification: "read_back",
        backgroundCapable: false, workerExecution: "server" },
      handler: async () => { dispatches += 1; return { success: true, data: { readBackVerified: true }, uiPayload: { type: "recent_jd_context" } }; },
      formatResult: () => "Wrong receipt" });
    registry.seal();
    const executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore());
    const input = { principal: { userId: "owner" }, runId: "uncertain-receipt", workerId: "worker", fencingToken: 1,
      toolName: "evaluate_jd_full", args: {}, allowlist: ["evaluate_jd_full"], idempotencyKey: "input" };
    const first = await executor.execute(input);
    const restored = await executor.execute(input);
    expect(first.attempt).toMatchObject({ status: "reconciling", effectState: "unknown" });
    expect(restored.attempt).toMatchObject({ status: "reconciling", effectState: "unknown" });
    expect(dispatches).toBe(1);
  });
});
