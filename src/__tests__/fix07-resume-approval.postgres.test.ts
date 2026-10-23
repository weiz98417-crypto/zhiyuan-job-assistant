import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX07_DATABASE_URL;
const databaseName = `fix07_resume_${randomUUID().replaceAll("-", "")}`;
const originalContent = "使用SQL执行数据查询和质量核验，协助产品团队梳理需求并维护指标口径，输出可复核的分析记录。";
const proposedContent = "数据分析：使用SQL查询业务数据，核验数据质量并维护指标口径；协助产品团队梳理需求，保留可复核的分析记录。";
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
    try {
      if (created && /^fix07_resume_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    } finally { await admin?.end(); vi.unstubAllEnvs(); }
  }
}

describe.skipIf(!connectionString)("FIX-07 durable resume proposal approval", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") {
      throw new Error("FIX-07 requires the dedicated local PostgreSQL fixture on 45441");
    }
    try {
      admin = new Pool({ connectionString: target.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 4 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      await independent.query("CREATE TABLE fix07_cv_writes(user_id text); CREATE FUNCTION fix07_count_cv_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO fix07_cv_writes VALUES (NEW.user_id); RETURN NEW; END $$; CREATE TRIGGER fix07_cv_write AFTER UPDATE ON cv_data FOR EACH ROW EXECUTE FUNCTION fix07_count_cv_write()");
      await independent.query("UPDATE memory_runtime_gates SET state='open',reason='synthetic FIX-07 fixture'");
      vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "4"); vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
      vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix07-provider"); vi.stubEnv("ZHIPU_API_KEY", "");
      application = await import("@/lib/postgres");
      runtime = (await import("@/lib/agent/runtime/runtime-factory")).getDurableAgentRuntime();
      repositories = (await import("@/lib/data-repositories")).getDataRepositories();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
        if (!String(url).includes("deepseek.com")) throw new Error("Unexpected external request in FIX-07 fixture");
        const body = JSON.parse(String(options?.body));
        if (!body.stream) return Response.json({ choices: [{ message: { content: JSON.stringify({ primaryTask: "resume_edit", confidence: "high" }) } }] });
        const alreadyCreated = body.messages.some((message: { content: string }) => message.content?.includes("已创建简历修改提案"));
        const delta = alreadyCreated ? { content: "修改草稿已准备好，请审阅后申请应用。" }
          : { tool_calls: [{ index: 0, id: "create-proposal", function: { name: "create_resume_edit_proposal", arguments: JSON.stringify({ section: "skills", proposedContent, reason: "保留事实，改善结构" }) } }] };
        return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      });
    } catch (error) { await cleanup(); throw error; }
  }, 40_000);
  afterAll(cleanup);

  async function pollWorker() {
    const { AgentWorker } = await import("@/lib/agent/runtime/agent-worker");
    const { DurableOrchestratorExecutionEngine } = await import("@/lib/agent/runtime/durable-orchestrator-engine");
    const { PostgresRunContextSource } = await import("@/lib/agent/runtime/postgres-run-context-source");
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const worker = new AgentWorker({ runtime, workerId: `fix07-${randomUUID()}`,
      engine: new DurableOrchestratorExecutionEngine({ runtime, contextSource: new PostgresRunContextSource(),
        orchestrate: (input) => agentLoopServer({ systemPrompt: "创建待批简历提案；未审批不得修改正式简历。", messages: input.messages,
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
    throw new Error("FIX-07 worker did not receive the queued run");
  }

  async function naturalProposal(includeMatchingSummary = false) {
    const principal = { userId: `fix07-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-07','active')", [principal.userId]);
    const initialCv = { activeVersion: "v1", versions: { v1: { name: "初版", sections: [
      { id: "skills", title: "技能", content: originalContent },
      ...(includeMatchingSummary ? [{ id: "summary", title: "个人概述", content: originalContent }] : []),
    ] } } };
    await repositories.cv.upsert(principal.userId, initialCv);
    const conversationId = await repositories.sessions.create({ title: "FIX-07", messages: [] }, principal.userId);
    const content = "优化技能板块，给我一个待审批的修改提案";
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const admitted = admitAgentRun({ conversationId, input: { content }, entryHints: { agentId: "resume" } });
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId, input: { content },
      taskType: admitted.taskType!, agentId: admitted.agentId!, contract: admitted.contract! });
    const result = await pollWorker();
    const proposals = await repositories.resumeEditProposals.listPending(principal.userId);
    expect(proposals).toHaveLength(1);
    return { principal, conversationId, run, result, proposal: proposals[0], initialCv };
  }

  it("delivers an independently readable pending proposal without requiring CV application", async () => {
    const fixture = await naturalProposal();
    expect(fixture.result.status).toBe("succeeded");
    const { resumeEditProposalToDTO } = await import("@/lib/agent/resume-edit-proposals");
    const readBack = resumeEditProposalToDTO((await repositories.resumeEditProposals.get(fixture.proposal.id, fixture.principal.userId))!);
    expect(readBack).toMatchObject({ id: fixture.proposal.id, status: "pending", baseVersion: "v1", originalContent, proposedContent,
      patch: { sectionId: "skills", originalContent, proposedContent }, source: { kind: "resume_version", version: "v1", sectionId: "skills" } });
    expect(readBack.baseHash).toMatch(/^fnv1a32:/);
    const storedCv = (await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json;
    expect(storedCv).toEqual(fixture.initialCv);
  }, 30_000);

  async function requestApplication(fixture: Awaited<ReturnType<typeof naturalProposal>>, content = `应用简历修改提案 ${fixture.proposal.id}`) {
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const activeRun = (await runtime.listRuns(fixture.principal, { conversationId: fixture.conversationId, activeOnly: true }))[0];
    const admitted = admitAgentRun({ conversationId: fixture.conversationId, input: { content }, entryHints: { agentId: "resume" }, activeRun });
    let run: import("@/lib/agent/runtime/durable-agent-run").AgentRunSnapshot;
    if (admitted.kind === "continue_current_run") {
      await runtime.submitInput(fixture.principal, activeRun.id, randomUUID(), { content });
      run = activeRun;
    } else {
      run = (await runtime.createRun(fixture.principal, { requestId: randomUUID(), conversationId: fixture.conversationId,
        input: { content }, taskType: admitted.taskType!, agentId: admitted.agentId!, contract: admitted.contract! })).run;
    }
    const result = await pollWorker();
    const { PostgresRunContextSource } = await import("@/lib/agent/runtime/postgres-run-context-source");
    const gates = (await new PostgresRunContextSource().load(fixture.principal, run.id)).gates;
    expect(result.status, JSON.stringify(await runtime.listEvents(fixture.principal, run.id, 0))).toBe("waiting_user");
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({ status: "pending", toolName: "apply_resume_edit_proposal", request: { args: {
      proposalId: fixture.proposal.id, baseVersion: "v1", baseHash: fixture.proposal.base_hash, proposedHash: fixture.proposal.proposed_hash,
    } } });
    return { run, gate: { ...gates[0], id: gates[0].gateId! } };
  }

  it("reloads a natural proposal, consumes the apply input and freezes its exact existing content for approval", async () => {
    const fixture = await naturalProposal();
    const pending = await requestApplication(fixture);
    const inputs = await independent!.query("SELECT status FROM agent_run_inputs WHERE run_id=$1 AND input_type='turn'", [pending.run.id]);
    expect(inputs.rows.map((row) => row.status)).toEqual(["consumed"]);
    expect(await repositories.resumeEditProposals.listPending(fixture.principal.userId)).toHaveLength(1);
    const { parseCvDataJson } = await import("@/lib/agent/resume-edit-proposals");
    expect(parseCvDataJson((await repositories.cv.get(fixture.principal.userId))?.data_json)).toEqual(fixture.initialCv);
    expect((await independent!.query("SELECT tool_name FROM agent_tool_attempts WHERE run_id=$1", [pending.run.id])).rows)
      .toEqual([{ tool_name: "apply_resume_edit_proposal" }]);
  }, 30_000);

  it("approves the frozen proposal exactly once across duplicate browser responses and worker restart", async () => {
    const fixture = await naturalProposal();
    const pending = await requestApplication(fixture);
    const responses = await Promise.all([
      runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "approved"),
      runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "approved"),
    ]);
    expect(responses.map((gate) => gate.status)).toEqual(["approved", "approved"]);
    const result = await pollWorker();
    expect(result.status, JSON.stringify(await runtime.listEvents(fixture.principal, pending.run.id, 0))).toBe("succeeded");
    expect(await repositories.resumeEditProposals.get(fixture.proposal.id, fixture.principal.userId)).toMatchObject({ status: "applied" });
    const cv = (await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json;
    expect(cv.versions[cv.activeVersion].sections[0].content).toBe(proposedContent);
    const attempts = await independent!.query("SELECT status FROM agent_tool_attempts WHERE run_id=$1 AND tool_name='apply_resume_edit_proposal'", [pending.run.id]);
    expect(attempts.rows).toEqual([{ status: "succeeded" }]);
    await runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "approved");
    expect((await runtime.getRun(fixture.principal, pending.run.id))?.status).toBe("succeeded");
  }, 30_000);

  it("denies application without discarding the proposal and rejects approval replay", async () => {
    const fixture = await naturalProposal();
    const pending = await requestApplication(fixture);
    await runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "denied");
    expect((await pollWorker()).status).toBe("cancelled");
    expect(await repositories.resumeEditProposals.get(fixture.proposal.id, fixture.principal.userId)).toMatchObject({ status: "pending" });
    const replay = await runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "approved");
    expect(replay.status).toBe("denied");
    expect((await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json).toEqual(fixture.initialCv);
  }, 30_000);

  it("does not reopen a denied scope when a new tool attempt tries to replay it", async () => {
    const fixture = await naturalProposal();
    const pending = await requestApplication(fixture);
    await runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "denied");
    const claimed = await runtime.claimNextRun({ workerId: `fix07-${randomUUID()}` });
    expect(claimed?.id).toBe(pending.run.id);
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const outcome = await executeGovernedRuntimeTool({ principal: fixture.principal, runId: pending.run.id,
      workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, requestId: randomUUID(),
      toolName: "apply_resume_edit_proposal", args: { proposalId: fixture.proposal.id }, allowlist: ["apply_resume_edit_proposal"] });
    expect(outcome.attempt.status).toBe("denied");
    expect((await independent!.query("SELECT status FROM agent_run_gates WHERE run_id=$1", [pending.run.id])).rows).toEqual([{ status: "denied" }]);
    await runtime.transitionRun({ runId: pending.run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, nextStatus: "failed" });
  }, 30_000);

  it("resolves a short apply utterance from the refreshed persisted proposal", async () => {
    const fixture = await naturalProposal();
    await requestApplication(fixture, "确认，应用这个提案");
  }, 30_000);

  it("rejects a gate response from another owner without exposing or changing the proposal", async () => {
    const fixture = await naturalProposal();
    const pending = await requestApplication(fixture);
    const foreign = { userId: `fix07-${randomUUID()}` };
    await expect(runtime.respondGate(foreign, pending.gate.id, randomUUID(), "approved")).rejects.toThrow("not found");
    expect(await repositories.resumeEditProposals.get(fixture.proposal.id, foreign.userId)).toBeUndefined();
    expect((await independent!.query("SELECT status FROM agent_run_gates WHERE id=$1", [pending.gate.id])).rows).toEqual([{ status: "pending" }]);
    expect((await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json).toEqual(fixture.initialCv);
  }, 30_000);

  it.each(["base version", "candidate content", "target section", "original content", "risk flags"])("blocks an approved proposal when its %s has changed", async (mutation) => {
    const fixture = await naturalProposal(mutation === "target section");
    const pending = await requestApplication(fixture);
    if (mutation === "base version") {
      await repositories.cv.upsert(fixture.principal.userId, { ...fixture.initialCv, activeVersion: "v2", versions: {
        ...fixture.initialCv.versions, v2: { name: "用户后续修改", sections: [{ id: "skills", title: "技能", content: originalContent + "学习Python中。" }] },
      } });
    } else if (mutation === "target section") {
      await independent!.query("UPDATE resume_edit_proposals SET section_id='summary' WHERE id=$1", [fixture.proposal.id]);
    } else if (mutation === "original content") {
      await independent!.query("UPDATE resume_edit_proposals SET original_content='' WHERE id=$1", [fixture.proposal.id]);
    } else if (mutation === "risk flags") {
      await independent!.query("UPDATE resume_edit_proposals SET risk_flags_json='[\"new_risk_requires_review\"]' WHERE id=$1", [fixture.proposal.id]);
    } else {
      const changed = proposedContent + "保持事实边界。";
      const { stableContentHash } = await import("@/lib/agent/verified-action");
      await independent!.query("UPDATE resume_edit_proposals SET proposed_content=$2,proposed_hash=$3 WHERE id=$1", [fixture.proposal.id, changed, stableContentHash(changed)]);
    }
    const before = (await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json;
    await runtime.respondGate(fixture.principal, pending.gate.id, randomUUID(), "approved");
    expect((await pollWorker()).status).toBe("waiting_user");
    expect((await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json).toEqual(before);
    expect(await repositories.resumeEditProposals.get(fixture.proposal.id, fixture.principal.userId)).toMatchObject({ status: "pending" });
    expect((await independent!.query("SELECT tool_name FROM agent_tool_attempts WHERE run_id=$1", [pending.run.id])).rows.every((row) => row.tool_name === "apply_resume_edit_proposal")).toBe(true);
  }, 30_000);

  it.each(["废弃简历修改提案", "确认，废弃简历修改提案", "同意废弃这个提案", "不要了，废弃这个简历修改提案"])("discards a proposal only through its separate explicit approved action: %s", async (command) => {
    const fixture = await naturalProposal();
    const content = `${command} ${fixture.proposal.id}`;
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const admitted = admitAgentRun({ conversationId: fixture.conversationId, input: { content }, entryHints: { agentId: "resume" } });
    const { run } = await runtime.createRun(fixture.principal, { requestId: randomUUID(), conversationId: fixture.conversationId,
      input: { content }, taskType: admitted.taskType!, agentId: admitted.agentId!, contract: admitted.contract! });
    expect((await pollWorker()).status).toBe("waiting_user");
    const { PostgresRunContextSource } = await import("@/lib/agent/runtime/postgres-run-context-source");
    const gates = (await new PostgresRunContextSource().load(fixture.principal, run.id)).gates;
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({ toolName: "discard_resume_edit_proposal", request: { args: { proposalId: fixture.proposal.id } } });
    await runtime.respondGate(fixture.principal, gates[0].gateId!, randomUUID(), "approved");
    expect((await pollWorker()).status).toBe("succeeded");
    expect(await repositories.resumeEditProposals.get(fixture.proposal.id, fixture.principal.userId)).toMatchObject({ status: "discarded" });
    expect((await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json).toEqual(fixture.initialCv);
  }, 30_000);

  it("requires a new exact gate when the pending candidate changes before a new apply request", async () => {
    const fixture = await naturalProposal();
    const pending = await requestApplication(fixture);
    const updatedContent = proposedContent + "保留原始口径。";
    const { stableContentHash } = await import("@/lib/agent/verified-action");
    await independent!.query("UPDATE resume_edit_proposals SET proposed_content=$2,proposed_hash=$3 WHERE id=$1", [fixture.proposal.id, updatedContent, stableContentHash(updatedContent)]);
    await runtime.submitInput(fixture.principal, pending.run.id, randomUUID(), { content: `应用简历修改提案 ${fixture.proposal.id}` });
    expect((await pollWorker()).status).toBe("waiting_user");
    const gates = (await independent!.query("SELECT id,request_json FROM agent_run_gates WHERE run_id=$1 ORDER BY created_at", [pending.run.id])).rows;
    expect(gates).toHaveLength(2);
    expect(gates[0].request_json.args.proposedHash).toBe(fixture.proposal.proposed_hash);
    expect(gates[1].request_json.args.proposedHash).toBe(stableContentHash(updatedContent));
    await runtime.respondGate(fixture.principal, gates[0].id, randomUUID(), "approved");
    expect((await pollWorker()).status).toBe("waiting_user");
    expect((await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json).toEqual(fixture.initialCv);
    await runtime.respondGate(fixture.principal, gates[1].id, randomUUID(), "approved");
    expect((await pollWorker()).status).toBe("succeeded");
    const cv = (await independent!.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.principal.userId])).rows[0].data_json;
    expect(cv.versions[cv.activeVersion].sections[0].content).toBe(updatedContent);
  }, 30_000);

  it("applies at most once when two tabs submit separate apply requests for the same proposal", async () => {
    const fixture = await naturalProposal();
    const first = await requestApplication(fixture);
    const second = await requestApplication(fixture);
    await runtime.respondGate(fixture.principal, first.gate.id, randomUUID(), "approved");
    await runtime.respondGate(fixture.principal, second.gate.id, randomUUID(), "approved");
    expect(second.run.id).toBe(first.run.id);
    expect(second.gate.id).toBe(first.gate.id);
    expect((await pollWorker()).status).toBe("succeeded");
    const successes = await independent!.query("SELECT id FROM agent_tool_attempts WHERE run_id=ANY($1::text[]) AND status='succeeded'", [[first.run.id, second.run.id]]);
    expect(successes.rows).toHaveLength(1);
    expect((await independent!.query("SELECT count(*)::int AS count FROM fix07_cv_writes WHERE user_id=$1", [fixture.principal.userId])).rows[0].count).toBe(1);
    expect(await repositories.resumeEditProposals.get(fixture.proposal.id, fixture.principal.userId)).toMatchObject({ status: "applied" });
  }, 30_000);

  it("rejects a foreign proposal through the governed tool without creating a gate or leaking its contents", async () => {
    const fixture = await naturalProposal();
    const principal = { userId: `fix07-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-07 foreign','active')", [principal.userId]);
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null,
      input: { content: `应用简历修改提案 ${fixture.proposal.id}` }, taskType: "resume_edit", agentId: "resume" });
    const claimed = await runtime.claimNextRun({ workerId: `fix07-${randomUUID()}` });
    expect(claimed?.id).toBe(run.id);
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const outcome = await executeGovernedRuntimeTool({ principal, runId: run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken,
      requestId: randomUUID(), toolName: "apply_resume_edit_proposal", args: { proposalId: fixture.proposal.id }, allowlist: ["apply_resume_edit_proposal"] });
    expect(outcome.attempt.result?.success).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain(originalContent);
    expect(JSON.stringify(outcome)).not.toContain(proposedContent);
    expect((await independent!.query("SELECT id FROM agent_run_gates WHERE run_id=$1", [run.id])).rows).toEqual([]);
    await runtime.transitionRun({ runId: run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, nextStatus: "failed" });
  }, 30_000);

  it.each(["explicit", "inherited"])("does not read or freeze private CV content before a request with %s restrictions is denied", async (restriction) => {
    const fixture = await naturalProposal();
    const { run } = await runtime.createRun(fixture.principal, { requestId: randomUUID(), conversationId: fixture.conversationId,
      input: { content: `不要读取私人资料。应用简历修改提案 ${fixture.proposal.id}` }, taskType: "resume_edit", agentId: "resume" });
    const claimed = await runtime.claimNextRun({ workerId: `fix07-${randomUUID()}` });
    expect(claimed?.id).toBe(run.id);
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const { withAgentReadScope } = await import("@/lib/server/agent-read-scope");
    const { unrestrictedContextReadScope } = await import("@/lib/agent/context-read-scope");
    const restrictedScope = { version: "context-read/v1" as const, allowedSources: [] };
    const execute = () => executeGovernedRuntimeTool({ principal: fixture.principal, runId: run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken,
      requestId: randomUUID(), toolName: "apply_resume_edit_proposal", args: { proposalId: fixture.proposal.id }, allowlist: ["apply_resume_edit_proposal"],
      contextReadScope: restriction === "explicit" ? restrictedScope : unrestrictedContextReadScope() });
    const outcome = restriction === "explicit" ? await execute() : await withAgentReadScope(fixture.principal.userId, restrictedScope, execute);
    expect(outcome.attempt.result?.success).toBe(false);
    expect(outcome.attempt.args).toEqual({ proposalId: fixture.proposal.id });
    await runtime.transitionRun({ runId: run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken, nextStatus: "failed" });
  }, 30_000);
});
