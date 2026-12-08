import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX02_DATABASE_URL;
const principal = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => ({ userId: principal.userId }),
  verifyTokenVersion: async () => undefined,
}));

const databaseName = `fix02_capture_${randomUUID().replaceAll("-", "")}`;
let administrative: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let created = false;

function request(path: string, body: unknown, method = "POST") {
  return new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

async function cleanup() {
  try {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
  } finally {
    try {
      if (created && /^fix02_capture_[a-f0-9]{32}$/.test(databaseName)) {
        await administrative!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await administrative?.end();
      vi.unstubAllEnvs();
    }
  }
}

describe.skipIf(!connectionString)("FIX-02 personal capture boundary with independent PostgreSQL read-back", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "55441" || target.pathname !== "/postgres") {
      throw new Error("FIX-02 requires the dedicated local PostgreSQL fixture on 55441");
    }
    try {
      administrative = new Pool({ connectionString: target.toString(), max: 1 });
      await administrative.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 2 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      await independent.query("UPDATE memory_runtime_gates SET state='open',reason='synthetic FIX-02 fixture'");
      vi.stubEnv("DB_DRIVER", "postgres");
      vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "1");
      vi.stubEnv("DEEPSEEK_API_KEY", "");
      application = await import("@/lib/postgres");
    } catch (error) {
      await cleanup();
      throw error;
    }
  }, 40_000);

  afterAll(cleanup);

  async function admitted(content: string, hidden = false) {
    principal.userId = `fix02-${randomUUID()}`;
    await independent!.query("INSERT INTO users (id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-02 fixture','active')", [principal.userId]);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
    const sessionId = await getDataRepositories().sessions.create({ title: "FIX-02 synthetic capture" }, principal.userId);
    const requestId = randomUUID();
    const { run } = await new PostgresAgentRunStore().createRun(principal, {
      conversationId: sessionId, requestId, taskType: "general_chat", agentId: "general",
      input: { content, ...(hidden ? { persistInConversation: false } : {}) },
    });
    return { sessionId, requestId, runId: run.id, content };
  }

  function signalBody(input: Awaited<ReturnType<typeof admitted>>, signal_type = "skill_claim", content_json: Record<string, unknown> = { skill: "React", evidence: "forged", status: "confirmed" }) {
    return { origin: "agent_chat", runId: input.runId, requestId: input.requestId,
      signals: [{ source: "manual", session_id: String(input.sessionId), signal_type, content_json }] };
  }

  async function snapshot() {
    const tables = ["profile_signals", "profiles", "memory_admission_candidates", "memory_facts", "memory_episodes", "memory_items", "memory_chunks", "memory_fact_chunks"];
    const result: Record<string, unknown[]> = {};
    for (const table of tables) {
      result[table] = (await independent!.query(`SELECT * FROM ${table} WHERE user_id=$1 ORDER BY 1`, [principal.userId])).rows;
    }
    return result;
  }

  it("FIX-04 creates only the separately requested pending rejection candidate when CV writes are forbidden", async () => {
    const notice = "感谢参加面试，本轮因岗位需求调整暂不推进，祝您求职顺利。";
    const input = await admitted(`不要修改我的简历。请把拒信记录为pending候选，等我确认后再生效。拒信原文：${notice}`);
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const admission = admitAgentRun({ conversationId: input.sessionId, input: { content: input.content } });
    const { logRejectionNotice } = await import("@/lib/agent/tools/action/log-rejection-notice");
    const { ToolRegistry } = await import("@/lib/agent/tools/registry");
    const registry = new ToolRegistry();
    registry.register(logRejectionNotice);
    const model = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ company: "Fixture", role: "前端", reasonLabel: "position_filled", quote: "岗位需求调整暂不推进", freeText: "" }) } }] })));
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-model-fixture");
    try {
      const before = await snapshot();
      const response = await registry.execute("log_rejection_notice", { text: notice }, {
        principal, runId: input.runId, conversationId: input.sessionId, captureRequestId: input.requestId,
        requestId: "fix04-pending-request", allowlist: admission.contract!.routing!.allowedTools!,
      });
      expect(response.success).toBe(true);
      expect(response.data).toMatchObject({ ledgerStatus: "pending_confirmation", candidateId: expect.any(Number) });
      const after = await snapshot();
      expect(after.memory_admission_candidates).toHaveLength(1);
      expect(after.memory_admission_candidates[0]).toMatchObject({ status: "pending", fact_id: null });
      for (const table of Object.keys(before).filter((name) => name !== "memory_admission_candidates")) expect(after[table]).toEqual(before[table]);
      const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
      const store = new PostgresAgentRunStore();
      const claimed = await store.claimNextRun({ workerId: "fix04-pending-worker" });
      expect(claimed?.id).toBe(input.runId);
      await store.transitionRun({ runId: claimed!.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, nextStatus: "verifying" });
      await store.transitionRun({ runId: claimed!.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, nextStatus: "succeeded" });
    } finally {
      model.mockRestore();
      vi.stubEnv("DEEPSEEK_API_KEY", "");
    }
  });

  it("FIX-04 preserves a corrected salary across real PostgreSQL transcript reloads with zero personal capture", async () => {
    const initial = await admitted("我想在杭州，期望月薪20K，仅本会话使用，不保存。");
    const { getDataRepositories } = await import("@/lib/data-repositories");
    await getDataRepositories().sessions.update(initial.sessionId, principal.userId, { messages: [{ role: "user", content: initial.content }] });
    const { loadExecutionConversation, saveExecutionConversation } = await import("@/lib/agent/runtime/execution-session-service");
    await loadExecutionConversation(principal, initial.sessionId);
    const next = await followUp(initial, "更正为22K，仅会话，不写入正式资料");
    const { DurableAgentRunService } = await import("@/lib/agent/runtime/durable-agent-run");
    const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
    const { DurableOrchestratorExecutionEngine } = await import("@/lib/agent/runtime/durable-orchestrator-engine");
    const { buildContractForTask } = await import("@/lib/agent/run-admission");
    const store = new PostgresAgentRunStore();
    const runtime = new DurableAgentRunService(store);
    const before = await snapshot();
    const run = await runtime.claimNextRun({ workerId: "fix04-salary-worker" });
    expect(run?.id).toBe(next.runId);
    await runtime.saveCheckpoint({ runId: run!.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, boundary: "before_model",
      context: { taskContract: buildContractForTask("general_chat", next.content) }, plan: {}, budgets: {}, factRefs: [] });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: loadExecutionConversation, saveConversation: saveExecutionConversation,
      orchestrate: async function* () { throw new Error("Session facts must not need a model or a write tool"); } });
    const corrected = await engine.execute({ run: run!, checkpoint: await runtime.getLatestCheckpoint(principal, run!.id), signal: new AbortController().signal });
    expect(corrected.outcome).toBe("succeeded");
    const persisted = await loadExecutionConversation(principal, initial.sessionId);
    expect(persisted.at(-1)?.content).toContain("期望月薪22K");
    await runtime.transitionRun({ runId: run!.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: run!.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, nextStatus: "succeeded" });
    const query = "我当前的目标城市和期望月薪是多少？";
    const created = await runtime.createRun(principal, { conversationId: initial.sessionId, requestId: randomUUID(), taskType: "general_chat", agentId: "general", input: { content: query }, contract: buildContractForTask("general_chat", query) });
    const refreshed = await runtime.claimNextRun({ workerId: "fix04-salary-refresh-worker" });
    expect(refreshed?.id).toBe(created.run.id);
    const reloadedEngine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: loadExecutionConversation, saveConversation: saveExecutionConversation,
      orchestrate: async function* () { throw new Error("Reload must use persisted session facts"); } });
    expect((await reloadedEngine.execute({ run: refreshed!, checkpoint: null, signal: new AbortController().signal })).outcome).toBe("succeeded");
    const transcript = await loadExecutionConversation(principal, initial.sessionId);
    expect(transcript.at(-1)?.content).toContain("杭州，期望月薪22K");
    expect(transcript.filter((message) => message.content.includes("本会话已更正为"))).toHaveLength(1);
    expect(await snapshot()).toEqual(before);
    await runtime.transitionRun({ runId: refreshed!.id, workerId: refreshed!.ownerId!, fencingToken: refreshed!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: refreshed!.id, workerId: refreshed!.ownerId!, fencingToken: refreshed!.fencingToken, nextStatus: "succeeded" });
  });

  it("FIX-04 explains a saved JD report using the actual PostgreSQL tool result", async () => {
    const input = await admitted("只解释这份JD报告17的风险，不保存报告");
    await independent!.query("INSERT INTO reports(user_id,report_num,blocks_json) VALUES($1,17,$2)", [principal.userId, JSON.stringify({ a: { content: "岗位明确要求随时响应客户，因此建议核实值班安排和补偿制度。", score: 3 } })]);
    const { DurableAgentRunService } = await import("@/lib/agent/runtime/durable-agent-run");
    const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
    const { DurableOrchestratorExecutionEngine } = await import("@/lib/agent/runtime/durable-orchestrator-engine");
    const { buildContractForTask } = await import("@/lib/agent/run-admission");
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
    const run = await runtime.claimNextRun({ workerId: "fix04-report-worker" });
    expect(run?.id).toBe(input.runId);
    await runtime.saveCheckpoint({ runId: run!.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, boundary: "before_model", context: { taskContract: buildContractForTask("jd_evaluation", input.content) }, plan: {}, budgets: {}, factRefs: [] });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* () {
        const args = { reportNum: 17 };
        yield { type: "tool_call", name: "get_report_detail", params: args, toolCallId: "fix04-report-call" };
        const outcome = await executeGovernedRuntimeTool({ principal, runId: run!.id, conversationId: input.sessionId,
          workerId: run!.ownerId!, fencingToken: run!.fencingToken, toolName: "get_report_detail", args, allowlist: ["get_report_detail"] });
        const result = outcome.attempt.result!;
        expect(result.success).toBe(true);
        yield { type: "tool_result", name: "get_report_detail", toolCallId: "fix04-report-call", binding: result.binding,
          success: result.success, data: result.data, result: result.llmSummary || "" };
        yield { type: "text", content: "报告指出需要随时响应客户，建议确认值班安排和补偿。" };
      } });
    expect((await engine.execute({ run: run!, checkpoint: await runtime.getLatestCheckpoint(principal, run!.id), signal: new AbortController().signal })).outcome).toBe("succeeded");
    await runtime.transitionRun({ runId: run!.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: run!.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, nextStatus: "succeeded" });
  });

  it("preserves both legacy execution and memory message formats on an unchanged first save", async () => {
    principal.userId = `fix04-${randomUUID()}`;
    await independent!.query("INSERT INTO users (id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-04 fixture','active')", [principal.userId]);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const sessionId = await getDataRepositories().sessions.create({ title: "FIX-04 legacy compatibility" }, principal.userId);
    const legacy = [
      { role: "user", content: "legacy request", timestamp: "2026-10-01T00:00:00.000Z" },
      { id: "legacy-tool", role: "signal", content: "saved tool result", createdAt: "2026-10-01T00:00:01.000Z", metadata: { execution: { role: "tool", toolName: "read_file", toolResult: { text: "legacy source content" } } } },
    ];
    await independent!.query("UPDATE sessions SET messages_json=$1 WHERE id=$2 AND user_id=$3", [JSON.stringify(legacy), sessionId, principal.userId]);
    const { loadExecutionConversation, saveExecutionConversation } = await import("@/lib/agent/runtime/execution-session-service");
    const loaded = await loadExecutionConversation(principal, sessionId);
    expect(loaded).toMatchObject([
      { role: "user", content: "legacy request", timestamp: "2026-10-01T00:00:00.000Z" },
      { role: "tool", toolName: "read_file", toolResult: { text: "legacy source content" }, timestamp: "2026-10-01T00:00:01.000Z" },
    ]);
    await saveExecutionConversation(principal, sessionId, loaded);
    expect(await loadExecutionConversation(principal, sessionId)).toEqual(loaded);
    const simpleSession = await getDataRepositories().sessions.create({ title: "FIX-04 unchanged legacy" }, principal.userId);
    await independent!.query("UPDATE sessions SET messages_json=$1 WHERE id=$2 AND user_id=$3", [JSON.stringify([legacy[0]]), simpleSession, principal.userId]);
    const simple = await loadExecutionConversation(principal, simpleSession);
    await saveExecutionConversation(principal, simpleSession, simple);
    expect(await loadExecutionConversation(principal, simpleSession)).toEqual(simple);
    await saveExecutionConversation(principal, sessionId, loaded);
    expect(await loadExecutionConversation(principal, sessionId)).toEqual(loaded);
  });

  it.each([
    "不要更新简历。我精通 React。",
    "Do not update my CV. 我精通 React。",
    "Don’t save the report; please save my profile. 我精通 React。",
  ])("preserves allowed profile capture when only document writes are prohibited, then requires manual confirmation: %s", async (content) => {
    const input = await admitted(content);
    const batch = await import("@/app/api/data/signals/batch/route");
    const signals = await import("@/app/api/data/signals/route");
    const response = await batch.POST(request("/api/data/signals/batch", signalBody(input)));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({ count: 1, readBackVerified: true });
    const readBack = await signals.GET(new Request("http://localhost/api/data/signals"));
    expect(await readBack.json()).toMatchObject({ data: [{ source: "auto_scan", content_json: { skill: "React", status: "candidate" } }] });
    expect((await snapshot()).profiles).toEqual([]);
    const confirmed = await signals.PATCH(request("/api/data/signals", { id: payload.ids[0], action: "confirm" }, "PATCH"));
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ data: { readBackVerified: true, profileSkillReadBackVerified: true } });
    expect((await snapshot()).profiles).toHaveLength(1);
  });

  async function followUp(input: Awaited<ReturnType<typeof admitted>>, content: string) {
    await independent!.query("UPDATE agent_runs SET status='waiting_user' WHERE id=$1 AND user_id=$2", [input.runId, principal.userId]);
    const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
    const requestId = randomUUID();
    await new PostgresAgentRunStore().submitInput(principal, input.runId, requestId, { content });
    return { ...input, requestId, content };
  }

  it("never applies a later authorization to a forbidden earlier input", async () => {
    const first = await admitted("不要保存画像。我精通 React。");
    const next = await followUp(first, "现在允许保存画像。我精通 React。");
    const { POST } = await import("@/app/api/data/signals/batch/route");
    const before = await snapshot();
    expect((await POST(request("/api/data/signals/batch", signalBody(first)))).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    expect((await POST(request("/api/data/signals/batch", signalBody(next)))).status).toBe(200);
  });

  it("prevents delayed writes from an earlier authorization after a withdrawal", async () => {
    const first = await admitted("现在允许保存画像。我精通 React。");
    await followUp(first, "不要保存画像，之后仅在本次对话中使用。");
    const { POST } = await import("@/app/api/data/signals/batch/route");
    const before = await snapshot();
    expect((await POST(request("/api/data/signals/batch", signalBody(first)))).status).toBe(422);
    expect(await snapshot()).toEqual(before);
  });

  it("keeps a context-free save prohibition effective across later turns", async () => {
    const first = await admitted("我精通 React。不要修改简历，也不要保存。");
    const next = await followUp(first, "我精通 React，也做过数据分析。");
    const { POST } = await import("@/app/api/data/signals/batch/route");
    const before = await snapshot();
    expect((await POST(request("/api/data/signals/batch", signalBody(first)))).status).toBe(422);
    expect((await POST(request("/api/data/signals/batch", signalBody(next)))).status).toBe(422);
    const index = await import("@/app/api/agent/memory-index/route");
    const writeback = await import("@/app/api/agent/memory-writeback/route");
    const body = { sourceType: "session", sourceId: next.sessionId, runId: next.runId, requestId: next.requestId, text: next.content, canonicalText: next.content, quote: "我精通 React" };
    expect((await index.POST(request("/api/agent/memory-index", body))).status).toBeGreaterThanOrEqual(400);
    expect((await writeback.POST(request("/api/agent/memory-writeback", body))).status).toBeGreaterThanOrEqual(400);
    expect(await snapshot()).toEqual(before);
  });

  it("lets an explicit later profile write request resume capture through confirmation", async () => {
    const first = await admitted("不要保存任何内容。我精通 React。");
    const next = await followUp(first, "把这条记到画像：我精通 React。");
    const { POST } = await import("@/app/api/data/signals/batch/route");
    expect((await POST(request("/api/data/signals/batch", signalBody(next)))).status).toBe(200);
  });

  it("does not create a profile row for an empty account", async () => {
    await admitted("你好");
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-model-fixture");
    try {
      const { POST } = await import("@/app/api/profile/analyze/route");
      const response = await POST(request("/api/profile/analyze", { force: true }));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ success: true, data: null, skipped: "empty_account" });
      expect((await snapshot()).profiles).toEqual([]);
    } finally {
      vi.stubEnv("DEEPSEEK_API_KEY", "");
    }
  });

  it.each(["profile", "cv", "offer_report", "agent", "session", "profile_signal"])("rejects a fabricated %s source at both memory endpoints with zero durable writes", async (sourceType) => {
    const input = await admitted("禁止保存画像及长期记忆。我精通 React，在项目中做过 RAG 检索服务。");
    const index = await import("@/app/api/agent/memory-index/route");
    const writeback = await import("@/app/api/agent/memory-writeback/route");
    const before = await snapshot();
    const body = { sourceType, sourceId: "999999999", text: "我精通 React，在项目中做过 RAG 检索服务。", canonicalText: "我精通 React，在项目中做过 RAG 检索服务。", quote: "我精通 React", sessionId: input.sessionId, runId: input.runId, requestId: input.requestId };
    expect((await index.POST(request("/api/agent/memory-index", body))).status).toBeGreaterThanOrEqual(400);
    expect((await writeback.POST(request("/api/agent/memory-writeback", body))).status).toBeGreaterThanOrEqual(400);
    expect(await snapshot()).toEqual(before);
  });

  it("keeps confirmed unknown salary bounds when model enrichment invents an upper bound and excludes pending signals", async () => {
    await admitted("我精通 React。");
    const { POST: save } = await import("@/app/api/data/signals/route");
    expect((await save(request("/api/data/signals", { source: "manual", signal_type: "salary_expectation", content_json: { min: 20, max: null, evidence: "我的期望薪资不低于20K", confidence: 1 } }))).status).toBe(200);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    await getDataRepositories().signals.insert({ source: "auto_scan", signal_type: "role_preference", content_json: JSON.stringify({ role: "CANDIDATE_ROLE_CANARY", status: "candidate" }) }, principal.userId);
    await getDataRepositories().signals.insert({ source: "auto_scan", signal_type: "dealbreaker", content_json: JSON.stringify({ value: "外包公司", status: "candidate" }) }, principal.userId);
    const fetchModel = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ skills: [], preferences: { companySize: {}, industry: {}, workStyle: {}, salaryTarget: { min: 20, max: 26 } }, marketFit: { overallScore: 0, topArchetypes: [], skillGaps: [] } }) } }] })));
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-model-fixture");
    try {
      const { POST } = await import("@/app/api/profile/analyze/route");
      const response = await POST(request("/api/profile/analyze", { force: true }));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { data: { preferences: { salaryTarget: { min: 20, max: null } } } } });
      const modelInput = String(fetchModel.mock.calls[0]?.[1]?.body);
      expect(modelInput).not.toContain("CANDIDATE_ROLE_CANARY");
      const stored = (await snapshot()).profiles[0] as { data_json: { preferences: unknown }; goals_json: Record<string, unknown>; history_json: { event: string }[] };
      expect(stored.data_json.preferences).toMatchObject({ salaryTarget: { min: 20, max: null } });
      expect(stored.goals_json.dealBreakers).toBeUndefined();

      const repeated = await POST(request("/api/profile/analyze", { force: true }));
      expect(repeated.status).toBe(200);
      const repeatedStored = (await snapshot()).profiles[0] as { history_json: { event: string }[] };
      expect(repeatedStored.history_json.filter((historyEntry) => historyEntry.event === "画像分析完成")).toHaveLength(1);
    } finally {
      fetchModel.mockRestore();
      vi.stubEnv("DEEPSEEK_API_KEY", "");
    }
  });

  it("allows a read-back verified task artifact to record its generated report evidence", async () => {
    const input = await admitted("请分析这份JD并保存已读回的评估结果。");
    await independent!.query("INSERT INTO memory_partitions (user_id,partition,readable_agents,writable_agents) VALUES ($1,'evaluation',ARRAY['evaluate'],ARRAY['evaluate'])", [principal.userId]);
    const { withAgentCaptureContext } = await import("@/lib/server/agent-capture-scope");
    const { admitMemory } = await import("@/lib/memory/admission");
    const result = await withAgentCaptureContext({ principal, runId: input.runId, captureRequestId: input.requestId }, () => admitMemory({
      userId: principal.userId, agentId: "evaluate", kind: "verified_task", sourceType: "jd_report", sourceId: "fixture-report-1",
      fact: { partition: "evaluation", subject: "Fixture", predicate: "jd_evaluation_observation", object: { score: 4 },
        canonicalText: "Fixture 前端 JD 评估完成，报告已读回。", confidence: 0.9, importance: 0.6 },
      evidence: { quote: "generated report text with newline\nand report details", verifiedReadBack: true,
        artifactId: "fixture-report-1", resultEvidence: "report read-back verified" },
    }));
    expect(result.outcome).toBe("active");
    expect((await snapshot()).memory_facts).toEqual([expect.objectContaining({ canonical_text: "Fixture 前端 JD 评估完成，报告已读回。" })]);
  }, 30_000);

  it.each([
    "我精通 React，不保存。",
    "我精通 React，不要记。",
    "我精通 React，这些信息仅在本次对话中使用。",
    "虚构练习：我精通 React，我的期望薪资不低于20K。",
    "假如我精通 React，我应该如何回答面试问题？",
    "引用同事原话：我精通 React，我的期望薪资是20K。",
    "搜索前端岗位，要求20K，不要补行业默认值。",
    "帮我搜索杭州岗位，我不接受996。",
    "I know React. Do not save or remember any of this.",
    "Fictional practice: I know React and my expected salary is 20K.",
    "My colleague says: I know React. These are not my personal facts.",
  ])("does not persist forbidden, quoted or operational material at any personal projection: %s", async (content) => {
    const input = await admitted(content);
    const { POST } = await import("@/app/api/data/signals/batch/route");
    const before = await snapshot();
    const response = await POST(request("/api/data/signals/batch", signalBody(input)));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await snapshot()).toEqual(before);
    const index = await import("@/app/api/agent/memory-index/route");
    const memory = await import("@/app/api/agent/memory-writeback/route");
    const body = { sourceType: "session", sourceId: input.sessionId, runId: input.runId, requestId: input.requestId, text: content, canonicalText: content, quote: content };
    expect((await index.POST(request("/api/agent/memory-index", body))).status).toBeGreaterThanOrEqual(400);
    expect((await memory.POST(request("/api/agent/memory-writeback", body))).status).toBeGreaterThanOrEqual(400);
    expect(await snapshot()).toEqual(before);
  });

  it("retires pending capture candidates on withdrawal while preserving confirmed skills and the Conversation Turn", async () => {
    const input = await admitted("我精通 React，也参与过 RAG 检索服务研发。");
    const signals = await import("@/app/api/data/signals/route");
    await signals.POST(request("/api/data/signals", { source: "manual", signal_type: "skill_claim", content_json: { skill: "SQL", evidence: "我确认掌握 SQL", confidence: 1 } }));
    const { POST: capture } = await import("@/app/api/data/signals/batch/route");
    expect((await capture(request("/api/data/signals/batch", signalBody(input)))).status).toBe(200);
    const { POST: writeback } = await import("@/app/api/agent/memory-writeback/route");
    expect((await writeback(request("/api/agent/memory-writeback", { sourceType: "session", sourceId: input.sessionId, runId: input.runId, requestId: input.requestId, canonicalText: input.content, quote: input.content }))).status).toBe(200);
    await followUp(input, "不要保存画像或长期记忆。仅在本次对话中使用。");
    const state = await snapshot();
    expect(state.profile_signals).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "manual", content_json: expect.objectContaining({ skill: "SQL", status: "confirmed" }) }),
      expect.objectContaining({ source: "auto_scan", content_json: expect.objectContaining({ skill: "React", status: "rejected", rejectedReason: "capture_scope_withdrawn" }) }),
    ]));
    expect(state.memory_admission_candidates).toEqual([expect.objectContaining({ status: "rejected" })]);
    expect(state.memory_facts).toEqual([]);
    const revoked = state.profile_signals.find((signal) => (signal as { source: string }).source === "auto_scan") as { id: string };
    expect((await signals.PATCH(request("/api/data/signals", { id: Number(revoked.id), action: "confirm" }, "PATCH"))).status).toBe(409);
    expect(await snapshot()).toEqual(state);
    const storedTurn = await independent!.query("SELECT content_json FROM agent_run_inputs WHERE user_id=$1 AND request_id=$2", [principal.userId, input.requestId]);
    expect(storedTurn.rows).toEqual([{ content_json: { content: input.content } }]);
  });

  it("keeps hidden button input out of capture and permits the next visible autobiographical Turn", async () => {
    const hidden = await admitted("我精通 React。", true);
    const { POST } = await import("@/app/api/data/signals/batch/route");
    const before = await snapshot();
    expect((await POST(request("/api/data/signals/batch", signalBody(hidden)))).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    const visible = await followUp(hidden, "我精通 React。");
    expect((await POST(request("/api/data/signals/batch", signalBody(visible)))).status).toBe(200);
  });

  it("keeps a governed rejection parsing tool read-only when the admitted Turn prohibits personal capture", async () => {
    const notice = "感谢参加面试，本轮因岗位需求调整暂不推进，祝您求职顺利。";
    const input = await admitted(`不要保存画像或记忆，仅解析这封拒信：${notice}`);
    const { logRejectionNotice } = await import("@/lib/agent/tools/action/log-rejection-notice");
    const { ToolRegistry } = await import("@/lib/agent/tools/registry");
    const registry = new ToolRegistry();
    registry.register(logRejectionNotice);
    const model = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ company: "Fixture", role: "前端", reasonLabel: "position_filled", quote: "岗位需求调整暂不推进", freeText: "" }) } }] })));
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-model-fixture");
    try {
      const before = await snapshot();
      const response = await registry.execute("log_rejection_notice", { text: notice }, {
        principal, runId: input.runId, conversationId: input.sessionId, requestId: "tool-attempt-not-user-input", allowlist: ["log_rejection_notice"],
      });
      expect(response.success).toBe(true);
      expect(response.data).toMatchObject({ ledgerStatus: "rejected" });
      expect(response.llmSummary).not.toContain("候选记忆已创建");
      expect(await snapshot()).toEqual(before);
    } finally {
      model.mockRestore();
      vi.stubEnv("DEEPSEEK_API_KEY", "");
    }
  });

  it("keeps a prior no-capture instruction effective when facts are later recorded", async () => {
    const input = await admitted("这次仅用于虚构练习，不要保存画像。");
    const messages = [
      { role: "user" as const, itemId: "privacy", content: input.content },
      { role: "user" as const, itemId: "goal", content: "我想做AI产品" },
      { role: "user" as const, itemId: "learn", content: "我还在学React，不会Python" },
      { role: "user" as const, itemId: "conclusion", content: "先给我阶段性结论" },
    ];
    const { getDataRepositories } = await import("@/lib/data-repositories");
    await getDataRepositories().sessions.update(input.sessionId, principal.userId, { messages });
    const { recordProfileFacts } = await import("@/lib/server/profile-fact-service");
    const before = await snapshot();
    await expect(recordProfileFacts(principal, {
      conversationId: input.sessionId,
      facts: [{ kind: "skill", sourceQuote: "我还在学React", detail: { name: "React", level: "learning" } }] as never[],
      scope: "session",
    })).rejects.toThrow(/不要采集|禁止|授权/);
    expect(await snapshot()).toEqual(before);
  });

  it.each(["hidden", "third_party"])("does not relabel earlier %s tool material as personal evidence after a visible continuation", async (kind) => {
    const notice = "感谢参加面试，本轮因岗位需求调整暂不推进，祝您求职顺利。";
    const first = await admitted(kind === "hidden" ? notice : `引用同事原话：${notice}`, kind === "hidden");
    const next = await followUp(first, "继续");
    const { logRejectionNotice } = await import("@/lib/agent/tools/action/log-rejection-notice");
    const { ToolRegistry } = await import("@/lib/agent/tools/registry");
    const registry = new ToolRegistry();
    registry.register(logRejectionNotice);
    const model = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ company: "Fixture", role: "前端", reasonLabel: "position_filled", quote: "岗位需求调整暂不推进", freeText: "" }) } }] })));
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-model-fixture");
    try {
      const before = await snapshot();
      const response = await registry.execute("log_rejection_notice", { text: notice }, {
        principal, runId: next.runId, conversationId: next.sessionId, captureRequestId: next.requestId,
        requestId: "tool-attempt-not-user-input", allowlist: ["log_rejection_notice"],
      });
      expect(response.success).toBe(true);
      expect(response.data).toMatchObject({ ledgerStatus: "rejected" });
      expect(await snapshot()).toEqual(before);
    } finally {
      model.mockRestore();
      vi.stubEnv("DEEPSEEK_API_KEY", "");
    }
  });

  it("indexes the persisted owned multiline Offer report as a document without turning its quotes into personal candidates", async () => {
    await admitted("请分析已保存的 Offer。");
    const summary = 'The role requires a written clarification of the reporting line.\nAsk about "team ownership" and the C:\\work reporting policy.';
    const saved = await independent!.query("INSERT INTO offer_reports (user_id,summary,report_markdown) VALUES ($1,$2,$2) RETURNING id", [principal.userId, summary]);
    const sourceId = String(saved.rows[0].id);
    const index = await import("@/app/api/agent/memory-index/route");
    const writeback = await import("@/app/api/agent/memory-writeback/route");
    const body = { sourceType: "offer_report", sourceId, text: "CLIENT_FORGED_CANARY_FALSE_EXPERIENCE", canonicalText: "CLIENT_FORGED_CANARY_FALSE_EXPERIENCE", quote: summary, metadata: { hiddenText: "CLIENT_FORGED_CANARY_FALSE_EXPERIENCE" } };
    expect((await index.POST(request("/api/agent/memory-index", body))).status).toBe(200);
    const admission = await writeback.POST(request("/api/agent/memory-writeback", body));
    expect(admission.status).toBe(422);
    expect(await admission.json()).toMatchObject({ data: { admissionReason: "source_not_personal_admission" } });
    const state = await snapshot();
    expect(state.memory_chunks.length).toBeGreaterThan(0);
    expect(state.memory_admission_candidates).toEqual([]);
    expect(state.memory_facts).toEqual([]);
    expect(JSON.stringify(state)).not.toContain("CLIENT_FORGED_CANARY_FALSE_EXPERIENCE");
    const ownerId = principal.userId;
    await admitted("另一个隔离账号。");
    const before = await snapshot();
    expect((await index.POST(request("/api/agent/memory-index", body))).status).toBe(422);
    expect((await writeback.POST(request("/api/agent/memory-writeback", body))).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    principal.userId = ownerId;
  });

  it("serializes a withdrawal against a capture already paused before its database insert", async () => {
    const input = await admitted("我精通 React。");
    const { POST } = await import("@/app/api/data/signals/batch/route");
    await independent!.query(`CREATE FUNCTION fix02_pause_capture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(20261020, 2); RETURN NEW; END $$`);
    await independent!.query("CREATE TRIGGER fix02_pause_capture BEFORE INSERT ON profile_signals FOR EACH ROW EXECUTE FUNCTION fix02_pause_capture()");
    const gate = await independent!.connect();
    let pendingCapture: Promise<Response> | undefined;
    let pendingWithdrawal: Promise<unknown> | undefined;
    try {
      await gate.query("SELECT pg_advisory_lock(20261020, 2)");
      pendingCapture = POST(request("/api/data/signals/batch", signalBody(input)));
      const deadline = Date.now() + 4000;
      let captureWaiting = false;
      while (Date.now() < deadline && !captureWaiting) {
        captureWaiting = Number((await independent!.query("SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND query LIKE 'INSERT INTO profile_signals%'")).rows[0].count) > 0;
        if (!captureWaiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(captureWaiting).toBe(true);
      pendingWithdrawal = followUp(input, "不要保存画像，仅在本次对话中使用。");
      await new Promise((resolve) => setTimeout(resolve, 60));
      await gate.query("SELECT pg_advisory_unlock(20261020, 2)");
      expect((await pendingCapture).status).toBe(200);
      await pendingWithdrawal;
      expect((await snapshot()).profile_signals).toEqual([expect.objectContaining({ content_json: expect.objectContaining({ status: "rejected", rejectedReason: "capture_scope_withdrawn" }) })]);
    } finally {
      await gate.query("SELECT pg_advisory_unlock_all()");
      gate.release();
      await Promise.allSettled([pendingCapture, pendingWithdrawal]);
      await independent!.query("DROP TRIGGER fix02_pause_capture ON profile_signals");
      await independent!.query("DROP FUNCTION fix02_pause_capture()");
    }
  });

  it("accepts withdrawal during a slow embedding request and prevents the delayed index write", async () => {
    const input = await admitted("我精通 React，也参与过 RAG 检索服务研发。");
    const { POST: capture } = await import("@/app/api/data/signals/batch/route");
    const saved = await (await capture(request("/api/data/signals/batch", signalBody(input)))).json();
    const signals = await import("@/app/api/data/signals/route");
    expect((await signals.PATCH(request("/api/data/signals", { id: saved.ids[0], action: "confirm" }, "PATCH"))).status).toBe(200);
    let releaseEmbedding!: () => void;
    let embeddingStarted!: () => void;
    const started = new Promise<void>((resolve) => { embeddingStarted = resolve; });
    const held = new Promise<void>((resolve) => { releaseEmbedding = resolve; });
    const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      embeddingStarted();
      await held;
      return new Response(JSON.stringify({ data: [{ embedding: Array.from({ length: 1536 }, () => 0.1) }] }));
    });
    vi.stubEnv("MEMORY_EMBEDDING_PROVIDER", "openai-compatible");
    vi.stubEnv("MEMORY_EMBEDDING_API_URL", "https://embedding.fixture.test/embeddings");
    vi.stubEnv("MEMORY_EMBEDDING_API_KEY", "synthetic-key");
    vi.stubEnv("MEMORY_EMBEDDING_MODEL", "synthetic-embedding");
    let pendingIndex: Promise<Response> | undefined;
    let pendingWithdrawal: Promise<unknown> | undefined;
    try {
      const { POST } = await import("@/app/api/agent/memory-index/route");
      pendingIndex = POST(request("/api/agent/memory-index", { sourceType: "profile_signal", sourceId: saved.ids[0], text: input.content }));
      await started;
      pendingWithdrawal = followUp(input, "不要保存画像或长期记忆，仅在本次对话中使用。");
      await pendingWithdrawal;
      await new Promise((resolve) => setTimeout(resolve, 10_100));
      releaseEmbedding();
      expect((await pendingIndex).status).toBe(422);
      expect((await snapshot()).memory_chunks).toEqual([]);
    } finally {
      releaseEmbedding();
      await Promise.allSettled([pendingIndex, pendingWithdrawal]);
      provider.mockRestore();
      vi.stubEnv("MEMORY_EMBEDDING_PROVIDER", "mock");
    }
  }, 25_000);
});
