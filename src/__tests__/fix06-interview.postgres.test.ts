import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX06_DATABASE_URL;
const databaseName = `fix06_interview_${randomUUID().replaceAll("-", "")}`;
let admin: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let service: typeof import("@/lib/server/interview-analysis-service");
let created = false;
let cleaned = false;
const candidateAnswer = "我分析需求并编写SQL，建立逐项数据校验，独立提供查询和复核记录，周报从5小时缩短至2小时，也将异常记录交给团队讨论。";

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  vi.restoreAllMocks();
  service?.setInterviewServiceOverridesForTests({ rubricCompletion: undefined, followUpCompletion: undefined, bankCompletion: undefined });
  try {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
  } finally {
    try {
      if (created && /^fix06_interview_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    } finally { await admin?.end(); vi.unstubAllEnvs(); }
  }
}

describe.skipIf(!connectionString)("FIX-06 real PostgreSQL interview and trend boundaries", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || !["55441", "45441"].includes(target.port) || target.pathname !== "/postgres") {
      throw new Error("FIX-06 requires the dedicated local PostgreSQL fixture on 55441 or 45441");
    }
    try {
      admin = new Pool({ connectionString: target.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 4 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      await independent.query("UPDATE memory_runtime_gates SET state='open',reason='synthetic FIX-06 fixture'");
      vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "4"); vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
      vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix06-provider"); vi.stubEnv("ZHIPU_API_KEY", "");
      application = await import("@/lib/postgres");
      service = await import("@/lib/server/interview-analysis-service");
      const questionResponse = JSON.stringify({ primaryTask: "interview_coaching", confidence: "high",
        questions: [{ category: "technical", question: "请介绍你如何执行SQL质量校验。", source: "jd" }] });
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (!String(url).includes("deepseek.com")) throw new Error("Unexpected external request in FIX-06 fixture");
        return new Response(JSON.stringify({ choices: [{ message: { content: questionResponse } }] }), { headers: { "Content-Type": "application/json" } });
      });
      service.setInterviewServiceOverridesForTests({
        bankCompletion: async () => ({ text: questionResponse }),
        followUpCompletion: async () => ({ text: '{"needsFollowUp":false}' }),
        rubricCompletion: async () => ({ text: JSON.stringify({
          bands: { structure: 1, specificity: 1, highlight: 1, timing: 1 }, overallBand: 1,
          evidence: { structure: "我分析需求并编写SQL", specificity: "周报从5小时缩短至2小时", highlight: "独立提供查询和复核记录", timing: "将异常记录交给团队讨论" },
          states: { structure: "did_not_articulate", specificity: "none", highlight: "none", timing: "none" },
          review: { effectiveEvidence: "有个人动作与结果", mainGaps: "需说明决策依据", stateVerdict: "本轮未讲清决策", betterStructure: "按背景、行动、结果展开" },
        }) }),
      });
    } catch (error) { await cleanup(); throw error; }
  }, 40_000);
  afterAll(cleanup);

  async function owner() {
    const principal = { userId: `fix06-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-06','active')", [principal.userId]);
    return principal;
  }

  it("only admits trends after three completed evidence-backed sessions and excludes forged historical rows", async () => {
    const principal = await owner();
    const { recordWeaknessEvent } = await import("@/lib/server/interview-trend");
    const forged = await recordWeaknessEvent({ ...principal, sessionSurrogate: "sess:999999", dimension: "structure", band: 1, topic: "general" });
    expect(forged).toMatchObject({ recorded: false, trendEmitted: false, reason: "unverified_session" });
    await independent!.query("INSERT INTO interview_weakness_events(user_id,session_surrogate,dimension,topic,band) VALUES($1,'sess:999999','structure','general',1)", [principal.userId]);
    const sessionIds: string[] = [];
    for (let scene = 0; scene < 3; scene += 1) {
      const started = await service.handleInterviewSessionTurnForAgent(principal, { company: "甲公司", role: "数据产品经理", requestKey: `trend-start-${scene}` });
      sessionIds.push(started.sessionId);
      await service.handleInterviewSessionTurnForAgent(principal, { sessionId: started.sessionId, answer: candidateAnswer, requestKey: `trend-answer-${scene}` });
      const beforeFinish = await independent!.query("SELECT count(*)::int AS count FROM interview_weakness_events WHERE user_id=$1 AND session_surrogate=$2", [principal.userId, `sess:${started.sessionId}`]);
      expect(beforeFinish.rows[0].count).toBe(0);
      await service.handleInterviewSessionTurnForAgent(principal, { sessionId: started.sessionId, answer: "结束面试", requestKey: `trend-end-${scene}` });
      const candidates = await independent!.query("SELECT * FROM memory_admission_candidates WHERE user_id=$1 AND predicate='interview_weakness_trend'", [principal.userId]);
      if (scene < 2) expect(candidates.rows).toHaveLength(0);
      else expect(candidates.rows).toHaveLength(4);
    }
    const active = await independent!.query("SELECT * FROM memory_facts WHERE user_id=$1 AND predicate='interview_weakness_trend' AND invalid_at IS NULL", [principal.userId]);
    expect(active.rows).toHaveLength(0);
    const events = await independent!.query("SELECT DISTINCT session_surrogate FROM interview_weakness_events WHERE user_id=$1", [principal.userId]);
    expect(events.rows.map((row) => row.session_surrogate).sort()).toEqual([...sessionIds.map((id) => `sess:${id}`), "sess:999999"].sort());
  });

  it.each(["natural", "prepared", "empty"])("keeps one %s interview Run waiting through controls, restart and answers until recap", async (entry) => {
    const principal = await owner();
    const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    const { buildInterviewPlanSnapshot, createInterviewState, projectDurableInterviewEngineState } = await import("@/lib/agent/interview-session-state");
    const prepared = entry === "prepared" ? createInterviewState(buildInterviewPlanSnapshot({
      jd: { id: 7, company: "甲公司", role: "数据产品经理", body: "本场SQL要求" } as never,
      resumeText: "本人数据项目", mode: "project-review", difficulty: "pressure", allowFollowUps: false,
    })) : undefined;
    const conversationId = await repositories.sessions.create({ title: "FIX06 Worker", messages: [], ...(prepared ? { interviewState: prepared } : {}) }, principal.userId);
    const runtime = (await import("@/lib/agent/runtime/runtime-factory")).getDurableAgentRuntime();
    const { DurableOrchestratorExecutionEngine } = await import("@/lib/agent/runtime/durable-orchestrator-engine");
    const { AgentWorker } = await import("@/lib/agent/runtime/agent-worker");
    const { createAgentTaskContract } = await import("@/lib/agent/task-contract");
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const createdRun = await runtime.createRun(principal, { requestId: `${entry}-worker-start`, conversationId, agentId: "interview", taskType: "interview_coaching",
      input: { content: "开始模拟面试" }, contract: createAgentTaskContract({ taskType: "interview_coaching", target: "甲公司数据产品经理模拟面试" }) });
    const makeWorker = (suffix: string) => new AgentWorker({ runtime, workerId: `${entry}-${suffix}`, engine: new DurableOrchestratorExecutionEngine({ runtime,
      orchestrate: async function* (input) {
        const stored = (await repositories.sessions.get(conversationId, principal.userId))?.interview_state_json;
        const state = typeof stored === "string" ? JSON.parse(stored) : stored;
        if (!state || Object.keys(state).length === 0) {
          const args = { company: "甲公司", role: "数据产品经理", jdText: "本场SQL要求", cvText: "本人数据项目" };
          yield { type: "tool_call", name: "start_interview_session", params: args, toolCallId: "start-call" };
          const receipt = await executeGovernedRuntimeTool({ principal, runId: input.runId, conversationId,
            workerId: input.workerId, fencingToken: input.fencingToken, requestId: input.requestId,
            toolName: "start_interview_session", args, allowlist: ["start_interview_session"] });
          const result = receipt.attempt.result!;
          yield { type: "tool_result", name: "start_interview_session", toolCallId: "start-call", binding: result.binding,
            success: result.success, data: result.data, result: JSON.stringify(result.data) };
          yield { type: "text", content: String((result.data as { question: string }).question) };
          return;
        }
        yield* agentLoopServer({ systemPrompt: "继续当前模拟面试", messages: input.messages, taskContract: input.taskContract,
          interviewRebindResolution: input.interviewRebindAction,
          executionContext: { principal, conversationId, runId: input.runId, requestId: input.requestId,
            workerId: input.workerId, fencingToken: input.fencingToken, allowlist: [] } });
      },
    }) });
    const pollWorker = async (suffix: string) => {
      const worker = makeWorker(suffix);
      for (let poll = 0; poll < 20; poll += 1) {
        const result = await worker.runOnce();
        if (result) return result;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return null;
    };
    const firstResult = await pollWorker("first");
    expect(firstResult?.status, JSON.stringify(await runtime.listEvents(principal, createdRun.run.id, 0))).toBe("waiting_user");
    const initial = (await independent!.query("SELECT interview_state_json FROM sessions WHERE id=$1 AND user_id=$2", [conversationId, principal.userId])).rows[0].interview_state_json;
    expect(initial.questions).toHaveLength(1);
    expect(initial.currentQuestion.text.trim().length).toBeGreaterThan(5);
    if (entry === "empty") {
      await runtime.submitInput(principal, createdRun.run.id, `${entry}-finish`, { content: "结束面试" });
      expect((await pollWorker("cancelled"))?.status).toBe("cancelled");
      const ended = (await independent!.query("SELECT interview_state_json FROM sessions WHERE id=$1", [conversationId])).rows[0].interview_state_json;
      expect(ended.answers).toEqual([]);
      expect(ended.questions).toHaveLength(1);
      expect(projectDurableInterviewEngineState(ended)?.recap).toBeUndefined();
      return;
    }
    for (const [index, content] of ["可以给我一个示例吗？", "你是根据哪份JD和简历出题的？", "麦克风权限被拒绝了，改用文字回答吧", "暂停面试", "跳过这题", "暂停面试", "继续面试", candidateAnswer].entries()) {
      await runtime.submitInput(principal, createdRun.run.id, `${entry}-input-${index}`, { content });
      const restored = await pollWorker(`restored-${index}`);
      expect(restored?.status, `${content}: ${JSON.stringify(await runtime.getRun(principal, createdRun.run.id))}`).toBe("waiting_user");
      if (content === "跳过这题") {
        const skipped = (await independent!.query("SELECT interview_state_json FROM sessions WHERE id=$1", [conversationId])).rows[0].interview_state_json;
        expect(skipped.status).toBe("active");
        expect(skipped.currentQuestion.id).not.toBe(initial.currentQuestion.id);
        expect(skipped.answers).toEqual([]);
      }
    }
    await runtime.submitInput(principal, createdRun.run.id, `${entry}-finish`, { content: "结束面试" });
    expect((await pollWorker("finish"))?.status).toBe("succeeded");
    const final = (await independent!.query("SELECT * FROM sessions WHERE id=$1 AND user_id=$2", [conversationId, principal.userId])).rows[0];
    expect(final.interview_state_json.sourceBinding).toEqual(initial.sourceBinding);
    expect(final.interview_state_json.answers).toHaveLength(1);
    expect(projectDurableInterviewEngineState(final.interview_state_json)?.recap?.questionFeedback?.some((feedback) => feedback.answerExcerpt?.includes("SQL"))).toBe(true);
    expect(JSON.stringify(final.interview_state_json.answers)).not.toContain("麦克风");
    expect(JSON.stringify(final.interview_state_json.answers)).not.toContain("示例");
    expect((await runtime.getRun(principal, createdRun.run.id))?.status).toBe("succeeded");
  });

  it("reports polluted answers and every linked memory artifact without changing data or exposing another owner", async () => {
    const principal = await owner();
    const other = await owner();
    const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    const state = { status: "completed", phase: "done", questions: [{ id: "q1", text: "项目经历" }], answers: [{
      questionId: "q1", question: "项目经历", answer: "给个示例", primaryAnswer: "给个示例", score: 2, followups: [],
    }] };
    const sessionId = await repositories.sessions.create({ interviewState: state }, principal.userId);
    const legacySessionId = await repositories.sessions.create({ interviewState: {
      status: "completed", questionGraph: [{ id: "old-q1", question: "项目经历", answerTurnIds: ["old-u1"] }],
      transcript: [{ id: "old-u1", role: "user", content: "给个示例", questionNodeId: "old-q1" }],
      scoreArtifacts: [{ id: "old-score", questionNodeId: "old-q1", answerTurnIds: ["old-u1"], score: { overall: 1 } }],
    } }, principal.userId);
    const harmlessSessionId = await repositories.sessions.create({ interviewState: {
      questionGraph: [{ id: "old-q2", question: "项目经历", answerTurnIds: [] }],
      transcript: [{ id: "help-u1", role: "user", content: "给个示例", questionNodeId: "old-q2" }], scoreArtifacts: [],
    } }, principal.userId);
    await repositories.sessions.create({ interviewState: state }, other.userId);
    await independent!.query("INSERT INTO interview_weakness_events(user_id,session_surrogate,dimension,band) VALUES($1,$2,'structure',0)", [principal.userId, `sess:${sessionId}`]);
    const episodeId = (await independent!.query("INSERT INTO memory_episodes(user_id,source_type,source_id,content_json) VALUES($1,'interview','old-trend','{}') RETURNING id", [principal.userId])).rows[0].id;
    const factId = (await independent!.query("INSERT INTO memory_facts(user_id,subject,predicate,object_json,canonical_text,source_episode_id) VALUES($1,'test','interview_weakness_trend','{}','PRIVATE_ANSWER_SENTINEL',$2) RETURNING id", [principal.userId, episodeId])).rows[0].id;
    await independent!.query("INSERT INTO memory_admission_candidates(user_id,kind,partition,subject,predicate,object_json,canonical_text,source_type,source_id,sensitivity,expires_at,fact_id) VALUES($1,'conversation','core','test','interview_weakness_trend','{}','PRIVATE_ANSWER_SENTINEL','interview','old-trend','none',now()+interval '1 day',$2)", [principal.userId, factId]);
    await independent!.query("INSERT INTO memory_fact_chunks(fact_id,user_id,content) VALUES($1,$2,'PRIVATE_ANSWER_SENTINEL')", [factId, principal.userId]);
    const entityId = (await independent!.query("INSERT INTO memory_entities(user_id,partition,entity_key,summary) VALUES($1,'core','old-trend','PRIVATE_ANSWER_SENTINEL') RETURNING id", [principal.userId])).rows[0].id;
    const blockId = (await independent!.query("INSERT INTO profile_blocks(user_id,topic,sub_topic,value_json) VALUES($1,'interview','old-trend','{}') RETURNING id", [principal.userId])).rows[0].id;
    await independent!.query("INSERT INTO memory_entity_facts(entity_id,fact_id) VALUES($1,$2)", [entityId, factId]);
    await independent!.query("INSERT INTO memory_profile_block_facts(profile_block_id,fact_id) VALUES($1,$2)", [blockId, factId]);
    const snapshot = async () => (await independent!.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(row)) FROM sessions row) AS sessions,
      (SELECT jsonb_agg(to_jsonb(row)) FROM interview_weakness_events row) AS weaknesses,
      (SELECT jsonb_agg(to_jsonb(row)) FROM memory_admission_candidates row) AS candidates,
      (SELECT jsonb_agg(to_jsonb(row)) FROM memory_facts row) AS facts,
      (SELECT jsonb_agg(to_jsonb(row)) FROM memory_fact_chunks row) AS chunks,
      (SELECT jsonb_agg(to_jsonb(row)) FROM memory_episodes row) AS episodes,
      (SELECT jsonb_agg(to_jsonb(row)) FROM memory_entities row) AS entities,
      (SELECT jsonb_agg(to_jsonb(row)) FROM profile_blocks row) AS blocks`)).rows[0];
    const before = await snapshot();
    const { auditInterviewEvidence } = await import("@/lib/server/interview-evidence-audit");
    const report = await auditInterviewEvidence(independent!, principal);
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: "sessions", id: String(sessionId), reasons: expect.arrayContaining(["control_in_answer"]) }),
      expect.objectContaining({ table: "sessions", id: String(legacySessionId), reasons: expect.arrayContaining(["legacy_state_requires_review", "control_in_answer", "legacy_score_requires_review"]) }),
      expect.objectContaining({ table: "interview_weakness_events", reasons: ["unverified_completed_session"] }),
      expect.objectContaining({ table: "memory_admission_candidates", reasons: ["unverified_trend_sources"] }),
      expect.objectContaining({ table: "memory_facts", id: String(factId) }),
      expect.objectContaining({ table: "memory_fact_chunks", id: `${factId}:0` }),
      expect.objectContaining({ table: "memory_episodes", id: String(episodeId) }),
      expect.objectContaining({ table: "memory_entities", id: String(entityId) }),
      expect.objectContaining({ table: "profile_blocks", id: String(blockId) }),
    ]));
    expect(JSON.stringify(report)).not.toContain("PRIVATE_ANSWER_SENTINEL");
    expect(JSON.stringify(report)).not.toContain(other.userId);
    expect(report.findings.find((finding) => finding.table === "sessions" && finding.id === String(harmlessSessionId))?.reasons).not.toContain("control_in_answer");
    expect(await snapshot()).toEqual(before);
    expect(await auditInterviewEvidence(independent!, principal)).toEqual(report);
    const cliReport = JSON.parse(execFileSync(process.execPath, ["scripts/audit-interview-evidence.mjs", "--owner", principal.userId], {
      encoding: "utf8", env: { ...process.env }, timeout: 15_000,
    }));
    expect(cliReport.findings).toEqual(report.findings);
    expect(cliReport.readOnly).toBe(true);
    expect(await snapshot()).toEqual(before);
  });
});
