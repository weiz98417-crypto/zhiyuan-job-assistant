import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";
import { PostgresToolAttemptStore } from "@/lib/agent/runtime/postgres-tool-attempt-store";
import { GovernedToolAttemptExecutor } from "@/lib/agent/runtime/governed-tool-attempt";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { agentLoopServer } from "@/lib/agent/loop/server-runner";
import { interviewAgent } from "@/lib/agent/registry/agents/interview-agent";
import { registry } from "@/lib/agent/tools";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { delegateResearch } from "@/lib/agent/tools/action/delegate-research";
import type { GovernedRuntimeToolInput } from "@/lib/agent/runtime/governed-tool-runtime";

const fixtureState = vi.hoisted(() => ({
  runtime: null as DurableAgentRunService | null,
  executor: null as GovernedToolAttemptExecutor | null,
}));

vi.mock("@/lib/agent/runtime/runtime-factory", () => ({
  getDurableAgentRuntime: () => fixtureState.runtime,
  isDurableAgentRuntimeAvailable: () => true,
}));
vi.mock("@/lib/agent/runtime/governed-tool-runtime", () => ({
  executeGovernedRuntimeTool: (input: GovernedRuntimeToolInput) =>
    fixtureState.executor!.execute({ ...input, idempotencyKey: input.requestId }),
}));

let fixture: PostgresFixture;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fixture?.close();
});

