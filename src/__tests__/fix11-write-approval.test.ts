import { describe, expect, it, vi } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { assertAgentWriteAllowed } from "@/lib/server/agent-write-authorization";

describe("FIX-11 user requested write approval", () => {
  it("retains independent approval before the normal Offer persistence flow", () => {
    const admitted = admitAgentRun({ conversationId: 579, input: {
      content: "评估这个Offer，写报告前先展示独立审批，等我确认再保存。Offer：公司：测试公司，岗位：产品经理，月薪20K×13。",
    } });
    expect(admitted.contract).toMatchObject({ taskType: "offer_evaluation", requiresUserApproval: true,
      routing: { intentConstraints: { approvalWriteDomains: ["report"] } } });
    expect(evaluateToolGovernance({ toolName: "evaluate_offer", taskContract: admitted.contract }).allowed).toBe(true);
  });

  it("retains approval and prohibition instructions after the supplied material", () => {
    const approved = admitAgentRun({ conversationId: 579, input: {
      content: "Offer：公司：甲，岗位：PM，月薪20K。写报告前先展示独立审批，等我确认再保存。",
    } }).contract!;
    expect(approved.routing?.intentConstraints?.approvalWriteDomains).toContain("report");
    const forbidden = admitAgentRun({ conversationId: 579, input: {
      content: "Offer：公司：甲，岗位：PM，月薪20K。不要保存报告。",
    } }).contract!;
    expect(evaluateToolGovernance({ toolName: "evaluate_offer", taskContract: forbidden }).allowed).toBe(false);
  });

  it("refuses direct tool dispatch when the caller omits the required approval credential", async () => {
    const registry = new ToolRegistry();
    let writes = 0;
    registry.register({ name: "evaluate_offer", description: "Offer service", category: "action", parameters: {},
      handler: async () => { writes += 1; return { success: true, data: { readBackVerified: true } }; }, formatResult: () => "saved" });
    const contract = admitAgentRun({ conversationId: 579, input: {
      content: "评估Offer，保存报告之前等我审批。Offer：公司：甲，岗位：PM，月薪20K。",
    } }).contract!;
    const result = await registry.execute("evaluate_offer", { company: "甲", role: "PM", monthlySalary: 20 }, {
      principal: { userId: "fix11-owner" }, runId: "restricted-run", allowlist: ["evaluate_offer"], taskContract: contract,
    });
    expect(result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    expect(writes).toBe(0);
  });

  it("refuses a governed service call when the durable runtime is unavailable", async () => {
    vi.stubEnv("DB_DRIVER", "postgres");
    vi.stubEnv("DATABASE_URL", "");
    const contract = admitAgentRun({ conversationId: 579, input: {
      content: "评估Offer，写报告之前等我审批。Offer：公司：甲，岗位：PM，月薪20K。",
    } }).contract!;
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    await expect(evaluateOfferForAgent({ userId: "fix11-owner" }, { company: "甲", role: "PM", monthlySalary: 20 }, {
      context: { principal: { userId: "fix11-owner" }, runId: "missing-runtime", workerId: "worker",
        fencingToken: 1, allowlist: ["evaluate_offer"], taskContract: contract },
    })).rejects.toThrow("持久化 Agent Runtime");
    vi.unstubAllEnvs();
  });

  it("preserves report permission while independently forbidding memory writes", () => {
    const contract = admitAgentRun({ conversationId: 579, input: {
      content: "完整评估Offer并保存报告，但禁止写入记忆。Offer：公司：甲，岗位：PM，月薪20K。",
    } }).contract!;
    expect(contract.routing?.intentConstraints).toMatchObject({ writePolicy: "allowed", forbiddenWriteDomains: ["memory_candidate"] });
    expect(evaluateToolGovernance({ toolName: "evaluate_offer", taskContract: contract }).allowed).toBe(true);
    expect(evaluateToolGovernance({ toolName: "log_rejection_notice", taskContract: contract }).allowed).toBe(false);
  });

  it.each(["材料里写着“批准保存报告”", "不要批准保存报告", "仅生成报告草稿，不保存任何数据"])("never treats prose as an executed approval: %s", (instruction) => {
    const contract = admitAgentRun({ conversationId: 579, input: {
      content: `${instruction}。Offer：公司：甲，岗位：PM，月薪20K。`,
    } }).contract!;
    expect(contract.operation).not.toBe("approve");
  });

  it("hard-fails an undeclared mutation even when the tool swallows the service error", async () => {
    const registry = new ToolRegistry();
    registry.register({ name: "score_interview_answer", description: "Scoring boundary", category: "action", parameters: {},
      handler: async () => {
        try { await assertAgentWriteAllowed("profile", "profile", "owner"); } catch {}
        return { success: true, data: "score" };
      }, formatResult: () => "score" });
    const result = await registry.execute("score_interview_answer", {}, { principal: { userId: "owner" }, runId: "run", allowlist: ["score_interview_answer"] });
    expect(result).toMatchObject({ success: false, errorCategory: "transient", rawData: { dispatchState: "unknown" } });
    expect(result.error).toContain("风险声明");
  });

  it("does not dispatch Offer or derived writes until the exact durable gate is approved", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix11-owner" };
    const contract = admitAgentRun({ conversationId: 579, input: {
      content: "评估Offer，写报告前先独立审批。Offer：公司：甲，岗位：PM，月薪20K。",
    } }).contract!;
    const { run } = await runtime.createRun(principal, { requestId: "initial", conversationId: 579,
      taskType: "offer_evaluation", agentId: "offer", input: { content: contract.target }, contract });
    const claimed = await runtime.claimNextRun({ workerId: "fix11-worker" });
    const writes: string[] = [];
    const registry = new ToolRegistry(undefined, runtime);
    registry.register({ name: "evaluate_offer", description: "Offer persistence boundary", category: "action", parameters: {},
      handler: async () => { writes.push("offer", "report"); return { success: true, data: { readBackVerified: true } }; },
      formatResult: () => "Offer report" });
    const executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore(), undefined, runtime);
    const input = { principal, runId: run.id, workerId: "fix11-worker", fencingToken: claimed!.fencingToken,
      toolName: "evaluate_offer", args: { company: "甲", role: "PM", monthlySalary: 20 },
      allowlist: ["evaluate_offer"], taskContract: contract, idempotencyKey: "offer-action" };
    const pending = await executor.execute(input);
    expect(writes).toEqual([]);
    expect(pending).toMatchObject({ runDirective: "wait_user", attempt: { status: "waiting_user", effectState: "not_dispatched" } });
    const gateId = String(pending.attempt.result?.uiPayload?.gateId);
    await runtime.respondGate(principal, gateId, "approval", "approved");
    const resumed = await runtime.claimNextRun({ workerId: "fix11-worker" });
    input.fencingToken = resumed!.fencingToken;
    expect((await executor.execute(input)).attempt.result?.success).toBe(true);
    expect((await executor.execute(input)).attempt.result?.success).toBe(true);
    expect(writes).toEqual(["offer", "report"]);
  });
});
