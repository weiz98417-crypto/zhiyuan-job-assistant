import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { resolveContextReadScope } from "@/lib/agent/context-read-scope";
import { withAgentReadScope } from "@/lib/server/agent-read-scope";
import * as intentEnvelope from "@/lib/agent/intent-envelope";
import { PostgresRunContextSource } from "@/lib/agent/runtime/postgres-run-context-source";
import { PRIVATE_CONTEXT_SOURCES } from "@/lib/agent/context-read-scope";
import { recordEpisode, recordFact } from "@/lib/memory/fact-ledger";
import { retrieveGovernedMemory } from "@/lib/memory/retrieval";

const connectionString = process.env.FIX03_DATABASE_URL;
const databaseName = "fix03_context_" + randomUUID().replaceAll("-", "");
let admin: Pool | undefined;
let pool: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let created = false;
let runtime: DurableAgentRunService;

async function cleanup() {
  await application?.getPostgresPool().end();
  await pool?.end();
  try {
    if (created && /^fix03_context_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  } finally { await admin?.end(); vi.unstubAllEnvs(); }
}

describe.skipIf(!connectionString)("FIX-03 private context through isolated PostgreSQL and Worker", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "55441" || target.pathname !== "/postgres") {
      throw new Error("FIX-03 requires the dedicated local fixture on 55441/postgres");
    }
    admin = new Pool({ connectionString: target.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    target.pathname = "/" + databaseName;
    pool = new Pool({ connectionString: target.toString(), max: 2 });
    await pool.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
    vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
    vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "1"); vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
    application = await import("@/lib/postgres");
    runtime = new DurableAgentRunService(new PostgresAgentRunStore(async (operation) => {
      const client = await pool!.connect();
      try { return await operation(client); } finally { client.release(); }
    }));
  }, 40_000);
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  afterAll(cleanup);

  async function fixture() {
    const principal = { userId: "fix03-" + randomUUID() };
    await pool!.query("INSERT INTO users (id,username,password_hash,display_name,status) VALUES ($1,$1,'fixture','FIX-03','active')", [principal.userId]);
    const session = await pool!.query("INSERT INTO sessions (user_id,title) VALUES ($1,'FIX-03 context') RETURNING id", [principal.userId]);
    vi.spyOn(intentEnvelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path", envelope: {
      primaryTask: "general_chat", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true },
    } });
    return { principal, sessionId: Number(session.rows[0].id) };
  }

  it("inherits a prior Run restriction in a new Run and reopens only an explicit source", async () => {
    const { principal, sessionId } = await fixture();
    const create = (content: string) => runtime.createRun(principal, { conversationId: sessionId, requestId: randomUUID(),
      agentId: "general", taskType: "general_chat", input: { content }, contract: buildContractForTask("general_chat", content) });
    const observed: Parameters<NonNullable<ConstructorParameters<typeof DurableOrchestratorExecutionEngine>[0]["orchestrate"]>>[0][] = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime,
      loadConversation: async () => [{ role: "assistant", content: "PRIOR_RUN_PRIVATE_SENTINEL" }], saveConversation: async () => undefined,
      orchestrate: async function* (input) { observed.push(input); yield { type: "text", content: "按授权回答" }; } });
    const worker = new AgentWorker({ runtime, engine, workerId: "pg-scope-worker" });
    const first = await create("不要读取任何资料，仅根据当前输入回答：1加1。");
    await worker.runOnce();
    const second = await create("继续，2加2。");
    await worker.runOnce();
    expect(observed[1].contextReadScope?.allowedSources).toEqual([]);
    expect(JSON.stringify(observed[1])).not.toContain("PRIOR_RUN_PRIVATE_SENTINEL");
    await create("现在仅允许读取参考简历。");
    await worker.runOnce();
    expect(observed[2].contextReadScope?.allowedSources).toEqual(["reference_resume"]);
    expect(await runtime.listContextInputs({ userId: "foreign-owner" }, second.run.id)).toEqual([]);
    const saved = await pool!.query("SELECT contract_json FROM agent_runs WHERE id=$1 AND user_id=$2", [second.run.id, principal.userId]);
    expect(saved.rows[0].contract_json.routing.contextReadScope.allowedSources).toEqual([]);
    expect((await runtime.listContextInputs(principal, first.run.id)).map((turn) => turn.content.content)).toHaveLength(1);
  });

  it("rebuilds consumed hidden input after Worker takeover without old checkpoint material", async () => {
    const { principal, sessionId } = await fixture();
    const content = "仅根据当前输入回答：24000乘12是多少？";
    const { run } = await runtime.createRun(principal, { conversationId: sessionId, requestId: randomUUID(), agentId: "general", taskType: "general_chat",
      input: { content, persistInConversation: false }, contract: buildContractForTask("general_chat", content) });
    const now = new Date();
    const claimed = (await runtime.claimNextRun({ workerId: "old-worker", now, leaseMs: 1_000 }))!;
    await runtime.saveCheckpoint({ runId: run.id, workerId: claimed.ownerId!, fencingToken: claimed.fencingToken, boundary: "before_model",
      context: { messages: [{ role: "assistant", content: "OLD_CHECKPOINT_SENTINEL" }], latestInput: "OLD_LATEST_SENTINEL",
        specialistHandoff: { sourceContents: ["OLD_HANDOFF_SENTINEL"] } },
      plan: {}, budgets: {}, factRefs: [{ type: "cv", id: "OLD_REF_SENTINEL", version: "v1" }] });
    await runtime.consumeInputs({ runId: run.id, workerId: claimed.ownerId!, fencingToken: claimed.fencingToken,
      inputIds: (await runtime.listPendingInputs(principal, run.id)).map((turn) => turn.id) });
    const takeover = (await runtime.claimNextRun({ workerId: "new-worker", now: new Date(now.getTime() + 2_000) }))!;
    let observed = "";
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* (input) { observed = JSON.stringify(input); yield { type: "text", content: "288000" }; } });
    await engine.execute({ run: takeover, checkpoint: await runtime.getLatestCheckpoint(principal, run.id), signal: new AbortController().signal });
    expect(observed).toContain("24000");
    expect(observed).not.toMatch(/OLD_(?:CHECKPOINT|LATEST|HANDOFF|REF)_SENTINEL/);
  });

  it("executes the real get_profile tool with only CV storage permitted", async () => {
    const { principal } = await fixture();
    await pool!.query("INSERT INTO cv_data (user_id,data_json) VALUES ($1,$2::jsonb)", [principal.userId,
      JSON.stringify({ activeVersion: "v1", versions: { v1: { sections: [{ id: "summary", content: "ALLOWED_CV_SENTINEL" }] } } })]);
    const { getProfile } = await import("@/lib/agent/tools/query/get-profile");
    const scope = resolveContextReadScope("仅允许读取简历");
    const result = await withAgentReadScope(principal.userId, scope, () => getProfile.handler({}, {
      principal, runId: "fixture-read", allowlist: ["get_profile"], contextReadScope: scope,
    }));
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ profileData: null, dnaSummary: "", refResumes: [] });
    expect(JSON.stringify(result)).toContain("ALLOWED_CV_SENTINEL");
  });
  it.each(["不要读取简历", "仅允许读取记忆"])("retrieves explicit memory without forbidden CV-derived memory after %s", async (content) => {
    const { principal } = await fixture();
    vi.stubEnv("MEMORY_EMBEDDING_PROVIDER", "disabled");
    await pool!.query("INSERT INTO memory_partitions(user_id,partition,readable_agents,writable_agents) VALUES($1,'private',ARRAY['user','profile'],ARRAY['user','profile'])", [principal.userId]);
    for (const [sourceType, text] of [["cv", "CV_ORIGIN_SENTINEL"], ["user_explicit_memory", "EXPLICIT_MEMORY_SENTINEL"]]) {
      const episodeId = await recordEpisode(principal, { sourceType, sourceId: randomUUID(), content: { text } });
      await recordFact(principal, { partition: "private", subject: "candidate", predicate: sourceType,
        object: { text }, canonicalText: text, confidence: 1, importance: 1 },
      { episodeId, agentId: "profile", useLlmDecision: false });
    }
    const result = await withAgentReadScope(principal.userId, resolveContextReadScope(content), () =>
      retrieveGovernedMemory({ principal, agentId: "profile", query: "SENTINEL" }));
    expect(result.facts.map((fact) => fact.canonicalText)).toEqual(["EXPLICIT_MEMORY_SENTINEL"]);
  });
  it.each([false, true])("filters all persisted source domains before Worker model assembly (CV granted=%s)", async (grantCv) => {
    const { principal, sessionId } = await fixture();
    const content = grantCv ? "仅允许读取简历，概括已验证事实。" : "这轮不读资料，直接回答23000乘12。";
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: sessionId,
      agentId: "general", taskType: "general_chat", input: { content }, contract: buildContractForTask("general_chat", content) });
    for (const [index, source] of PRIVATE_CONTEXT_SOURCES.entries()) {
      await pool!.query(`INSERT INTO agent_tool_attempts (id,run_id,user_id,attempt_sequence,tool_name,args_hash,idempotency_key,status,effect_state,result_json)
        VALUES ($1,$2,$3,$4,'get_profile',$1,$1,'succeeded','verified',$5::jsonb)`,
      [randomUUID(), run.id, principal.userId, index + 1, JSON.stringify({ success: true,
        llmSummary: source.toUpperCase() + "_PERSISTED_SENTINEL", contextReadScope: { version: "context-read/v1", allowedSources: [source] } })]);
    }
    let payload = "";
    const engine = new DurableOrchestratorExecutionEngine({ runtime,
      contextSource: new PostgresRunContextSource(async (operation) => {
        const client = await pool!.connect(); try { return await operation(client); } finally { client.release(); }
      }), loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* (input) { payload = JSON.stringify(input); yield { type: "text", content: "276000" }; } });
    await new AgentWorker({ runtime, engine, workerId: "pg-source-domains" }).runOnce();
    expect(payload).toContain(content);
    for (const source of PRIVATE_CONTEXT_SOURCES) {
      if (grantCv && source === "cv") expect(payload).toContain("CV_PERSISTED_SENTINEL");
      else expect(payload).not.toContain(source.toUpperCase() + "_PERSISTED_SENTINEL");
    }
    if (grantCv) expect(await runtime.listEvents(principal, run.id, 0)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "run.context_access", payload: expect.objectContaining({
        accesses: expect.arrayContaining([{ source: "cv", caller: "postgres-run-context-source", allowed: true, cacheHit: true }]),
      }) }),
    ]));
  });
});
