import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GovernedRuntimeToolInput } from "@/lib/agent/runtime/governed-tool-runtime";
import type { GovernedToolAttemptOutcome } from "@/lib/agent/runtime/governed-tool-attempt";

const connectionString = process.env.FIX05_DATABASE_URL;
const databaseName = `fix05_binding_${randomUUID().replaceAll("-", "")}`;
let admin: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let artifactDir: string;
let created = false;
let runtime: ReturnType<typeof import("@/lib/agent/runtime/runtime-factory").getDurableAgentRuntime>;
let worker: import("@/lib/agent/runtime/agent-background-job-worker").AgentBackgroundJobWorker;

async function cleanup() {
  vi.restoreAllMocks();
  try {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  } finally {
    try {
      if (created && /^fix05_binding_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    } finally { await admin?.end(); vi.unstubAllEnvs(); }
  }
}

describe.skipIf(!connectionString)("FIX-05 real PostgreSQL, Worker and artifact binding", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "55441" || target.pathname !== "/postgres") {
      throw new Error("FIX-05 requires the dedicated local PostgreSQL fixture on 55441");
    }
    try {
      admin = new Pool({ connectionString: target.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 4 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      await independent.query("UPDATE memory_runtime_gates SET state='open',reason='synthetic FIX-05 fixture'");
      artifactDir = await mkdtemp(path.join(tmpdir(), "fix05-artifacts-"));
      vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "4"); vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
      vi.stubEnv("AGENT_ARTIFACT_DIR", artifactDir); vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix05-provider");
      vi.stubEnv("ZHIPU_API_KEY", "");
      application = await import("@/lib/postgres");
      runtime = (await import("@/lib/agent/runtime/runtime-factory")).getDurableAgentRuntime();
      const { AgentBackgroundJobService } = await import("@/lib/agent/runtime/agent-background-job");
      const { PostgresAgentBackgroundJobStore } = await import("@/lib/agent/runtime/postgres-background-job-store");
      const { AgentBackgroundJobWorker } = await import("@/lib/agent/runtime/agent-background-job-worker");
      const { createBackgroundToolHandlers } = await import("@/lib/agent/runtime/background-tool-handlers");
      const { registry } = await import("@/lib/agent/tools");
      worker = new AgentBackgroundJobWorker({ workerId: "fix05-background", jobs: new AgentBackgroundJobService(new PostgresAgentBackgroundJobStore()),
        handlers: createBackgroundToolHandlers(registry, runtime), maxAttempts: 1 });
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
        if (!String(url).includes("deepseek.com")) throw new Error("Unexpected external request in FIX-05 fixture");
        const body = String(options?.body || "");
        const marker = body.includes("SOURCE_BETA") ? "SOURCE_BETA" : "SOURCE_ALPHA";
        const content = { company: "Fixture Company", role: "Product Manager", overallScore: 4, legitimacy: "high", archetype: "builder",
          scores: { a: 4, b: 4, c: 4, d: 4, e: 4, f: 4, g: 4 }, keywords: [marker],
          blocks: Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((key) => [key, `${marker} ${key} report body with concrete requirements and analysis.`])),
          questions: [{ id: "fixture-q1", category: "behavioral", question: `Explain your experience with ${marker}.`,
            context: `${marker} JD requirements`, storyHint: "Use a specific example" }], risks: [] };
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { headers: { "Content-Type": "application/json" } });
      });
    } catch (error) { await cleanup(); throw error; }
  }, 40_000);
  afterAll(cleanup);

  async function admitted() {
    const principal = { userId: `fix05-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-05','active')", [principal.userId]);
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null, taskType: "general_chat", agentId: "general",
      input: { content: "Analyze the supplied JD and generate a report, a PDF, and an interview question." } });
    const claimed = await runtime.claimNextRun({ workerId: `fix05-worker-${randomUUID()}` });
    expect(claimed?.id).toBe(run.id);
    return { principal, runId: run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken,
      requestId: "one-user-input", allowlist: ["evaluate_jd_full", "download_report_pdf", "generate_interview_questions", "get_recent_jd_context"] };
  }

  async function execute(input: GovernedRuntimeToolInput) {
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    let complete = false;
    let failure: unknown;
    let outcome: GovernedToolAttemptOutcome | undefined;
    const task = executeGovernedRuntimeTool(input).then((value) => { outcome = value; }, (error) => { failure = error; }).finally(() => { complete = true; });
    const deadline = Date.now() + 30_000;
    while (!complete && Date.now() < deadline) {
      await worker.runOnce();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!complete) throw new Error("FIX-05 tool did not finish within the fixture deadline");
    await task;
    if (failure) throw failure;
    return outcome!;
  }

  const jd = (source: string) => `${source}: We are hiring a product manager to own requirements analysis, stakeholder communication, product planning and measurable delivery in an enterprise software team.`;

  it("executes different tools in one input and reads the correct nonempty PDF and question card", async () => {
    const input = await admitted();
    const evaluation = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_ALPHA"), match_resume: false } });
    expect(evaluation.attempt.result, "actual full evaluation receipt").toMatchObject({ success: true, data: { reportReadBackVerified: true } });
    const data = evaluation.attempt.result!.data as Record<string, unknown>;
    const download = await execute({ ...input, toolName: "download_report_pdf", args: { reportNum: data.reportNum } });
    expect(download.attempt.result).toMatchObject({ success: true, uiPayload: { type: "download", reportNum: data.reportNum } });
    const artifact = download.attempt.result!.data as { artifactId: string; sha256: string; size: number };
    const { readExportArtifact } = await import("@/lib/server/export-artifact-service");
    const file = await readExportArtifact(input.principal, artifact.artifactId);
    expect(file!.bytes.length).toBeGreaterThan(1000);
    expect(createHash("sha256").update(file!.bytes).digest("hex")).toBe(artifact.sha256);
    const { extractPdfText } = await import("@/lib/server/document-extraction/pdf-text");
    expect(await extractPdfText(file!.bytes)).toContain("SOURCE_ALPHA");
    expect(await readExportArtifact({ userId: "foreign-owner" }, artifact.artifactId)).toBeNull();
    const questions = await execute({ ...input, toolName: "generate_interview_questions", args: { jdText: jd("SOURCE_ALPHA"), cvText: "Experience delivering enterprise products", company: "Fixture Company", role: "Product Manager" } });
    expect(questions.attempt.result).toMatchObject({ success: true, uiPayload: { type: "interview_questions", questions: [expect.objectContaining({ question: expect.stringContaining("SOURCE_ALPHA") })] } });
    await independent!.query("UPDATE agent_tool_attempts SET result_json=jsonb_set(result_json,'{uiPayload,company}','\"WRONG_COMPANY\"') WHERE id=$1", [questions.attempt.id]);
    const wrongQuestion = await execute({ ...input, toolName: "generate_interview_questions", args: { jdText: jd("SOURCE_ALPHA"), cvText: "Experience delivering enterprise products", company: "Fixture Company", role: "Product Manager" } });
    expect(wrongQuestion.attempt.result?.success).toBe(false);
    expect(JSON.stringify(wrongQuestion.attempt.result)).not.toContain("WRONG_COMPANY");
    const persisted = (await independent!.query("SELECT tool_name,result_json FROM agent_tool_attempts WHERE run_id=$1 ORDER BY attempt_sequence", [input.runId])).rows;
    expect(persisted.map((row) => row.tool_name)).toEqual(["evaluate_jd_full", "download_report_pdf", "generate_interview_questions"]);
    expect(new Set(persisted.map((row) => row.result_json.binding.attemptId)).size).toBe(3);
    const { GovernedToolAttemptExecutor } = await import("@/lib/agent/runtime/governed-tool-attempt");
    const { PostgresToolAttemptStore } = await import("@/lib/agent/runtime/postgres-tool-attempt-store");
    const { registry } = await import("@/lib/agent/tools");
    const restored = await new GovernedToolAttemptExecutor(registry, new PostgresToolAttemptStore()).execute({ ...input,
      toolName: "download_report_pdf", args: { reportNum: data.reportNum }, idempotencyKey: input.requestId });
    expect(restored.attempt.id).toBe(download.attempt.id);
    await unlink(path.join(artifactDir, `${artifact.artifactId}.pdf`));
    const missing = await execute({ ...input, toolName: "download_report_pdf", args: { reportNum: data.reportNum } });
    expect(missing.attempt.result?.success).toBe(false);
    expect(missing.runDirective).toBe("recover");
    expect(JSON.stringify(missing.attempt.result)).not.toContain(artifact.artifactId);
    const { PostgresRunContextSource } = await import("@/lib/agent/runtime/postgres-run-context-source");
    const context = await new PostgresRunContextSource().load(input.principal, input.runId);
    expect(context.factRefs.map((ref) => ref.id)).not.toContain(download.attempt.id);
  }, 40_000);

  it("keeps concurrent same-name calls tied to their source report and rejects foreign owners", async () => {
    const input = await admitted();
    const first = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_ALPHA"), match_resume: false } });
    const second = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_BETA"), match_resume: false } });
    const firstNum = (first.attempt.result!.data as Record<string, unknown>).reportNum;
    const secondNum = (second.attempt.result!.data as Record<string, unknown>).reportNum;
    expect(firstNum).not.toBe(secondNum);
    const downloads = await Promise.all([firstNum, secondNum].map((reportNum) => execute({ ...input, toolName: "download_report_pdf", args: { reportNum } })));
    expect(downloads.map((outcome) => (outcome.attempt.result!.data as Record<string, unknown>).reportNum)).toEqual([firstNum, secondNum]);
    expect(downloads[0].attempt.id).not.toBe(downloads[1].attempt.id);
    const { readExportArtifact } = await import("@/lib/server/export-artifact-service");
    const { extractPdfText } = await import("@/lib/server/document-extraction/pdf-text");
    for (const [index, outcome] of downloads.entries()) {
      const artifact = outcome.attempt.result!.data as { artifactId: string };
      const file = await readExportArtifact(input.principal, artifact.artifactId);
      const text = await extractPdfText(file!.bytes);
      expect(text).toContain(index === 0 ? "SOURCE_ALPHA" : "SOURCE_BETA");
      expect(text).not.toContain(index === 0 ? "SOURCE_BETA" : "SOURCE_ALPHA");
    }
    await expect(execute({ ...input, principal: { userId: "foreign-owner" }, toolName: "download_report_pdf", args: { reportNum: firstNum } })).rejects.toThrow("Agent Run not found");
    await independent!.query("UPDATE agent_tool_attempts SET result_json=jsonb_set(result_json,'{binding,attemptId}','\"wrong-attempt\"') WHERE id=$1", [downloads[0].attempt.id]);
    const corrupt = await execute({ ...input, toolName: "download_report_pdf", args: { reportNum: firstNum } });
    expect(corrupt.attempt.result?.success).toBe(false);
    expect(corrupt.runDirective).toBe("recover");
  }, 40_000);

  it("feeds each actual receipt into the parent model with the correct call and attempt identity", async () => {
    const input = await admitted();
    const evaluation = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_ALPHA"), match_resume: false } });
    const reportNum = (evaluation.attempt.result!.data as Record<string, unknown>).reportNum;
    const provider = vi.mocked(globalThis.fetch);
    const original = provider.getMockImplementation()!;
    const modelRequests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    provider.mockImplementation(async (url, options) => {
      const body = JSON.parse(String(options?.body));
      if (!body.stream) return original(url, options);
      modelRequests.push(body);
      const delta = modelRequests.length === 1 ? { tool_calls: [
        { index: 0, id: "call-jd", function: { name: "get_recent_jd_context", arguments: JSON.stringify({ reportNum }) } },
        { index: 1, id: "call-report", function: { name: "get_report_detail", arguments: JSON.stringify({ reportNum }) } },
      ] } : { content: "SOURCE_ALPHA 的报告与原始 JD 已核对，可以继续讨论这份报告。" };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    });
    try {
      const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
      const { registry } = await import("@/lib/agent/tools");
      const allowed = ["get_recent_jd_context", "get_report_detail"];
      const events = [];
      for await (const event of agentLoopServer({ systemPrompt: "Read both the source JD and saved report before answering.",
        messages: [{ role: "user", content: `请读取报告${reportNum}和对应JD，先核对来源。` }],
        tools: registry.toOpenAITools(allowed, true), executionContext: { ...input, allowlist: allowed } })) events.push(event);
      const results = events.filter((event) => event.type === "tool_result");
      expect(results).toHaveLength(2);
      expect(results.map((event) => event.toolCallId)).toEqual(["call-jd", "call-report"]);
      expect(results.map((event) => event.success)).toEqual([true, true]);
      expect(results[0].binding?.attemptId).not.toBe(results[1].binding?.attemptId);
      expect(results[1].uiPayload?.type).toBe("report_blocks");
      const consumed = modelRequests[1].messages.filter((message) => message.content?.includes("<!-- tool:"));
      expect(consumed).toHaveLength(2);
      expect(consumed[0].content).toContain("SOURCE_ALPHA");
      expect(consumed[1].content).toContain(String(reportNum));
      expect(events.some((event) => event.type === "text" && event.content.includes("SOURCE_ALPHA"))).toBe(true);
    } finally { provider.mockImplementation(original); }
  }, 40_000);

  it("recovers a matching pre-upgrade receipt without repeating its write and rejects corrupt stored inputs", async () => {
    const input = await admitted();
    const args = { jd_text: jd("SOURCE_ALPHA"), match_resume: false };
    const first = await execute({ ...input, toolName: "evaluate_jd_full", args });
    expect(first.attempt.result?.success).toBe(true);
    await independent!.query("UPDATE agent_tool_attempts SET idempotency_key=$2,result_json=result_json-'binding' WHERE id=$1", [first.attempt.id, input.requestId]);
    const before = (await independent!.query("SELECT count(*)::int AS count FROM reports WHERE user_id=$1", [input.principal.userId])).rows[0].count;
    const restored = await execute({ ...input, toolName: "evaluate_jd_full", args });
    expect(restored.attempt.id).toBe(first.attempt.id);
    expect(restored.attempt.result?.success).toBe(true);
    expect((await independent!.query("SELECT count(*)::int AS count FROM reports WHERE user_id=$1", [input.principal.userId])).rows[0].count).toBe(before);
    await independent!.query("UPDATE agent_tool_attempts SET input_json='{}'::jsonb WHERE id=$1", [first.attempt.id]);
    await expect(execute({ ...input, toolName: "evaluate_jd_full", args })).rejects.toThrow("identity mismatch");
    expect((await independent!.query("SELECT count(*)::int AS count FROM reports WHERE user_id=$1", [input.principal.userId])).rows[0].count).toBe(before);
  }, 40_000);

  it("rejects a same-owner PDF from another report and a swapped evaluation card body", async () => {
    const input = await admitted();
    const first = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_ALPHA"), match_resume: false } });
    const second = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_BETA"), match_resume: false } });
    const firstData = first.attempt.result!.data as Record<string, unknown>;
    const secondData = second.attempt.result!.data as Record<string, unknown>;
    const firstPdf = await execute({ ...input, toolName: "download_report_pdf", args: { reportNum: firstData.reportNum } });
    const secondPdf = await execute({ ...input, toolName: "download_report_pdf", args: { reportNum: secondData.reportNum } });
    const swapped: Record<string, unknown> = { ...(secondPdf.attempt.result!.data as Record<string, unknown>), reportNum: firstData.reportNum };
    await independent!.query("UPDATE agent_tool_attempts SET result_json=$2::jsonb WHERE id=$1", [firstPdf.attempt.id,
      { success: true, data: swapped, uiPayload: { type: "download", ...swapped }, binding: firstPdf.attempt.result!.binding }]);
    const wrongPdf = await execute({ ...input, toolName: "download_report_pdf", args: { reportNum: firstData.reportNum } });
    expect(wrongPdf.attempt.result?.success).toBe(false);
    expect(JSON.stringify(wrongPdf.attempt.result)).not.toContain(String(swapped.artifactId));
    await independent!.query("UPDATE agent_tool_attempts SET result_json=$2::jsonb WHERE id=$1", [first.attempt.id,
      { ...first.attempt.result, uiPayload: { type: "report_blocks", reportNum: firstData.reportNum, blocks: secondData.blocks } }]);
    const wrongCard = await execute({ ...input, toolName: "evaluate_jd_full", args: { jd_text: jd("SOURCE_ALPHA"), match_resume: false } });
    expect(wrongCard.attempt.result?.success).toBe(false);
    expect(JSON.stringify(wrongCard.attempt.result)).not.toContain("SOURCE_BETA");
  }, 40_000);
});
