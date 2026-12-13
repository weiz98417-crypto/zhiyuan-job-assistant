import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { buildApplicationOfferFollowupPrompt } from "@/lib/agent/offer-handoff";
import { admitAgentRun, buildContractForTask } from "@/lib/agent/run-admission";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";
import { PostgresToolAttemptStore } from "@/lib/agent/runtime/postgres-tool-attempt-store";
import { GovernedToolAttemptExecutor } from "@/lib/agent/runtime/governed-tool-attempt";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { getDataRepositories } from "@/lib/data-repositories";
import { registry } from "@/lib/agent/tools";
import { readUserRunEventBatch } from "@/lib/agent/runtime/run-event-projection";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { ResearchDelegationService, type ResearchDelegationContract } from "@/lib/agent/runtime/research-delegation";
import type { GovernedRuntimeToolInput } from "@/lib/agent/runtime/governed-tool-runtime";

const governed = vi.hoisted(() => ({ runtime: null as DurableAgentRunService | null, executor: null as GovernedToolAttemptExecutor | null }));
vi.mock("@/lib/agent/runtime/runtime-factory", () => ({ getDurableAgentRuntime: () => governed.runtime, isDurableAgentRuntimeAvailable: () => true }));
vi.mock("@/lib/agent/runtime/governed-tool-runtime", () => ({ executeGovernedRuntimeTool: (input: GovernedRuntimeToolInput) =>
  governed.executor!.execute({ ...input, idempotencyKey: input.requestId }) }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ ...principal, role: "member" }) }));

let fixture: PostgresFixture;
const principal = { userId: "fix24-" + randomUUID() };
const foreign = principal.userId + "-foreign";
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX24','active'),($2,$2,'synthetic','FOREIGN','active')", [principal.userId, foreign]);
  governed.runtime = new DurableAgentRunService(new PostgresAgentRunStore());
  governed.executor = new GovernedToolAttemptExecutor(registry, new PostgresToolAttemptStore(), undefined, governed.runtime);
  vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix24-provider");
  vi.stubEnv("ZHIPU_API_KEY", "");
  vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
}, 40_000);
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  if (fixture) await fixture.database.query("DELETE FROM agent_runs WHERE user_id=ANY($1::text[])", [[principal.userId, foreign]]);
});
afterAll(async () => { await fixture?.close(); vi.unstubAllEnvs(); });