describe("LF-53 interview expert collaboration", () => {
  it("runs required evaluate and resume children and consumes both findings in the parent loop", async () => {
    fixture = await createPostgresFixture();
    const userId = "lf53-" + randomUUID();
    await fixture.database.query(
      "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','LF53','active')",
      [userId],
    );
    const principal = { userId };
    const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
    fixtureState.runtime = runtime;
    const content = "请interview主责安排APP-A id2备战；请岗位评估专家实际研究JD2岗位要求和公司重点；请简历专家核对我可用故事；整合成计划并给出处。";
    const allowedTools = ["delegate_research", "get_application_context", "read_file", "get_recent_jd_context", "get_report_detail", "get_profile"];
    const jdSource = "JD_SOURCE: APP-A id2 是杭州业务流程产品助理，核心是需求验收口径、跨职能协作，不是宁波数据运营。";
    const resumeSource = "RESUME_SOURCE: 周报口径核对与FAQ分类是本人可用故事；开发同事负责上线。";
    const applicationContext = {
      application: { id: 2, company: "杭州澄川协作科技有限公司（虚构）", role: "业务流程产品助理", status: "interview" },
      jd: { id: 2, body: jdSource },
      events: [],
    };
    const toolRegistry = new ToolRegistry();
    toolRegistry.register(delegateResearch);
    toolRegistry.register({
      name: "get_application_context",
      description: "Read bound application context",
      category: "query",
      parameters: {},
      handler: async () => ({
        success: true,
        data: applicationContext,
        rawData: applicationContext,
        llmSummary: JSON.stringify(applicationContext),
        uiPayload: { type: "application_context", ...applicationContext },
      }),
      formatResult: () => JSON.stringify(applicationContext),
    });
    toolRegistry.register({
      name: "read_file",
      description: "Read bound resume",
      category: "query",
      parameters: {},
      handler: async () => ({
        success: true,
        data: { content: resumeSource },
        rawData: { content: resumeSource },
        llmSummary: resumeSource,
        uiPayload: { type: "file_content", path: "我的简历", content: resumeSource },
      }),
      formatResult: () => resumeSource,
    });
    toolRegistry.seal();
    fixtureState.executor = new GovernedToolAttemptExecutor(toolRegistry, new PostgresToolAttemptStore(), undefined, runtime);
    const contract = createAgentTaskContract({
      taskType: "interview_coaching",
      target: content,
      routing: { allowedTools },
    });
    const created = await runtime.createRun(principal, {
      requestId: randomUUID(),
      conversationId: null,
      taskType: "interview_coaching",
      agentId: "interview",
      input: { content },
      contract,
    });
    const parent = (await runtime.claimNextRun({ workerId: "lf53-parent" }))!;
    expect(parent.id).toBe(created.run.id);
    await runtime.saveCheckpoint({
      runId: parent.id,
      workerId: parent.ownerId!,
      fencingToken: parent.fencingToken,
      boundary: "before_model",
      context: { conversationMessages: [{ id: "lf53-turn", role: "user", content }] },
      plan: {},
      budgets: {},
      factRefs: [],
    });

    const evaluateFindings = "EVALUATE_FINDING: A岗位更看重需求验收口径与跨职能协作。";
    const resumeFindings = "RESUME_FINDING: 本人可用故事仅限周报流程与FAQ维护，不能升级主导研发。";
    const childEngine = new DurableOrchestratorExecutionEngine({
      runtime,
      researchLoop: async function* (input) {
        const findings = input.agent?.id === "evaluate" ? evaluateFindings : resumeFindings;
        yield {
          type: "text",
          content: JSON.stringify({
            schema: "research-findings/v1",
            findings,
            keyPoints: [findings],
            sourceArtifactIds: ["lf53-turn"],
            limitations: ["合成研究材料，仅用于流程验收。"],
          }),
        };
        yield { type: "done" };
      },
    });
    const stop = new AbortController();
    const childQueue = new AgentWorker({ workerId: "lf53-child", runtime, engine: childEngine })
      .runForever({ signal: stop.signal, concurrency: 1, pollIntervalMs: 5 });

    vi.stubEnv("DEEPSEEK_API_KEY", "fixture-model-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    const parentPrompts: unknown[] = [];
    let parentCalls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      parentCalls += 1;
      parentPrompts.push(JSON.parse(String(init?.body || "{}")));
      const content = parentCalls === 1
        ? "我先给出备战计划。"
        : parentCalls === 2
          ? "岗位研究发现已收到，继续核对简历故事。"
          : `备战计划：${evaluateFindings} ${resumeFindings}`;
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const events = [];
    try {
      for await (const event of agentLoopServer({
        agent: interviewAgent,
        systemPrompt: "为APP-A安排面试备战，只读研究后整合计划。",
        messages: [{ role: "user", content }],
        tools: registry.toOpenAITools(allowedTools, true),
        taskContract: contract,
        executionContext: {
          principal,
          runId: parent.id,
          workerId: parent.ownerId!,
          fencingToken: parent.fencingToken,
          allowlist: allowedTools,
        },
      })) events.push(event);
    } finally {
      stop.abort();
      await childQueue;
    }

    const children = await fixture.database.query(
      "SELECT id, agent_id, status, parent_run_id, contract_json FROM agent_runs WHERE parent_run_id=$1 ORDER BY created_at,id",
      [parent.id],
    );
    expect(children.rows).toEqual([
      expect.objectContaining({ agent_id: "evaluate", status: "succeeded", parent_run_id: parent.id }),
      expect.objectContaining({ agent_id: "resume", status: "succeeded", parent_run_id: parent.id }),
    ]);
    const evaluateChildContract = children.rows.find((row) => row.agent_id === "evaluate")?.contract_json;
    const evaluateSources = typeof evaluateChildContract === "string" ? JSON.parse(evaluateChildContract).sourceContents : evaluateChildContract?.sourceContents;
    expect(evaluateSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: expect.stringContaining(jdSource) }),
    ]));
    const resumeChildContract = children.rows.find((row) => row.agent_id === "resume")?.contract_json;
    const resumeSources = typeof resumeChildContract === "string" ? JSON.parse(resumeChildContract).sourceContents : resumeChildContract?.sourceContents;
    expect(resumeSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: resumeSource }),
    ]));
    const attempts = await fixture.database.query(
      "SELECT tool_name, status FROM agent_tool_attempts WHERE run_id=$1 ORDER BY attempt_sequence",
      [parent.id],
    );
    expect(attempts.rows.map((row) => row.tool_name)).toEqual([
      "get_application_context",
      "delegate_research",
      "read_file",
      "delegate_research",
    ]);
    expect(attempts.rows.every((row) => row.status === "succeeded")).toBe(true);
    const consumed = events.filter((event) => event.type === "subagent.consumed");
    expect(consumed.map((event) => event.agentId).sort()).toEqual(["evaluate", "resume"]);
    expect(parentCalls).toBe(5);
    expect(JSON.stringify(parentPrompts[4])).toContain(evaluateFindings);
    expect(JSON.stringify(parentPrompts[4])).toContain(resumeFindings);
    expect(events.some((event) => event.type === "text" && event.content.includes(evaluateFindings))).toBe(true);
    expect(events.some((event) => event.type === "text" && event.content.includes(resumeFindings))).toBe(true);
  });
});
