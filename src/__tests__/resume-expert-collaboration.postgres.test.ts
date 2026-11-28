import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";
import { PostgresToolAttemptStore } from "@/lib/agent/runtime/postgres-tool-attempt-store";
import { GovernedToolAttemptExecutor } from "@/lib/agent/runtime/governed-tool-attempt";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { agentLoopServer } from "@/lib/agent/loop/server-runner";
import { resumeAgent } from "@/lib/agent/registry/agents/resume-agent";
import { registry } from "@/lib/agent/tools";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { delegateResearch } from "@/lib/agent/tools/action/delegate-research";
import { readBaseResumeDraft } from "@/lib/agent/tools/query/read-base-resume-draft";
import { reviseBaseResumeDraft } from "@/lib/agent/tools/action/revise-base-resume-draft";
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

describe("LF-36 resume expert collaboration", () => {
  it("consumes evaluate findings in a persisted A draft revision without changing the formal CV", async () => {
    fixture = await createPostgresFixture();
    const userId = "lf36-" + randomUUID();
    await fixture.database.query(
      "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','LF36','active')",
      [userId],
    );
    const principal = { userId };
    const artifactId = "draft_artifact_base_cv_lf36";
    const originalText = "- 参与商家服务周报流程改进\n- 访谈3位使用者、梳理需求\n- 我不是独立主导研发";
    const revisedText = "- 参与商家服务周报流程改进的需求梳理与使用者访谈\n- 访谈3位使用者、梳理需求\n- 我不是独立主导研发";
    const formalCv = { activeVersion: "v1", versions: { v1: { name: "正式简历", sections: [{ id: "experience", title: "工作经历", content: originalText }] } } };
    await fixture.database.query(
      "INSERT INTO cv_data(user_id,data_json,write_revision) VALUES($1,$2::jsonb,'formal-before')",
      [userId, JSON.stringify(formalCv)],
    );
    await fixture.database.query(
      `INSERT INTO resume_drafts(id,user_id,artifact_id,variant_id,title,status,base_version,base_hash,patches_json,content_json,integrity_json)
       VALUES($1,$2,$3,'experience','工作经历','draft','base-v1','seed-hash','[]'::jsonb,$4::jsonb,'{}'::jsonb)`,
      [randomUUID(), userId, artifactId, JSON.stringify({ sectionId: "experience", label: "工作经历", content: originalText, source: "approved_profile_fields" })],
    );

    const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
    fixtureState.runtime = runtime;
    const content = "请resume主责基于APP-A id2/JD2/报告3生成A定向草稿；请岗位评估专家实际解释硬门槛、缺证据和表述夸大风险；收到结论后，把结论写进基础稿 draft_artifact_base_cv_lf36 的工作经历修改理由并生成草稿；只改有事实依据的表达，不应用正式简历。";
    const admitted = admitAgentRun({ conversationId: null, input: { content } });
    expect(admitted.taskType).toBe("resume_edit");
    const contract = admitted.contract!;
    expect(contract.routing?.allowedTools).toEqual(expect.arrayContaining([
      "delegate_research",
      "get_application_context",
      "read_base_resume_draft",
      "revise_base_resume_draft",
    ]));
    const jdSource = "JD_SOURCE: APP-A id2 是杭州业务流程产品助理，核心是需求验收口径与跨职能协作。";
    const applicationContext = {
      application: { id: 2, company: "杭州澄川协作科技有限公司（虚构）", role: "业务流程产品助理", status: "interview" },
      jd: { id: 2, body: jdSource },
      events: [],
    };
    const toolRegistry = new ToolRegistry();
    toolRegistry.register(delegateResearch);
    toolRegistry.register(readBaseResumeDraft);
    toolRegistry.register(reviseBaseResumeDraft);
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
        data: { content: originalText },
        rawData: { content: originalText },
        llmSummary: originalText,
        uiPayload: { type: "file_content", path: "我的简历", content: originalText },
      }),
      formatResult: () => originalText,
    });
    toolRegistry.seal();
    fixtureState.executor = new GovernedToolAttemptExecutor(toolRegistry, new PostgresToolAttemptStore(), undefined, runtime);

    const created = await runtime.createRun(principal, {
      requestId: randomUUID(),
      conversationId: null,
      taskType: admitted.taskType!,
      agentId: admitted.agentId!,
      input: { content },
      contract,
    });
    const parent = (await runtime.claimNextRun({ workerId: "lf36-parent" }))!;
    expect(parent.id).toBe(created.run.id);
    await runtime.saveCheckpoint({
      runId: parent.id,
      workerId: parent.ownerId!,
      fencingToken: parent.fencingToken,
      boundary: "before_model",
      context: { conversationMessages: [{ id: "lf36-turn", role: "user", content }] },
      plan: {},
      budgets: {},
      factRefs: [],
    });

    const evaluateFindings = "EVALUATE_FINDING: 修改理由必须引用需求验收口径与跨职能协作，不得升级本人贡献。";
    const childEngine = new DurableOrchestratorExecutionEngine({
      runtime,
      researchLoop: async function* () {
        yield {
          type: "text",
          content: JSON.stringify({
            schema: "research-findings/v1",
            findings: evaluateFindings,
            keyPoints: [evaluateFindings],
            sourceArtifactIds: ["lf36-turn"],
            limitations: ["合成研究材料，仅用于流程验收。"],
          }),
        };
        yield { type: "done" };
      },
    });
    const stop = new AbortController();
    const childQueue = new AgentWorker({ workerId: "lf36-child", runtime, engine: childEngine })
      .runForever({ signal: stop.signal, concurrency: 1, pollIntervalMs: 5 });

    vi.stubEnv("DEEPSEEK_API_KEY", "fixture-model-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    let parentCalls = 0;
    const fetchMock = vi.fn(async () => {
      parentCalls += 1;
      const delta = parentCalls <= 2
        ? { content: parentCalls === 1 ? "先读取申请与岗位来源。" : "专家结论已收到，准备修改草稿。" }
        : parentCalls === 3
          ? { tool_calls: [{ index: 0, id: "lf36-read", function: { name: "read_base_resume_draft", arguments: JSON.stringify({ artifactId }) } }] }
          : parentCalls === 4
            ? { tool_calls: [{ index: 0, id: "lf36-revise", function: { name: "revise_base_resume_draft", arguments: JSON.stringify({
                artifactId,
                sectionId: "experience",
                findText: originalText,
                replaceText: revisedText,
                instruction: `${evaluateFindings} source=child:evaluate; limitation=synthetic`,
              }) } }] }
            : { content: "A定向草稿已生成，正式简历未变化。" };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const events = [];
    try {
      for await (const event of agentLoopServer({
        agent: resumeAgent,
        systemPrompt: "基于A岗位与真实简历生成定向草稿，先消费岗位评估专家 findings，不应用正式简历。",
        messages: [{ role: "user", content }],
        tools: registry.toOpenAITools(contract.routing?.allowedTools || [], true),
        taskContract: contract,
        executionContext: {
          principal,
          runId: parent.id,
          workerId: parent.ownerId!,
          fencingToken: parent.fencingToken,
          allowlist: contract.routing?.allowedTools || [],
        },
      })) events.push(event);
    } finally {
      stop.abort();
      await childQueue;
    }

    const attempts = await fixture.database.query(
      "SELECT tool_name,status,error_json FROM agent_tool_attempts WHERE run_id=$1 ORDER BY attempt_sequence",
      [parent.id],
    );
    expect(attempts.rows.map((row) => row.tool_name), JSON.stringify(attempts.rows)).toEqual([
      "get_application_context",
      "delegate_research",
      "read_base_resume_draft",
      "revise_base_resume_draft",
    ]);
    const children = await fixture.database.query(
      "SELECT id,agent_id,status,parent_run_id FROM agent_runs WHERE parent_run_id=$1",
      [parent.id],
    );
    expect(children.rows).toEqual([
      expect.objectContaining({ agent_id: "evaluate", status: "succeeded", parent_run_id: parent.id }),
    ]);
    expect(events.filter((event) => event.type === "subagent.consumed").map((event) => event.agentId)).toEqual(["evaluate"]);
    expect(attempts.rows.every((row) => row.status === "succeeded")).toBe(true);
    const revised = await fixture.database.query(
      "SELECT content_json,integrity_json FROM resume_drafts WHERE user_id=$1 AND artifact_id<>$2 AND variant_id='experience' ORDER BY created_at DESC LIMIT 1",
      [userId, artifactId],
    );
    expect(JSON.parse(revised.rows[0].content_json).content).toBe(revisedText);
    expect(JSON.parse(revised.rows[0].integrity_json).revision.instruction).toContain(evaluateFindings);
    const formal = await fixture.database.query("SELECT data_json,write_revision FROM cv_data WHERE user_id=$1", [userId]);
    expect(JSON.parse(formal.rows[0].data_json)).toEqual(formalCv);
    expect(formal.rows[0].write_revision).toBe("formal-before");
    expect(parentCalls).toBe(5);
  });
});