describe("FIX-24 selected application through real PostgreSQL Worker and model request", () => {
  it.each(["negotiate", "ask_hr"] as const)("reads exact sources before %s, persists output and performs no business writes", async (intent) => {
    const suffix = randomUUID();
    const app = (await fixture.database.query("INSERT INTO applications(user_id,num,company,role,status,notes) VALUES($1,$2,$3,'数据产品经理','offer','目标33K；HR表示签字费可讨论') RETURNING id", [principal.userId, intent === "negotiate" ? 101 : 102, "FIX24 " + suffix])).rows[0];
    const offer = (await fixture.database.query("INSERT INTO offers(user_id,company,role,application_id,monthly_salary,months_per_year,location) VALUES($1,$2,'数据产品经理',$3,30,14,'杭州') RETURNING id", [principal.userId, "FIX24 " + suffix, app.id])).rows[0];
    const report = (await fixture.database.query("INSERT INTO offer_reports(user_id,offer_id,summary,negotiation_levers_json,hr_questions_json,missing_info_json) VALUES($1,$2,'月薪30K，14薪；公积金未知','[\"可讨论签字费\"]','[\"请确认公积金缴纳基数与比例\"]','[\"公积金比例未知\"]') RETURNING id", [principal.userId, offer.id])).rows[0];
    await fixture.database.query("UPDATE offers SET latest_report_id=$2 WHERE id=$1", [offer.id, report.id]);
    const unrelated = await fixture.database.query("INSERT INTO offers(user_id,company,role,monthly_salary) VALUES($1,'UNRELATED PRIVATE OFFER',$3,999),($2,'FOREIGN PRIVATE OFFER',$3,888)", [principal.userId, foreign, suffix]);
    expect(unrelated.rowCount).toBe(2);
    const before = await businessSnapshot();
    const content = buildApplicationOfferFollowupPrompt(Number(app.id), intent);
    const admission = admitAgentRun({ conversationId: null, input: { content } });
    expect(admission.taskType).toBe("offer_evaluation");
    const sessionId = await getDataRepositories().sessions.create({ title: "FIX24 " + intent, messages: [] }, principal.userId);
    const created = await governed.runtime!.createRun(principal, { requestId: randomUUID(), conversationId: sessionId,
      input: { content }, taskType: "offer_evaluation", agentId: "offer", contract: admission.contract! });
    const requests: Array<{ messages: Array<{ role: string; content: string }>; tools?: unknown[] }> = [];
    const response = intent === "negotiate"
      ? "针对数据产品经理：以30K×14薪为当前条件，先沟通33K目标；HR已表示签字费可讨论，可作为备选。措辞：我认可岗位，希望讨论33K或签字费，公积金比例请书面确认。"
      : "已知月薪30K、14薪和杭州；无需重复询问。优先问：公积金缴纳基数与比例是多少？签字费可讨论的具体金额和书面条件是什么？";
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: response } }] }) + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }));
    const completed = await new AgentWorker({ workerId: "fix24-followup", runtime: governed.runtime!,
      engine: new DurableOrchestratorExecutionEngine({ runtime: governed.runtime! }) }).runOnce();
    expect(completed).toMatchObject({ id: created.run.id, status: "succeeded" });
    const prompts = JSON.stringify(requests);
    expect(prompts).toContain("applicationId");
    expect(prompts).toContain("monthlySalaryK");
    expect(prompts).toContain("可讨论签字费");
    expect(prompts).toContain("公积金比例未知");
    expect(prompts).not.toMatch(/UNRELATED PRIVATE OFFER|FOREIGN PRIVATE OFFER/);
    const attempts = (await fixture.database.query("SELECT tool_name,input_json FROM agent_tool_attempts WHERE run_id=$1", [created.run.id])).rows;
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ tool_name: "get_application_context" });
    expect(JSON.parse(attempts[0].input_json)).toEqual({ id: Number(app.id), offerIntent: intent });
    const refreshed = await loadExecutionConversation(principal, sessionId);
    expect(JSON.stringify(refreshed)).toContain(response);
    const replay = await readUserRunEventBatch(new DurableAgentRunService(new PostgresAgentRunStore()), principal, created.run.id, 0);
    expect(JSON.stringify(replay)).toContain(response);
    expect(await businessSnapshot()).toEqual(before);
  });

  it("does not accept another application's context as completion evidence", async () => {
    const { inferCompletedCriteriaFromToolResult } = await import("@/lib/agent/task-contract");
    const contract = buildContractForTask("offer_evaluation", buildApplicationOfferFollowupPrompt(27, "ask_hr"));
    expect(inferCompletedCriteriaFromToolResult(contract, { toolName: "get_application_context", toolSuccess: true, data: { application: { id: 28 } } })).toEqual([]);
  });

  it("confirms a different goal through Admission exactly once, executes the new Run and refreshes its verified sources", async () => {
    const runtime = governed.runtime!;
    const { run, owner, sessionId, handoffId, goal } = await goalHandoffFixture();
    const route = await import("@/app/api/agent/runs/[id]/handoff/route");
    const confirm = () => route.POST(new Request("http://localhost/api/agent/runs/" + run.id + "/handoff", {
      method: "POST", body: JSON.stringify({ confirm: true, handoffId }),
    }), { params: Promise.resolve({ id: run.id }) });
    expect((await confirm()).status).toBe(409);
    await runtime.transitionRun({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken, nextStatus: "waiting_user" });
    const confirmed = await confirm();
    expect(confirmed.status).toBe(201);
    const accepted = (await confirmed.json()).data;
    expect(accepted).toMatchObject({ conversationId: sessionId, readBackVerified: true, replayed: false });
    expect((await confirm()).status).toBe(200);
    const foreignAdmission = await import("@/lib/agent/runtime/goal-handoff-admission");
    await expect(foreignAdmission.admitGoalHandoff(runtime, { userId: foreign }, run.id, handoffId)).rejects.toThrow();
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "paused", contract: run.contract });
    const successor = (await runtime.getRun(principal, accepted.runId))!;
    expect(successor).toMatchObject({ conversationId: sessionId, status: "queued", contract: { target: goal,
      routing: { allowedTools: [], intentConstraints: { writePolicy: "forbidden" } } } });
    const requests: unknown[] = [];
    const answer = "现有来源样本有限，不能承诺薪资增长。建议按城市和经验比较公开岗位。";
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: answer } }] }) + "\n\ndata: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    }));
    const envelope = await import("@/lib/agent/intent-envelope");
    vi.spyOn(envelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path", envelope: {
      primaryTask: "resume_edit", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false },
    } });
    const completed = await new AgentWorker({ workerId: "fix24-goal-successor", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime }) }).runOnce();
    expect(completed).toMatchObject({ id: successor.id, status: "succeeded" });
    expect(JSON.stringify(requests)).toContain("VERIFIED MARKET SOURCE");
    expect(JSON.stringify(requests)).not.toContain("PRIVATE OLD CONVERSATION MUST NOT CROSS");
    expect((await runtime.getRun(principal, successor.id))?.contract).toMatchObject({ taskType: "general_chat", target: goal,
      routing: { allowedTools: [], intentConstraints: { writePolicy: "forbidden" } } });
    const detail = await (await import("@/app/api/sessions/[id]/route")).GET(new Request("http://localhost/api/sessions/" + sessionId),
      { params: Promise.resolve({ id: String(sessionId) }) });
    expect(JSON.stringify(await detail.json())).toContain(answer);
    expect((await runtime.listRuns(principal)).filter((item) => item.conversationId === sessionId)).toHaveLength(2);
  });

  it("finishes the same child after observer SSE loss, deduplicates concurrent delegation, and refreshes the parent's consumed findings", async () => {
    const runtime = governed.runtime!;
    const content = "请委派 general 专家研究星河公司的经营风险。";
    const sessionId = await getDataRepositories().sessions.create({ title: "FIX24 SSE recovery", messages: [] }, principal.userId);
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: sessionId,
      input: { content }, taskType: "general_chat", agentId: "general",
      contract: createAgentTaskContract({ taskType: "general_chat", target: content }) });
    const envelope = await import("@/lib/agent/intent-envelope");
    vi.spyOn(envelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path", envelope: {
      primaryTask: "general_chat", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true },
    } });
    const requests: unknown[] = [];
    const finalAnswer = "研究来源不足，不能断言公司安全。建议核对最新企业公告和负债信息。";
    let finishParent!: () => void;
    const finalResponse = new Promise<void>((resolve) => { finishParent = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length > 1) await finalResponse;
      const delta = requests.length === 1 ? { tool_calls: [{ index: 0, id: "fix24-delegate", function: {
        name: "delegate_research", arguments: JSON.stringify({ target_agent_id: "general", goal: "星河公司的经营风险", dependency: "required" }),
      } }] } : { content: finalAnswer };
      return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }));
    let finishResearch!: () => void;
    const release = new Promise<void>((resolve) => { finishResearch = resolve; });
    const parentExecution = new AgentWorker({ workerId: "fix24-sse-parent", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime }) }).runOnce();
    await vi.waitUntil(async () => (await fixture.database.query("SELECT 1 FROM agent_runs WHERE parent_run_id=$1", [run.id])).rowCount === 1,
      { timeout: 10_000, interval: 25 });
    const [child] = (await runtime.listRuns(principal)).filter((item) => item.parentRunId === run.id);
    const contract = child.contract as ResearchDelegationContract;
    const findings = { schema: "research-findings/v1", findings: "FIX24 结构化结论：没有可核验的经营公告。", keyPoints: ["不把未知当成安全。"],
      sourceArtifactIds: contract.sourceArtifactIds, limitations: ["缺少最新企业公告。"] };
    const childExecution = new AgentWorker({ workerId: "fix24-sse-child", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime, researchLoop: async function* () {
        await release; yield { type: "text", content: JSON.stringify(findings) }; yield { type: "done" };
      } }) }).runOnce();
    const eventsRoute = await import("@/app/api/agent/runs/[id]/events/route");
    const disconnect = new AbortController();
    const stream = await eventsRoute.GET(new Request("http://localhost/api/agent/runs/" + run.id + "/events", {
      headers: { Accept: "text/event-stream" }, signal: disconnect.signal,
    }), { params: Promise.resolve({ id: run.id }) });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const frame = await reader.read();
    expect(new TextDecoder().decode(frame.value)).toContain("subagent.started");
    disconnect.abort(); await reader.cancel();
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "running" });
    const parent = (await runtime.getRun(principal, run.id))!;
    const duplicateExecution = new ResearchDelegationService(runtime).execute({ target_agent_id: "general", goal: contract.purpose, dependency: "required" }, {
      principal, runId: run.id, workerId: parent.ownerId!, fencingToken: parent.fencingToken,
      allowlist: ["delegate_research", ...contract.allowedTools],
    });
    finishResearch();
    expect(await childExecution).toMatchObject({ id: child.id, status: "succeeded" });
    let duplicateResult;
    try { duplicateResult = await duplicateExecution; } finally { finishParent(); }
    expect(duplicateResult).toMatchObject({ success: true, data: { childRunId: child.id, delegationId: contract.delegationId } });
    expect(await parentExecution).toMatchObject({ id: run.id, status: "succeeded" });
    expect(JSON.stringify(requests.at(-1))).toContain(findings.findings);
    const reconnect = await eventsRoute.GET(new Request("http://localhost/api/agent/runs/" + run.id + "/events?after=0"), { params: Promise.resolve({ id: run.id }) });
    const received = (await reconnect.json()).data.events;
    const lifecycle = received.map((event: { payload: { event?: Record<string, unknown> } }) => event.payload.event)
      .filter((event: Record<string, unknown> | undefined) => String(event?.type || "").startsWith("subagent."));
    expect(lifecycle.map((event: { type: string }) => event.type)).toEqual(["subagent.started", "subagent.finished", "subagent.consumed"]);
    expect(lifecycle.every((event: { delegationId: string }) => event.delegationId === contract.delegationId)).toBe(true);
    const detail = await (await import("@/app/api/sessions/[id]/route")).GET(new Request("http://localhost/api/sessions/" + sessionId), { params: Promise.resolve({ id: String(sessionId) }) });
    expect(detail.status).toBe(200);
    expect(JSON.stringify(await detail.json())).toContain(finalAnswer);
    expect((await fixture.database.query("SELECT 1 FROM agent_runs WHERE parent_run_id=$1", [run.id])).rowCount).toBe(1);
  });

  it("retains the current waiting task when the new Run insert fails and retries the same handoff", async () => {
    const runtime = governed.runtime!;
    const { run, owner, handoffId } = await goalHandoffFixture();
    await runtime.transitionRun({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken, nextStatus: "waiting_user" });
    const { admitGoalHandoff } = await import("@/lib/agent/runtime/goal-handoff-admission");
    const create = runtime.createRun.bind(runtime);
    vi.spyOn(runtime, "createRun").mockImplementationOnce((actor, command) => create(actor, { ...command, agentId: null as unknown as string }));
    await expect(admitGoalHandoff(runtime, principal, run.id, handoffId)).rejects.toThrow();
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "waiting_user", contract: run.contract });
    expect(await runtime.listRuns(principal)).toHaveLength(1);
    const retried = await admitGoalHandoff(runtime, principal, run.id, handoffId);
    expect(retried).toMatchObject({ replayed: false, run: { status: "queued" } });
  });

  it("runs the real transfer tool, naturally waits for confirmation and executes the admitted goal after refresh", async () => {
    const runtime = governed.runtime!;
    const goal = "解释求职市场趋势";
    const sessionId = await getDataRepositories().sessions.create({ title: "FIX24 actual transfer", messages: [] }, principal.userId);
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: sessionId,
      input: { content: "请交给 general 专家解释求职市场趋势。" }, taskType: "general_chat", agentId: "general",
      contract: buildContractForTask("general_chat", "分析投递状态。不保存任何数据。") });
    const envelope = await import("@/lib/agent/intent-envelope");
    vi.spyOn(envelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path", envelope: {
      primaryTask: "general_chat", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true },
    } });
    const answer = "求职市场受地区和岗位影响。请核对具体招聘时间与来源，不能承诺薪资增长。";
    const requests: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      const delta = requests.length === 1 ? { tool_calls: [{ index: 0, id: "fix24-real-transfer", function: {
        name: "transfer_to_agent", arguments: JSON.stringify({ target_agent_id: "general", goal, reason: "用户明确请求新目标" }),
      } }] } : { content: answer };
      return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\ndata: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    }));
    const worker = new AgentWorker({ workerId: "fix24-real-transfer", runtime, engine: new DurableOrchestratorExecutionEngine({ runtime }) });
    const waiting = await vi.waitFor(async () => {
      const result = await worker.runOnce(); expect(result).not.toBeNull(); return result!;
    });
    expect(waiting).toMatchObject({ id: run.id, status: "waiting_user" });
    const events = await readUserRunEventBatch(runtime, principal, run.id, 0);
    const uiEvents = events.map((event) => event.payload.event as Record<string, unknown> | undefined);
    const card = uiEvents.find((event) => event?.type === "tool_result" && event.name === "transfer_to_agent")?.uiPayload as Record<string, unknown>;
    expect(card).toMatchObject({ admissionRequired: true, goal });
    const route = await import("@/app/api/agent/runs/[id]/handoff/route");
    const confirmed = await route.POST(new Request("http://localhost/api/agent/runs/" + run.id + "/handoff", {
      method: "POST", body: JSON.stringify({ confirm: true, handoffId: card.handoffId }),
    }), { params: Promise.resolve({ id: run.id }) });
    expect(confirmed.status).toBe(201);
    const newRunId = (await confirmed.json()).data.runId;
    expect(await worker.runOnce()).toMatchObject({ id: newRunId, status: "succeeded" });
    const detail = await (await import("@/app/api/sessions/[id]/route")).GET(new Request("http://localhost/api/sessions/" + sessionId),
      { params: Promise.resolve({ id: String(sessionId) }) });
    expect(JSON.stringify(await detail.json())).toContain(answer);
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "paused" });
  });

  it("deduplicates concurrent confirmations and rejects stale source content before pausing the current task", async () => {
    const runtime = governed.runtime!;
    const { run, owner, handoffId, sourceId } = await goalHandoffFixture();
    await runtime.transitionRun({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken, nextStatus: "waiting_user" });
    const { admitGoalHandoff } = await import("@/lib/agent/runtime/goal-handoff-admission");
    const prior = await fixture.database.query("SELECT result_json FROM agent_tool_attempts WHERE id=$1", [sourceId]);
    await fixture.database.query("UPDATE agent_tool_attempts SET result_json=$2::jsonb WHERE id=$1", [sourceId,
      JSON.stringify({ success: true, data: null, llmSummary: "CHANGED SOURCE MUST REQUIRE NEW CONFIRMATION" })]);
    await expect(admitGoalHandoff(runtime, principal, run.id, handoffId)).rejects.toThrow("交接来源正文已变更");
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "waiting_user" });
    await fixture.database.query("UPDATE agent_tool_attempts SET result_json=$2::jsonb WHERE id=$1", [sourceId, prior.rows[0].result_json]);
    const results = await Promise.all([1, 2, 3].map(() => admitGoalHandoff(runtime, principal, run.id, handoffId)));
    expect(new Set(results.map((result) => result.run.id)).size).toBe(1);
    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(await runtime.listRuns(principal)).toHaveLength(2);
    expect((await runtime.listEvents(principal, run.id, 0)).filter((event) => event.type === "run.paused")).toHaveLength(1);
  });

  it.each(["pending-gate", "unknown-effect"])("keeps the original task waiting at an unsafe switch boundary: %s", async (boundary) => {
    const runtime = governed.runtime!;
    const { run, owner, handoffId } = await goalHandoffFixture();
    if (boundary === "pending-gate") {
      await runtime.openGate({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken,
        toolName: "update_application_status", risk: "high", scopeHash: "fix24-pending-action", request: { applicationId: 17 } });
    } else {
      const attempts = new PostgresToolAttemptStore();
      const unknown = await attempts.beginAttempt({ principal, runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken,
        toolName: "update_application_status", args: { id: 17 }, argsHash: "fix24-uncertain-action", idempotencyKey: randomUUID(), capability: null });
      await attempts.finishAttempt(unknown.attempt.id, { workerId: owner.ownerId!, fencingToken: owner.fencingToken,
        status: "failed", effectState: "unknown", result: { success: false, data: null, error: "response lost" }, observation: null });
      await runtime.transitionRun({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken, nextStatus: "waiting_user" });
    }
    await expect((await import("@/lib/agent/runtime/goal-handoff-admission")).admitGoalHandoff(runtime, principal, run.id, handoffId))
      .rejects.toThrow("安全切换点");
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "waiting_user", contract: run.contract });
    expect(await runtime.listRuns(principal)).toHaveLength(1);
  });

  it("refuses the old confirmation after the user retracts access to the source material", async () => {
    const runtime = governed.runtime!;
    const { run, owner, handoffId } = await goalHandoffFixture();
    await runtime.transitionRun({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken, nextStatus: "waiting_user" });
    await runtime.submitInput(principal, run.id, randomUUID(), { content: "不要读取任何资料，只根据本轮输入回答。" });
    await expect((await import("@/lib/agent/runtime/goal-handoff-admission")).admitGoalHandoff(runtime, principal, run.id, handoffId))
      .rejects.toThrow("读取授权已收紧");
    expect(await runtime.listRuns(principal)).toHaveLength(1);
    expect(await runtime.getRun(principal, run.id)).toMatchObject({ status: "queued" });
  });

  it.each([false, true])("stops using frozen handoff evidence when the successor retracts access before execution (already current-only: %s)", async (alreadyCurrentOnly) => {
    const runtime = governed.runtime!;
    const { run, owner, handoffId } = await goalHandoffFixture(alreadyCurrentOnly);
    await runtime.transitionRun({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken, nextStatus: "waiting_user" });
    const accepted = await (await import("@/lib/agent/runtime/goal-handoff-admission")).admitGoalHandoff(runtime, principal, run.id, handoffId);
    await runtime.submitInput(principal, accepted.run.id, randomUUID(), { content: "只根据本轮输入回答，不要读取任何资料。" });
    const fetch = vi.fn().mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"不应调用模型"}}]}\n\ndata: [DONE]\n\n'));
    vi.stubGlobal("fetch", fetch);
    const worker = new AgentWorker({ workerId: "fix24-retracted-successor", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime }) });
    const result = await vi.waitFor(async () => { const next = await worker.runOnce(); expect(next).not.toBeNull(); return next!; });
    expect(result).toMatchObject({ id: accepted.run.id, status: "waiting_user" });
    expect(fetch).not.toHaveBeenCalled();
    const events = await readUserRunEventBatch(runtime, principal, accepted.run.id, 0);
    const texts = events.map((event) => event.payload.event as { type?: string; content?: string } | undefined)
      .filter((event) => event?.type === "text").map((event) => event!.content).join("\n");
    expect(texts).toContain("旧交接材料已停用");
    expect(texts).not.toContain("VERIFIED MARKET SOURCE");
  });
});

