import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX11_DATABASE_URL;
const databaseName = `fix11_approval_${randomUUID().replaceAll("-", "")}`;
const offerArgs = { company: "FIX11公司", role: "产品经理", monthlySalary: 20, monthsPerYear: 13 };
let admin: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let runtime: import("@/lib/agent/runtime/durable-agent-run").DurableAgentRunService;
let repositories: import("@/lib/data-repositories").DataRepositories;
let created = false;
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  vi.restoreAllMocks();
  try {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
  } finally {
    try { if (created && /^fix11_approval_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
    finally { await admin?.end(); vi.unstubAllEnvs(); vi.doUnmock("@/lib/auth"); }
  }
}

describe.skipIf(!connectionString)("FIX-11 persisted independent write approval", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") throw new Error("FIX-11 requires dedicated PostgreSQL on 45441");
    try {
      admin = new Pool({ connectionString: target.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 3 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      await independent.query("UPDATE memory_runtime_gates SET state='open',reason='synthetic FIX-11 fixture'");
      vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "4"); vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
      vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix11-provider"); vi.stubEnv("ZHIPU_API_KEY", "");
      application = await import("@/lib/postgres");
      runtime = (await import("@/lib/agent/runtime/runtime-factory")).getDurableAgentRuntime();
      repositories = (await import("@/lib/data-repositories")).getDataRepositories();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
        if (!String(url).includes("deepseek.com")) throw new Error("Unexpected external request in FIX-11 fixture");
        const body = JSON.parse(String(options?.body));
        if (!body.stream) return Response.json({ choices: [{ message: { content: JSON.stringify({ primaryTask: "offer_evaluation", confidence: "high" }) } }] });
        const completed = body.messages.some((message: { content: string }) => message.content?.includes("报告编号："));
        const delta = completed ? { content: "报告已经保存并通过读回核验。" }
          : { tool_calls: [{ index: 0, id: "offer-evaluation", function: { name: "evaluate_offer", arguments: JSON.stringify(offerArgs) } }] };
        return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      });
    } catch (error) { await cleanup(); throw error; }
  }, 40_000);
  afterAll(cleanup);

  async function fixture(instruction = "完整评估Offer，写报告之前先展示独立审批，等我确认后再保存") {
    const principal = { userId: `fix11-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX11','active')", [principal.userId]);
    const conversationId = await repositories.sessions.create({ title: "FIX11", messages: [] }, principal.userId);
    const content = instruction + "。Offer：公司：FIX11公司，岗位：产品经理，月薪20K×13。";
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const admitted = admitAgentRun({ conversationId, input: { content }, entryHints: { agentId: "offer" } });
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId, input: { content },
      taskType: admitted.taskType!, agentId: admitted.agentId!, contract: admitted.contract! });
    return { principal, conversationId, run, content };
  }

  async function pollWorker() {
    const { AgentWorker } = await import("@/lib/agent/runtime/agent-worker");
    const { DurableOrchestratorExecutionEngine } = await import("@/lib/agent/runtime/durable-orchestrator-engine");
    const { PostgresRunContextSource } = await import("@/lib/agent/runtime/postgres-run-context-source");
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const worker = new AgentWorker({ runtime, workerId: `fix11-worker-${randomUUID()}`,
      engine: new DurableOrchestratorExecutionEngine({ runtime, contextSource: new PostgresRunContextSource(),
        orchestrate: (input) => agentLoopServer({ systemPrompt: "评估Offer；用户要求先审批的动作必须等待审批卡。", messages: input.messages,
          taskContract: input.taskContract, frozenToolCall: input.frozenToolCall,
          executionContext: { principal: { userId: input.userId }, runId: input.runId, conversationId: input.sessionId,
            requestId: input.requestId, workerId: input.workerId, fencingToken: input.fencingToken,
            allowlist: input.taskContract?.routing?.allowedTools || [] } }),
      }) });
    for (let poll = 0; poll < 20; poll += 1) {
      const result = await worker.runOnce();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("FIX-11 worker did not receive a queued run");
  }

  async function gates(input: Awaited<ReturnType<typeof fixture>>) {
    const { PostgresRunContextSource } = await import("@/lib/agent/runtime/postgres-run-context-source");
    return (await new PostgresRunContextSource().load(input.principal, input.run.id)).gates;
  }

  async function claim(runId: string, workerId: string) {
    for (let poll = 0; poll < 30; poll += 1) {
      const result = await runtime.claimNextRun({ workerId });
      if (result) { expect(result.id).toBe(runId); return result; }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("FIX-11 fixture run was not claimable");
  }

  async function writeCounts(userId: string) {
    const tables = ["offers", "offer_reports", "profiles", "profile_signals", "memory_items", "memory_facts", "memory_episodes", "memory_admission_candidates", "cv_data", "resume_documents", "resume_edit_proposals", "applications", "application_events"];
    const result: Record<string, number> = {};
    for (const table of tables) result[table] = Number((await independent!.query(`SELECT count(*) FROM ${table} WHERE user_id=$1`, [userId])).rows[0].count);
    return result;
  }

  it("keeps all business tables unchanged before approval and creates one readable Offer/report after restart", async () => {
    const input = await fixture();
    const before = await writeCounts(input.principal.userId);
    expect((await pollWorker()).status).toBe("waiting_user");
    const pending = await gates(input);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ status: "pending", toolName: "evaluate_offer", request: { args: offerArgs,
      binding: { ownerUserId: input.principal.userId, runId: input.run.id, schema: "tool-write-approval/v1" } } });
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    await runtime.respondGate(input.principal, pending[0].gateId!, randomUUID(), "approved");
    await runtime.respondGate(input.principal, pending[0].gateId!, randomUUID(), "approved");
    const completed = await pollWorker();
    expect(completed.status, JSON.stringify(await runtime.listEvents(input.principal, input.run.id, 0))).toBe("succeeded");
    const offers = await repositories.offers.list(input.principal.userId);
    const reports = await repositories.offerReports.list(input.principal.userId);
    expect(offers).toHaveLength(1); expect(reports).toHaveLength(1);
    expect(offers[0]).toMatchObject({ company: "FIX11公司", monthly_salary: 20, months_per_year: 13, latest_report_id: reports[0].id });
    expect(reports[0].report_markdown).toContain("260");
    await runtime.respondGate(input.principal, pending[0].gateId!, randomUUID(), "approved");
    expect(await writeCounts(input.principal.userId)).toEqual({ ...before, offers: 1, offer_reports: 1 });
  }, 30_000);

  it("rejects a direct service call with a live Worker but no approval credential", async () => {
    const input = await fixture();
    const claimed = await claim(input.run.id, "direct-service");
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    const before = await writeCounts(input.principal.userId);
    await expect(evaluateOfferForAgent(input.principal, offerArgs, { context: { principal: input.principal,
      runId: input.run.id, workerId: "direct-service", fencingToken: claimed!.fencingToken,
      allowlist: ["evaluate_offer"] } })).rejects.toThrow("审批凭证");
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    await runtime.transitionRun({ runId: input.run.id, workerId: "direct-service", fencingToken: claimed!.fencingToken, nextStatus: "failed" });
  });

  it("cannot erase the server-owned restrictions by omitting Worker and contract fields", async () => {
    const input = await fixture();
    const before = await writeCounts(input.principal.userId);
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    await expect(evaluateOfferForAgent(input.principal, offerArgs, { context: {
      principal: input.principal, runId: input.run.id, allowlist: ["evaluate_offer"],
    } })).rejects.toThrow("授权失败");
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    const claimed = await claim(input.run.id, "retire-missing-worker");
    await runtime.transitionRun({ runId: input.run.id, workerId: "retire-missing-worker", fencingToken: claimed.fencingToken, nextStatus: "failed" });
  });

  it("refuses API attempts to bypass a run with fabricated or missing credentials", async () => {
    const input = await fixture();
    vi.doMock("@/lib/auth", () => ({ getCurrentUser: async () => input.principal }));
    const before = await writeCounts(input.principal.userId);
    const offers = await import("@/app/api/offers/route");
    const reports = await import("@/app/api/offer-reports/route");
    const persist = await import("@/app/api/agent/persist-eval/route");
    for (const credential of [{}, { writeAuthorization: { scopeHash: "fabricated", approved: true } }]) {
      const response = await offers.POST(new Request("http://fixture/api/offers", { method: "POST",
        body: JSON.stringify({ runId: input.run.id, company: "甲", role: "PM", ...credential }) }));
      expect(response.status).toBe(403);
      const report = await reports.POST(new Request("http://fixture/api/offer-reports", { method: "POST",
        body: JSON.stringify({ runId: input.run.id, report_markdown: "unapproved", ...credential }) }));
      expect(report.status).toBe(403);
      const evaluation = await persist.POST(new Request("http://fixture/api/agent/persist-eval", { method: "POST",
        body: JSON.stringify({ runId: input.run.id, company: "甲", role: "PM", overallScore: 3, ...credential }) }));
      expect(evaluation.status).toBe(403);
    }
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    const claimed = await claim(input.run.id, "retire-api-fixture");
    await runtime.transitionRun({ runId: input.run.id, workerId: "retire-api-fixture", fencingToken: claimed!.fencingToken, nextStatus: "failed" });
  });

  async function approvedExecution() {
    const input = await fixture();
    const workerId = "approved-" + randomUUID();
    const claimed = await claim(input.run.id, workerId);
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const pending = await executeGovernedRuntimeTool({ principal: input.principal, runId: input.run.id, workerId,
      fencingToken: claimed!.fencingToken, toolName: "evaluate_offer", args: offerArgs, allowlist: ["evaluate_offer"],
      taskContract: input.run.contract as import("@/lib/agent/task-contract").AgentTaskContract, requestId: "one-offer" });
    const gate = pending.attempt.result!.uiPayload!;
    await runtime.respondGate(input.principal, String(gate.gateId), randomUUID(), "approved");
    const resumed = await claim(input.run.id, workerId);
    const { PostgresToolAttemptStore } = await import("@/lib/agent/runtime/postgres-tool-attempt-store");
    const attempts = new PostgresToolAttemptStore();
    await attempts.markAttemptRunning(pending.attempt.id, { workerId, fencingToken: resumed!.fencingToken, effectState: "unknown" });
    const context: import("@/lib/agent/tools/types").ToolExecutionContext = { principal: input.principal, runId: input.run.id,
      workerId, fencingToken: resumed!.fencingToken, allowlist: ["evaluate_offer"], requestId: pending.attempt.idempotencyKey,
      writeAuthorization: { scopeHash: String(gate.scopeHash), risk: String(gate.risk), toolName: "evaluate_offer",
        argsHash: pending.attempt.argsHash, attemptId: pending.attempt.id, idempotencyKey: pending.attempt.idempotencyKey } };
    return { ...input, context, gate, attempts, attempt: pending.attempt };
  }

  it.each(["parameters", "owner", "worker", "attempt", "source", "expired"])("rejects changed %s before any target or derived write", async (change) => {
    const input = await approvedExecution();
    const before = await writeCounts(input.principal.userId);
    let context = input.context;
    let args = { ...offerArgs };
    if (change === "parameters") args = { ...args, monthlySalary: 35 };
    if (change === "owner") context = { ...context, principal: { userId: "other-owner" } };
    if (change === "worker") context = { ...context, fencingToken: context.fencingToken! - 1 };
    if (change === "attempt") context = { ...context, writeAuthorization: { ...context.writeAuthorization!, attemptId: "other-attempt" } };
    if (change === "source") await runtime.saveCheckpoint({ runId: input.run.id, workerId: input.context.workerId!,
      fencingToken: input.context.fencingToken!, boundary: "source-rebound", context: { attachmentMaterial: { sourceHash: "changed-source" } },
      plan: {}, budgets: {}, factRefs: [] });
    if (change === "expired") await independent!.query("UPDATE agent_run_gates SET request_json=jsonb_set(request_json,'{expiresAt}','\"2000-01-01T00:00:00.000Z\"') WHERE id=$1", [input.gate.gateId]);
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    await expect(evaluateOfferForAgent(input.principal, args, { context })).rejects.toThrow("授权失败");
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    await runtime.transitionRun({ runId: input.run.id, workerId: input.context.workerId!, fencingToken: input.context.fencingToken!, nextStatus: "failed" });
  });

  it("rejects a consumed approval credential rather than dispatching its service twice", async () => {
    const input = await approvedExecution();
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    const report = await evaluateOfferForAgent(input.principal, offerArgs, { context: input.context });
    expect(report).toMatchObject({ readBackVerified: true, offerReadBackVerified: true });
    await input.attempts.finishAttempt(input.attempt.id, { workerId: input.context.workerId!, fencingToken: input.context.fencingToken!,
      status: "succeeded", effectState: "verified", result: { success: true, data: report }, observation: null });
    const before = await writeCounts(input.principal.userId);
    await expect(evaluateOfferForAgent(input.principal, offerArgs, { context: input.context })).rejects.toThrow("精确操作");
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    await runtime.transitionRun({ runId: input.run.id, workerId: input.context.workerId!, fencingToken: input.context.fencingToken!, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: input.run.id, workerId: input.context.workerId!, fencingToken: input.context.fencingToken!, nextStatus: "succeeded" });
  });

  it("reads back a committed Offer/report after result loss instead of repeating the write", async () => {
    const input = await approvedExecution();
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    const saved = await evaluateOfferForAgent(input.principal, offerArgs, { context: input.context });
    await input.attempts.finishAttempt(input.attempt.id, { workerId: input.context.workerId!, fencingToken: input.context.fencingToken!,
      status: "reconciling", effectState: "unknown", result: { success: false, data: null, errorCategory: "transient",
        error: "synthetic result lost after database commit", rawData: { dispatchState: "unknown" } }, observation: null });
    const before = await writeCounts(input.principal.userId);
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const reconciled = await executeGovernedRuntimeTool({ principal: input.principal, runId: input.run.id,
      workerId: input.context.workerId!, fencingToken: input.context.fencingToken!, toolName: "evaluate_offer", args: offerArgs,
      requestId: "one-offer", allowlist: ["evaluate_offer"], taskContract: input.run.contract as import("@/lib/agent/task-contract").AgentTaskContract });
    expect(reconciled.attempt).toMatchObject({ status: "succeeded", effectState: "verified", result: { success: true,
      data: { id: saved.id, offerId: saved.offerId, readBackVerified: true } } });
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    await runtime.transitionRun({ runId: input.run.id, workerId: input.context.workerId!, fencingToken: input.context.fencingToken!, nextStatus: "failed" });
  });

  it("keeps an explicit denial durable across restart and refuses cross-owner approval", async () => {
    const input = await fixture();
    const before = await writeCounts(input.principal.userId);
    expect((await pollWorker()).status).toBe("waiting_user");
    const gate = (await gates(input))[0];
    await expect(runtime.respondGate({ userId: "other-owner" }, gate.gateId!, randomUUID(), "approved")).rejects.toThrow();
    await runtime.respondGate(input.principal, gate.gateId!, randomUUID(), "denied");
    const result = await pollWorker();
    expect(result.status).not.toBe("succeeded");
    expect(await writeCounts(input.principal.userId)).toEqual(before);
    expect((await runtime.respondGate(input.principal, gate.gateId!, randomUUID(), "approved")).status).toBe("denied");
  }, 30_000);
});