async function goalHandoffFixture(currentOnly = false) {
  const runtime = governed.runtime!;
  const goal = "解释求职市场趋势";
  const content = (currentOnly ? "仅根据本轮输入回答。" : "") + "请交给 general 专家解释求职市场趋势。";
  const sessionId = await getDataRepositories().sessions.create({ title: "FIX24 goal handoff", messages: [
    { id: "private-old-turn", role: "user", content: "PRIVATE OLD CONVERSATION MUST NOT CROSS", timestamp: new Date().toISOString() },
  ] }, principal.userId);
  const contract = buildContractForTask("general_chat", "分析当前投递状态。不保存任何数据。");
  if (currentOnly) contract.routing!.contextReadScope = { version: "context-read/v1", allowedSources: [] };
  const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: sessionId,
    input: { content }, taskType: "general_chat", agentId: "general",
    contract });
  const owner = await vi.waitFor(async () => {
    const claimed = await runtime.claimNextRun({ workerId: "fix24-goal-source" });
    expect(claimed).not.toBeNull();
    return claimed!;
  });
  expect(owner.id).toBe(run.id);
  const attempts = new PostgresToolAttemptStore();
  const attempt = await attempts.beginAttempt({ principal, runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken,
    toolName: "web_search", args: { query: "verified market source" }, argsHash: "fix24-market-source", idempotencyKey: randomUUID(), capability: null });
  await attempts.finishAttempt(attempt.attempt.id, { workerId: owner.ownerId!, fencingToken: owner.fencingToken,
    status: "succeeded", effectState: "verified", result: { success: true, data: null,
      ...(currentOnly ? { contextReadScope: { version: "context-read/v1" as const, allowedSources: [] } } : {}),
      llmSummary: "VERIFIED MARKET SOURCE: only a small sample; no guaranteed salary growth." }, observation: null });
  await runtime.saveCheckpoint({ runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken,
    boundary: "before_goal_handoff", context: { conversationMessages: [{ id: "fix24-authorized-goal", role: "user", content }] },
    plan: {}, budgets: {}, factRefs: [{ type: "tool_attempt", id: attempt.attempt.id, version: "verified", hash: "fix24-market-source" }] });
  const { executeGovernedHandoff } = await import("@/lib/agent/runtime/governed-handoff");
  const requested = await executeGovernedHandoff(runtime, { target_agent_id: "general", goal }, {
    principal, runId: run.id, workerId: owner.ownerId!, fencingToken: owner.fencingToken,
    allowlist: ["transfer_to_agent", "web_search"],
  });
  expect(requested).toMatchObject({ success: false, data: { admissionRequired: true } });
  return { run, owner, sessionId, goal, handoffId: String(requested.uiPayload!.handoffId), sourceId: attempt.attempt.id };
}

async function businessSnapshot() {
  const tables = ["applications", "application_events", "offers", "offer_reports", "profiles", "profile_signals", "memory_facts", "memory_items", "memory_admission_candidates", "cv_data"];
  const entries = [];
  for (const table of tables) {
    const result = await fixture.database.query(`SELECT row_to_json(t)::text AS row FROM ${table} t ORDER BY row_to_json(t)::text`);
    entries.push([table, result.rows]);
  }
  return entries;
}
