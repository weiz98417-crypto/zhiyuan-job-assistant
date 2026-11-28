import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/positioning-guided-session", () => ({ savePositioningGuidedSession: vi.fn(async () => true) }));
vi.mock("@/lib/agent/positioning-grounding", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/agent/positioning-grounding")>(), verifyPositioningGrounding: vi.fn(async () => ({ status: "grounded" })) }));
import {
  DurableAgentRunService,
  InMemoryAgentRunStore,
} from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { readUserRunEventBatch } from "@/lib/agent/runtime/run-event-projection";
import { createAgentTaskContract, type AgentTaskType } from "@/lib/agent/task-contract";
import * as intentEnvelope from "@/lib/agent/intent-envelope";
import { fixtureToolReceipt as toolReceipt } from "./fixtures/tool-receipt";

const ADVISORY_TASKS: AgentTaskType[] = [
  "general_chat",
  "career_positioning_guidance",
  "interview_coaching",
];

const VERIFIED_EFFECT_TASKS: AgentTaskType[] = [
  "resume_edit",
  "profile_update",
  "file_export",
  "job_search",
];

const USER_INPUT_TASKS: AgentTaskType[] = [
  "resume_query",
  "jd_evaluation",
  "offer_evaluation",
  "reference_resume_save",
];

describe("Durable Orchestrator execution engine", () => {
  it("does not append a supporting research diagnostic after a terminal failure", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "supporting-terminal-owner" };
    await runtime.createRun(principal, { requestId: "supporting-terminal", conversationId: 517,
      taskType: "general_chat", agentId: "general", input: { content: "核对材料后继续" },
      contract: createAgentTaskContract({ taskType: "general_chat", target: "核对材料后继续" }) });
    const run = (await runtime.claimNextRun({ workerId: "supporting-terminal-worker" }))!;
    let saved: Array<{ role: string; content: string }> = [];
    const diagnostic = "研究未完成：SUPPORTING_INTERNAL_DIAGNOSTIC_517";
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => { saved = messages; },
      orchestrate: async function* (input) {
        yield* toolReceipt(input, { type: "tool_result", name: "delegate_research", success: false,
          result: diagnostic, data: { delegationId: "supporting-517", dependency: "supporting", limitation: diagnostic } });
        yield { type: "tool_error", name: "read_file", error: "主任务材料服务不可用", recoverable: false, category: "permanent" };
      } });

    expect((await engine.execute({ run, checkpoint: null, signal: new AbortController().signal })).outcome).toBe("failed");
    expect(saved.filter((message) => message.role === "assistant")).toEqual([]);
    const events = await runtime.listEvents(principal, run.id, 0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "run.response_failed", payload: expect.objectContaining({ message: "主任务材料服务不可用" }) }),
    ]));
    expect(JSON.stringify(events.filter((event) => event.type === "run.ui_event"))).not.toContain("SUPPORTING_INTERNAL_DIAGNOSTIC_517");
  });

  it.each(["legacy-text", "identified-without-text"])("does not republish or persist a failed %s completion on checkpoint recovery", async (scenario) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "failed-completion-owner" };
    await runtime.createRun(principal, { requestId: `failed-completion-${scenario}`, conversationId: 518,
      taskType: "general_chat", agentId: "general", input: { content: "继续核对" } });
    const run = (await runtime.claimNextRun({ workerId: "failed-completion-worker" }))!;
    const inputs = await runtime.listPendingInputs(principal, run.id);
    await runtime.consumeInputs({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken, inputIds: inputs.map((input) => input.id) });
    const diagnostic = "研究未完成：LEGACY_FAILURE_INTERNAL_518";
    const checkpoint = await runtime.saveCheckpoint({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken,
      boundary: "after_model", context: { modelCompletion: { id: "failed-completion", outcome: "failed", charCount: diagnostic.length,
        toolResultCount: 0, ...(scenario === "legacy-text" ? { assistantText: diagnostic } : {}),
        failure: { toolName: "read_file", message: "后台原始失败诊断", category: "permanent", recoverable: false } },
      conversationMessages: [
        { role: "user", content: "历史问题" }, { role: "assistant", content: "已完成的历史回复" },
        { role: "user", content: "继续核对" }, { role: "assistant", content: diagnostic,
          ...(scenario === "identified-without-text" ? { itemId: `run:${run.id}:completion:failed-completion:assistant` } : {}) },
      ] }, plan: {}, budgets: {}, factRefs: [] });
    let saved: Array<{ role: string; content: string }> = [];
    const orchestrate = vi.fn(async function* () { throw new Error("Must not regenerate a terminal completion"); });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => { saved = messages; }, orchestrate });

    expect((await engine.execute({ run, checkpoint, signal: new AbortController().signal })).outcome).toBe("failed");
    expect(orchestrate).not.toHaveBeenCalled();
    expect(saved.filter((message) => message.role === "assistant")).toEqual([
      expect.objectContaining({ content: "已完成的历史回复" }),
    ]);
    const events = await runtime.listEvents(principal, run.id, 0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "run.response_failed", payload: expect.objectContaining({ message: "后台原始失败诊断" }) }),
    ]));
    expect(JSON.stringify(events.filter((event) => event.type === "run.ui_event"))).not.toContain("LEGACY_FAILURE_INTERNAL_518");
  });

  it.each(["<think>FIX16_PRIVATE</think>", "sk-fix16_dummy_credential_not_a_real_key"])("FIX-16 refuses an unsafe legacy after_model completion on recovery", async (content) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix16-recovery-owner" };
    await runtime.createRun(principal, { requestId: "fix16-recovery", conversationId: 516, taskType: "general_chat", agentId: "general", input: { content: "继续核对" } });
    const run = (await runtime.claimNextRun({ workerId: "fix16-recovery-worker" }))!;
    const inputs = await runtime.listPendingInputs(principal, run.id);
    await runtime.consumeInputs({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken, inputIds: inputs.map((input) => input.id) });
    const checkpoint = await runtime.saveCheckpoint({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken,
      boundary: "after_model", context: { modelCompletion: { id: "old-completion", outcome: "succeeded", charCount: content.length, toolResultCount: 0, assistantText: content },
        conversationMessages: [{ role: "assistant", content, timestamp: "2026-10-01T00:00:00Z" }] }, plan: {}, budgets: {}, factRefs: [] });
    const saveConversation = vi.fn();
    const orchestrate = vi.fn(async function* () { throw new Error("Must not regenerate an already completed cycle"); });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation, orchestrate });
    await expect(engine.execute({ run, checkpoint, signal: new AbortController().signal })).rejects.toThrow("recovery is required");
    expect(saveConversation).not.toHaveBeenCalled();
    expect(orchestrate).not.toHaveBeenCalled();
    expect((await runtime.listEvents(principal, run.id, 0)).some((event) => event.type === "run.model_output_complete")).toBe(false);
  });

  it.each(["<think>FIX16_PRIVATE</think>", '<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"></｜DSML｜invoke></｜DSML｜tool_calls>', "sk-fix16_dummy_credential_not_a_real_key"])("FIX-16 never counts filtered output as a completed response", async (content) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix16-owner" };
    await runtime.createRun(principal, { requestId: "fix16-filtered", conversationId: 516, taskType: "general_chat", agentId: "general",
      input: { content: "帮我核对下一步" }, contract: createAgentTaskContract({ taskType: "general_chat", target: "帮我核对下一步" }) });
    const run = (await runtime.claimNextRun({ workerId: "fix16-worker" }))!;
    const saved: unknown[] = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async (_principal, _session, messages) => { saved.push(messages); },
      orchestrate: async function* () { yield { type: "text", content }; yield { type: "done" }; } });
    await expect(engine.execute({ run, checkpoint: null, signal: new AbortController().signal })).rejects.toThrow();
    const checkpoint = await runtime.getLatestCheckpoint(principal, run.id);
    expect(checkpoint?.context.modelCompletion).toMatchObject({ contractEvaluation: { canClaimSuccess: false } });
    expect(JSON.stringify(saved)).not.toContain("FIX16_PRIVATE");
    expect(JSON.stringify(saved)).not.toContain("dummy_credential");
    const events = await runtime.listEvents(principal, run.id, 0);
    expect(JSON.stringify(events.filter((event) => event.type === "run.ui_event"))).not.toContain("DSML");
  });

  it.each(["missing", "wrong-args", "foreign-owner", "wrong-call"])("FIX-05 refuses %s tool receipts before the parent consumes them", async (scenario) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix05-owner" };
    await runtime.createRun(principal, { requestId: `fix05-${scenario}`, conversationId: 51, taskType: "general_chat", agentId: "general",
      input: { content: "读取报告后回答" }, contract: createAgentTaskContract({ taskType: "general_chat", target: "读取报告后回答" }) });
    const run = (await runtime.claimNextRun({ workerId: "fix05-worker" }))!;
    let saved: unknown;
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async (_owner, _session, messages) => { saved = messages; },
      orchestrate: async function* (input) {
        yield { type: "tool_call", name: "get_report_detail", toolCallId: "call-current", params: {} };
        yield { type: "tool_result", name: "get_report_detail", toolCallId: scenario === "wrong-call" ? "call-other" : "call-current",
          success: true, result: "WRONG_RESULT_MUST_NOT_BE_CONSUMED", data: { text: "WRONG_RESULT_MUST_NOT_BE_CONSUMED" },
          uiPayload: { type: "report_blocks", blocks: { a: { content: "WRONG_RESULT_MUST_NOT_BE_CONSUMED" } } },
          ...(scenario === "missing" ? {} : { binding: { runId: input.runId, userId: scenario === "foreign-owner" ? "foreign" : input.userId,
            toolName: "get_report_detail", attemptId: "fixture-attempt", argsHash: scenario === "wrong-args" ? "a".repeat(64)
              : "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a" } }) };
        yield { type: "done" };
      } });
    await expect(engine.execute({ run, checkpoint: null, signal: new AbortController().signal })).rejects.toThrow("工具结果未通过调用归属核对");
    expect(JSON.stringify(saved)).not.toContain("WRONG_RESULT_MUST_NOT_BE_CONSUMED");
    expect(JSON.stringify(await runtime.listEvents(principal, run.id, 0))).not.toContain("WRONG_RESULT_MUST_NOT_BE_CONSUMED");
  });

  it("FIX-05 accepts an authorized execution hash while retaining the original request identity", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix05-owner" };
    await runtime.createRun(principal, { requestId: "fix05-request-hash", conversationId: null, taskType: "general_chat", agentId: "general",
      input: { content: "核对并继续" }, contract: createAgentTaskContract({ taskType: "general_chat", target: "核对并继续" }) });
    const run = (await runtime.claimNextRun({ workerId: "fix05-worker" }))!;
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        yield { type: "tool_call", name: "import_resume", toolCallId: "material-call", params: {} };
        yield { type: "tool_result", name: "import_resume", toolCallId: "material-call", success: true, result: "已核对", binding: {
          runId: input.runId, userId: input.userId, toolName: "import_resume", attemptId: "material-attempt", argsHash: "b".repeat(64),
          requestedArgsHash: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a" } };
        yield { type: "text", content: "材料已核对，可以继续。" };
      } });
    expect((await engine.execute({ run, checkpoint: null, signal: new AbortController().signal })).outcome).toBe("succeeded");
  });

  it("CHAT-REPLY-001 delivers a low-confidence clarification once and resumes the next user turn", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-clarification" },
      {
        requestId: "request-clarification",
        conversationId: 40,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "我想聊聊" },
        contract: createAgentTaskContract({ taskType: "general_chat", target: "我想聊聊" }),
      },
    );
    const constraints = {
      writePolicy: "allowed" as const,
      noProfileWrite: false,
      noResumeWrite: false,
      noReferenceResumeWrite: false,
    };
    const resolveEnvelope = vi.spyOn(intentEnvelope, "resolveIntentEnvelope")
      .mockResolvedValueOnce({
        kind: "clarify",
        question: "你想先聊岗位选择还是简历？",
        source: "llm_low_confidence",
        envelope: {
          primaryTask: null,
          constraints,
          referencedMaterials: [],
          confidence: "low",
          audit: ["envelope.llm:low"],
        },
      })
      .mockResolvedValueOnce({
        kind: "resolved",
        source: "llm",
        envelope: {
          primaryTask: "general_chat",
          constraints,
          referencedMaterials: [],
          confidence: "high",
          audit: ["envelope.llm:general_chat"],
        },
      });
    let savedConversation: Array<{ role: string; content: string }> = [];
    const orchestrate = vi.fn(async function* () {
      yield { type: "text", content: "可以，我们先聊岗位选择。" };
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => savedConversation,
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversation = messages;
      },
      orchestrate,
    });
    const worker = new AgentWorker({ workerId: "worker-clarification", runtime, engine });

    try {
      expect((await worker.runOnce())?.status).toBe("waiting_user");
      expect(orchestrate).not.toHaveBeenCalled();
      expect(savedConversation.filter((message) => message.role === "assistant").map((message) => message.content)).toEqual([
        "你想先聊岗位选择还是简历？",
      ]);
      const firstEvents = await runtime.listEvents({ userId: "user-clarification" }, created.run.id, 0);
      expect(firstEvents.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text")).toHaveLength(1);
      expect(firstEvents.some((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "intent")).toBe(true);
      expect(firstEvents.some((event) => event.type === "run.contract_evaluated" && event.payload.canClaimSuccess === true)).toBe(true);

      await runtime.submitInput(
        { userId: "user-clarification" },
        created.run.id,
        "request-clarification-answer",
        { content: "先聊岗位选择" },
      );
      expect((await worker.runOnce())?.status).toBe("succeeded");
      expect(orchestrate).toHaveBeenCalledTimes(1);
      expect(savedConversation.filter((message) => message.role === "assistant").map((message) => message.content)).toEqual([
        "你想先聊岗位选择还是简历？",
        "可以，我们先聊岗位选择。",
      ]);
    } finally {
      resolveEnvelope.mockRestore();
    }
  });

  it("satisfies the durable general-chat contract with an assistant response", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "general_chat", target: "给出三步计划" });
    await runtime.createRun(
      { userId: "user-general-chat" },
      {
        requestId: "request-general-chat",
        conversationId: 41,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "请给我一份三步求职行动计划" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-general-chat" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* () {
        yield { type: "text", content: "第一步投递，第二步复盘，第三步跟进。" };
        yield { type: "done" };
      },
    });

    const result = await engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    });

    expect(result.outcome).toBe("succeeded");
  });

  it.each(ADVISORY_TASKS)("does not mistake an internal tool-only %s result for a user delivery", async (taskType) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const savedConversations: unknown[] = [];
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    await runtime.createRun(
      { userId: `user-advisory-${taskType}` },
      {
        requestId: `request-advisory-${taskType}`,
        conversationId: 100,
        taskType,
        agentId: "general",
        input: { content: `test:${taskType}` },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: `worker-advisory-${taskType}` });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversations.push(messages);
      },
      orchestrate: async function* (input) {
        yield* toolReceipt(input, { type: "tool_result", name: "test_tool", success: true, result: "工具结果可用" });
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).rejects.toThrow("Run Contract unmet");
    expect(savedConversations.length).toBeGreaterThan(0);
    expect(savedConversations.at(-1)).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: `test:${taskType}` }),
    ]));
    expect((savedConversations.at(-1) as Array<{ role: string }>).some((message) => message.role === "assistant")).toBe(false);
  });

  it("turns the self-positioning framework into a real first-stage question", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const savedConversations: Array<Array<{ role: string; content: string }>> = [];
    const contract = createAgentTaskContract({
      taskType: "career_positioning_guidance",
      target: "帮我做自我定位",
    });
    await runtime.createRun(
      { userId: "user-positioning" },
      {
        requestId: "request-positioning",
        conversationId: 102,
        taskType: "career_positioning_guidance",
        agentId: "profile",
        input: { content: "帮我做自我定位" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-positioning" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversations.push(messages);
      },
      orchestrate: async function* (input) {
        yield* toolReceipt(input, {
          type: "tool_result",
          name: "self_positioning",
          success: true,
          result: "4 阶段引导框架已加载，请引导用户从第一阶段开始。",
          data: { phases: ["第一阶段：设定期望"] },
        });
        yield { type: "done" };
      },
    });

    const result = await engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    });

    expect(result.outcome).toBe("succeeded");
    expect(savedConversations.flat()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: "assistant",
        content: expect.stringMatching(/第一阶段[\s\S]*最希望得到什么/),
      }),
    ]));
    expect(JSON.stringify(savedConversations)).not.toContain("请引导用户从第一阶段开始");
  });

  it("clears a recoverable tool failure after a later tool succeeds", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "general_chat", target: "查资料并回答" });
    await runtime.createRun(
      { userId: "user-tool-recovery" },
      {
        requestId: "request-tool-recovery",
        conversationId: 103,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "查资料并回答" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-tool-recovery" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        yield { type: "tool_result", name: "first_tool", success: false, result: "暂时失败" };
        yield { type: "tool_error", name: "first_tool", error: "暂时失败", recoverable: true, category: "transient" };
        yield* toolReceipt(input, { type: "tool_result", name: "safe_tool", success: true, result: "安全结果" });
        yield { type: "text", content: "我换了一种安全方法，已经完成任务。" };
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ outcome: "succeeded" });
  });

  it.each(VERIFIED_EFFECT_TASKS)("keeps tool-only %s effects behind recovery when verification is unmet", async (taskType) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    await runtime.createRun(
      { userId: `user-verified-${taskType}` },
      {
        requestId: `request-verified-${taskType}`,
        conversationId: 101,
        taskType,
        agentId: "general",
        input: { content: `test:${taskType}` },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: `worker-verified-${taskType}` });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        yield* toolReceipt(input, { type: "tool_result", name: "test_tool", success: true, result: "未验证的工具结果" });
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).rejects.toThrow("Run Contract unmet");
  });

  it.each(USER_INPUT_TASKS)("offers one actionable continuation when %s has no source", async (taskType) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    await runtime.createRun(
      { userId: `user-missing-${taskType}` },
      {
        requestId: `request-missing-${taskType}`,
        conversationId: 102,
        taskType,
        agentId: "general",
        input: { content: `test:${taskType}` },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: `worker-missing-${taskType}` });
    const savedConversations: Array<Array<{ role: string; content: string }>> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversations.push(messages);
      },
      orchestrate: async function* () {
        yield { type: "text", content: "处理已经完成。" };
        yield { type: "done" };
      },
    });

    const result = await engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    });

    expect(result.outcome).toBe("waiting_user");
    const finalMessages = savedConversations.at(-1) || [];
    expect(finalMessages.filter((message) => message.role === "assistant")).toHaveLength(1);
    expect(finalMessages.at(-1)?.content).not.toMatch(/落库|校验|契约|处理已经完成/);
  });

  it("records two contract recoveries internally without writing diagnostics to the user transcript", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "file_export", target: "导出报告" });
    const created = await runtime.createRun(
      { userId: "user-contract-notice" },
      {
        requestId: "request-contract-notice",
        conversationId: 104,
        taskType: "file_export",
        agentId: "general",
        input: { content: "导出报告" },
        contract,
      },
    );
    let modelCalls = 0;
    const savedConversations: Array<Array<{ role: string; content: string }>> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversations.push(messages);
      },
      orchestrate: async function* () {
        modelCalls += 1;
        yield { type: "text", content: "报告已经导出。" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-contract-notice", runtime, engine });

    await worker.runOnce();
    await worker.runOnce();
    const finalRun = await worker.runOnce();
    const events = await runtime.listEvents({ userId: "user-contract-notice" }, created.run.id, 0);

    expect(finalRun?.status).toBe("failed");
    expect(modelCalls).toBe(3);
    expect(events.filter((event) => event.type === "run.contract_evaluated")).toHaveLength(3);
    expect(events.filter((event) => event.type === "run.recovery_decided")).toHaveLength(2);
    const assistantMessages = (savedConversations.at(-1) || []).filter((message) => message.role === "assistant");
    expect(assistantMessages).toHaveLength(0);
    expect(JSON.stringify(events.filter((event) => event.type === "run.ui_event"))).not.toMatch(/报告已经导出|落库|校验|契约|成功条件/);
    expect(events.filter((event) => event.type === "run.contract_evaluated").some((event) => (
      Array.isArray(event.payload.unmetCriteria) && event.payload.unmetCriteria.length > 0
    ))).toBe(true);
  });

  it("continues the same Run after the user supplies missing resume text", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "resume_query", target: "评估简历" });
    const created = await runtime.createRun(
      { userId: "user-resume-continuation" },
      {
        requestId: "request-resume-continuation",
        conversationId: 105,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "评估简历截图" },
        contract,
      },
    );
    let modelCalls = 0;
    let savedConversation: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => savedConversation,
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversation = messages;
      },
      orchestrate: async function* (input) {
        modelCalls += 1;
        if (modelCalls === 1) {
          yield { type: "text", content: "无法识别截图。" };
          return;
        }
        yield* toolReceipt(input, { type: "tool_result", name: "read_file", success: true, result: "已读取本轮简历文字" });
        yield { type: "text", content: "这份简历可以增加量化成果。" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-resume-continuation", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    await runtime.submitInput(
      { userId: "user-resume-continuation" },
      created.run.id,
      "resume-continuation-text",
      { content: "这是我的简历文字：负责产品规划和上线。" },
    );
    expect((await worker.runOnce())?.status).toBe("succeeded");

    const userMessages = savedConversation.filter((message) => message.role === "user");
    expect(userMessages.map((message) => message.content)).toEqual([
      "评估简历截图",
      "这是我的简历文字：负责产品规划和上线。",
    ]);
    expect(savedConversation.filter((message) => message.role === "assistant")).toHaveLength(2);
  });

  it("retains a no-resume instruction across later turns of the same JD Run", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const userId = "user-jd-scope-continuation";
    const contract = createAgentTaskContract({
      taskType: "jd_evaluation",
      target: "评估这个 JD",
      routing: { jdMatchResume: true },
    });
    const created = await runtime.createRun(
      { userId },
      {
        requestId: "request-jd-scope-continuation",
        conversationId: 206,
        taskType: "jd_evaluation",
        agentId: "evaluate",
        input: { content: "评估这个 JD" },
        contract,
      },
    );
    const matchingScopes: Array<boolean | undefined> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        matchingScopes.push(input.taskContract?.routing?.jdMatchResume);
        yield { type: "text", content: "请继续提供 JD 内容。" };
        yield { type: "run_directive", directive: "wait_user", reason: "等待 JD 内容" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-jd-scope-continuation", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    await runtime.submitInput(
      { userId }, created.run.id, "jd-scope-opt-out",
      { content: "不要匹配我的简历，这不是我求职" },
    );
    expect((await worker.runOnce())?.status).toBe("waiting_user");
    expect((await runtime.getLatestCheckpoint({ userId }, created.run.id))?.context.jdMatchResume).toBe(false);
    await runtime.submitInput(
      { userId }, created.run.id, "jd-scope-follow-up",
      { content: "继续分析这个 JD 的风险" },
    );
    expect((await worker.runOnce())?.status).toBe("waiting_user");
    expect(matchingScopes).toEqual([true, false, false]);
  });

  it("keeps the no-resume scope and prior JD analysis for a long follow-up without a new JD", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const userId = "user-jd-long-follow-up";
    const initialJD = "不要匹配我的简历。岗位职责：负责 AI 产品规划、需求研究与跨团队交付，推动复杂项目上线。任职要求：五年产品经验，熟悉数据分析与用户访谈。";
    const followUp = `${"请继续分析刚才那份材料的风险点，重点说明任职要求与团队协作中可能存在的问题，并给出面试时可以进一步核实的具体问题。".repeat(4)}参考资料：https://example.com/articles/team-coordination`;
    expect(followUp.length).toBeGreaterThan(200);
    const created = await runtime.createRun({ userId }, {
      requestId: "request-jd-long-follow-up",
      conversationId: 209,
      taskType: "jd_evaluation",
      agentId: "evaluate",
      input: { content: initialJD },
      contract: createAgentTaskContract({ taskType: "jd_evaluation", target: initialJD, routing: { jdMatchResume: false } }),
    });
    const matchingScopes: Array<boolean | undefined> = [];
    const modelMessages: Array<Array<{ role: string; content: string }>> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [
        { role: "assistant", content: "岗位职责涉及跨团队交付，任职要求强调数据分析。" },
        { role: "assistant", content: "岗位适配你的简历：你曾负责秘密项目北斗。" },
        { role: "assistant", content: "岗位信息中包含联系人手机号 13800000000。" },
      ],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        matchingScopes.push(input.taskContract?.routing?.jdMatchResume);
        modelMessages.push(input.messages);
        yield { type: "text", content: "请继续提供 JD 内容。" };
        yield { type: "run_directive", directive: "wait_user", reason: "等待 JD 内容" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-jd-long-follow-up", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    const initialSourceKey = (await runtime.getLatestCheckpoint({ userId }, created.run.id))?.context.jdSourceKey;
    expect(initialSourceKey).toMatch(/^text:/);
    await runtime.submitInput({ userId }, created.run.id, "jd-long-follow-up", { content: followUp });
    expect((await worker.runOnce())?.status).toBe("waiting_user");

    const laterMessages = JSON.stringify(modelMessages[1]);
    expect(matchingScopes).toEqual([false, false]);
    expect((await runtime.getLatestCheckpoint({ userId }, created.run.id))?.context.jdSourceKey).toBe(initialSourceKey);
    expect(laterMessages).toContain(initialJD);
    expect(laterMessages).toContain(followUp);
    expect(modelMessages[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "assistant", content: "岗位职责涉及跨团队交付，任职要求强调数据分析。" }),
    ]));
    expect(laterMessages).not.toContain("秘密项目北斗");
    expect(laterMessages).not.toContain("13800000000");
  });

  it.each(["image", "text", "chinese"] as const)("restores default matching when a waiting Run receives a new %s JD", async (sourceKind) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const userId = `user-new-jd-${sourceKind}`;
    const firstContent = sourceKind === "image"
      ? "不要匹配我的简历，评估这份 JD"
      : "不要匹配我的简历。岗位职责：负责产品路线图和跨团队交付，任职要求：具备多年产品管理和数据分析经验，能够推动复杂项目落地。";
    const nextContent = sourceKind === "image"
      ? "评估这份新的 JD"
      : sourceKind === "chinese"
        ? "岗位职责：负责企业客户需求研究、产品路线图规划与跨团队交付。任职要求：具备数据分析能力和丰富的 B 端产品经验。"
        : "We are hiring a product manager to own customer discovery, product strategy, launch planning, and cross-functional delivery. Requirements include strong analytics and communication skills across software teams.";
    const created = await runtime.createRun({ userId }, {
      requestId: `request-new-jd-${sourceKind}`,
      conversationId: 207,
      taskType: "jd_evaluation",
      agentId: "evaluate",
      input: { content: firstContent, ...(sourceKind === "image" ? { images: ["data:image/png;base64,source-a"] } : {}) },
      contract: createAgentTaskContract({ taskType: "jd_evaluation", target: firstContent, routing: { jdMatchResume: false } }),
    });
    const matchingScopes: Array<boolean | undefined> = [];
    const modelMessages: string[][] = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        matchingScopes.push(input.taskContract?.routing?.jdMatchResume);
        modelMessages.push(input.messages.map((message) => message.content));
        yield { type: "text", content: "请继续提供 JD 内容。" };
        yield { type: "run_directive", directive: "wait_user", reason: "等待 JD 内容" };
      },
    });
    const worker = new AgentWorker({ workerId: `worker-new-jd-${sourceKind}`, runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    await runtime.submitInput({ userId }, created.run.id, `next-jd-${sourceKind}`, {
      content: nextContent,
      ...(sourceKind === "image" ? { images: ["data:image/png;base64,source-b"] } : {}),
    });
    expect((await worker.runOnce())?.status).toBe("waiting_user");

    expect(matchingScopes).toEqual([false, undefined]);
    expect(modelMessages[1].join("\n")).toContain(nextContent);
    expect(modelMessages[1].join("\n")).not.toContain(firstContent);
    expect((await runtime.getLatestCheckpoint({ userId }, created.run.id))?.context.jdMatchResume).toBeUndefined();
  });

  it("applies the last explicit matching directive in batched inputs and hides old resume context", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const userId = "user-jd-scope-batch";
    const contract = createAgentTaskContract({
      taskType: "jd_evaluation",
      target: "评估这个 JD",
      routing: { jdMatchResume: true },
    });
    const created = await runtime.createRun(
      { userId },
      {
        requestId: "request-jd-scope-batch",
        conversationId: 207,
        taskType: "jd_evaluation",
        agentId: "evaluate",
        input: { content: "评估这份 JD：岗位职责是开发 AI 产品，任职要求是五年以上产品经验。" },
        contract,
      },
    );
    let seenMessages: Array<{ role: string; content: string }> = [];
    let seenScope: boolean | undefined;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [
        { role: "user", content: "不要匹配我的简历。评估这份 JD：岗位职责是开发 AI 产品。" },
        { role: "user", content: "我的简历内容如下：负责销售项目。" },
        { role: "assistant", content: "岗位职责包含 AI 产品规划，任职要求侧重交付能力。" },
        { role: "assistant", content: "你的简历匹配度是 80%。" },
        { role: "tool", content: "候选人画像含销售经历。" },
      ],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        seenScope = input.taskContract?.routing?.jdMatchResume;
        seenMessages = input.messages;
        yield { type: "text", content: "请继续提供 JD 内容。" };
        yield { type: "run_directive", directive: "wait_user", reason: "等待 JD 内容" };
      },
      contextSource: {
        load: async () => ({
          completedToolFacts: [{ toolName: "read_file", summary: "候选人简历里有销售经历" }],
          recoveryObservations: [{ toolName: "read_file", summary: "已读取简历" }],
          evidence: [{ type: "model.output_complete", content: "你的简历匹配度是 80%。" }],
          gates: [],
          factRefs: [],
        }),
      },
    });
    const worker = new AgentWorker({ workerId: "worker-jd-scope-batch", runtime, engine });
    expect((await worker.runOnce())?.status).toBe("waiting_user");
    await runtime.submitInput(
      { userId }, created.run.id, "jd-batch-opt-out",
      { content: "不要匹配我的简历" },
    );
    await runtime.submitInput(
      { userId }, created.run.id, "jd-batch-follow-up",
      { content: "继续分析这个 JD" },
    );

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    expect(seenScope).toBe(false);
    expect(seenMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: expect.stringContaining("岗位职责") }),
      expect.objectContaining({ role: "user", content: "继续分析这个 JD" }),
      expect.objectContaining({ role: "assistant", content: "岗位职责包含 AI 产品规划，任职要求侧重交付能力。" }),
    ]));
    expect(JSON.stringify(seenMessages)).not.toMatch(/销售经历|匹配度是 80%|已读取简历/);
  });

  it("keeps the JD but removes resume text from a mixed no-match message", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun({ userId: "user-mixed-jd-resume" }, {
      requestId: "request-mixed-jd-resume",
      conversationId: 208,
      taskType: "jd_evaluation",
      agentId: "evaluate",
      input: {
        content: "不要匹配我的简历。JD：岗位职责：负责 AI 产品规划与交付。任职要求：五年产品经验，熟悉数据分析。我的简历：秘密项目代号北斗，曾负责内部销售平台。",
      },
      contract: createAgentTaskContract({ taskType: "jd_evaluation", target: "评估当前 JD", routing: { jdMatchResume: false } }),
    });
    let modelInput = "";
    let modelMessages = "";
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        modelInput = input.content;
        modelMessages = JSON.stringify(input.messages);
        yield { type: "text", content: "请继续提供 JD 内容。" };
        yield { type: "run_directive", directive: "wait_user", reason: "等待 JD 内容" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-mixed-jd-resume", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    expect(modelInput).toContain("岗位职责");
    expect(modelMessages).toContain("任职要求");
    expect(`${modelInput}${modelMessages}`).not.toContain("秘密项目代号北斗");
  });

  it("resumes screenshot diagnosis after pasted text clears its original clarification", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({
      taskType: "resume_diagnosis",
      target: "评估这份简历",
      routing: { requiresClarification: true, clarificationQuestion: "请在当前对话粘贴简历文字。" },
    });
    const created = await runtime.createRun(
      { userId: "user-resume-diagnosis-continuation" },
      {
        requestId: "request-resume-diagnosis-continuation",
        conversationId: 205,
        taskType: "resume_diagnosis",
        agentId: "resume",
        input: { content: "评估这份简历", images: ["data:image/png;base64,unreadable"] },
        contract,
      },
    );
    let turnCount = 0;
    let savedConversation: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => savedConversation,
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversation = messages;
      },
      orchestrate: async function* () {
        turnCount += 1;
        if (turnCount === 1) {
          yield { type: "text", content: "请在当前对话粘贴简历文字。" };
          yield { type: "run_directive", directive: "wait_user", reason: "等待补充文字" };
          return;
        }
        yield { type: "text", content: "这份简历应补充项目成果数字和标准 ATS 标题。" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-resume-diagnosis-continuation", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    await runtime.submitInput(
      { userId: "user-resume-diagnosis-continuation" },
      created.run.id,
      "resume-diagnosis-paste",
      { content: "工作经历：负责 AI 产品规划。项目经历：搭建 RAG 知识库。" },
    );
    expect((await worker.runOnce())?.status).toBe("succeeded");
    expect(turnCount).toBe(2);
    expect(savedConversation.filter((message) => message.role === "assistant").map((message) => message.content)).toEqual([
      "请在当前对话粘贴简历文字。",
      "这份简历应补充项目成果数字和标准 ATS 标题。",
    ]);
  });

  it.each<{
    label: string;
    taskType: AgentTaskType;
    toolName: string;
    data: Record<string, unknown>;
    unmetCriterion: string;
  }>([
    { label: "JD", taskType: "jd_evaluation", toolName: "evaluate_jd_full", data: {
      jdText: "这是一份包含职责和任职要求的足够长的岗位描述文本。",
      blocks: Object.fromEntries("abcdefg".split("").map((key) => [key, `${key} 分析结果`])), reportNum: 7,
    }, unmetCriterion: "saved report read-back verification passes" },
    { label: "Offer", taskType: "offer_evaluation", toolName: "evaluate_offer", data: { id: 7, modules: [{ title: "薪资", content: "年薪 30 万" }] },
      unmetCriterion: "saved offer/report read-back verification passes" },
    { label: "reference resume", taskType: "reference_resume_save", toolName: "save_reference_resume", data: { id: 7, roleCategory: "产品经理", sections: [] },
      unmetCriterion: "reference resume read-back verification passes" },
    { label: "profile", taskType: "profile_update", toolName: "mine_profile", data: { done: true, collected: { strengths: ["用户研究"] } },
      unmetCriterion: "profile or memory write read-back verification passes" },
  ])("does not repeat a $label write when its effect is present but read-back is unverified", async ({ taskType, toolName, data, unmetCriterion }) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const created = await runtime.createRun(
      { userId: "user-jd-unverified" },
      {
        requestId: "request-jd-unverified",
        conversationId: 106,
        taskType,
        agentId: "evaluate",
        input: { content: "评估这份 JD" },
        contract,
      },
    );
    let modelCalls = 0;
    let savedConversation: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => savedConversation,
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversation = messages;
      },
      orchestrate: async function* (input) {
        modelCalls += 1;
        yield* toolReceipt(input, {
          type: "tool_result",
          name: toolName,
          success: true,
          result: "分析已生成",
          data,
        });
        yield { type: "text", content: "已保存 JD 评估报告。" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-jd-unverified", runtime, engine });

    const firstRun = await worker.runOnce();
    const nextRun = await worker.runOnce();
    expect(modelCalls).toBe(1);
    expect(firstRun?.status).toBe("failed");
    expect(firstRun?.lastObservation).toMatchObject({ retryability: "never",
      effectState: taskType === "profile_update" ? "unknown" : "applied" });
    expect(nextRun).toBeNull();
    const events = await runtime.listEvents({ userId: "user-jd-unverified" }, created.run.id, 0);
    expect(events.filter((event) => event.type === "run.recovery_decided")).toHaveLength(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "run.response_failed", payload: expect.objectContaining({
        toolName: "persisted_effect_verification", message: expect.stringContaining(unmetCriterion),
      }) }),
    ]));
    expect(savedConversation).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: "评估这份 JD" }),
    ]));
    expect(savedConversation.filter((message) => message.role === "assistant")).toEqual([]);
    expect(events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text")
      .every((event) => !(event.payload.event as { content?: string }).content?.trim())).toBe(true);
    expect(JSON.stringify(await readUserRunEventBatch(runtime, { userId: "user-jd-unverified" }, created.run.id, 0))).not.toContain(unmetCriterion);
  });

  it("consumes durable input and persists only redacted UI event envelopes", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "user-1" },
      {
        requestId: "request-1",
        conversationId: 42,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-a" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        yield { type: "phase", phase: "executing" };
        yield* toolReceipt(input, {
          type: "tool_result",
          name: "read_file",
          success: true,
          result: "候选人姓名：张三；手机号：13800000000",
          data: { resumeText: "候选人姓名：张三；手机号：13800000000" },
          uiPayload: { type: "resume_view", version: "v3", fullText: "候选人姓名：张三" },
        });
        yield { type: "text", content: "已读取你的简历。" };
        yield { type: "done" };
      },
    });

    const result = await engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    });
    const events = await runtime.listEvents({ userId: "user-1" }, run!.id, 0);

    expect(result.outcome).toBe("succeeded");
    const serializedEvents = JSON.stringify(events);
    expect(serializedEvents).not.toContain("张三");
    expect(serializedEvents).not.toContain("13800000000");
    expect(serializedEvents).not.toContain("uiPayload");
    expect(serializedEvents).not.toContain("resumeText");
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "run.ui_event",
        payload: {
          event: expect.objectContaining({
            type: "tool_result",
            name: "read_file",
            success: true,
          }),
        },
      }),
      expect.objectContaining({
        type: "run.model_output_complete",
        payload: expect.objectContaining({ charCount: 8, toolResultCount: 1 }),
      }),
    ]));
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "user-1" }, run!.id);
    expect(JSON.stringify(checkpoint?.context)).toContain("已读取你的简历");
  });

  it("does not claim success when assistant text exists but the Run Contract is unmet", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "user-contract" },
      {
        requestId: "request-contract",
        conversationId: 43,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
        contract: createAgentTaskContract({ taskType: "resume_query", target: "读取我的简历" }),
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-contract" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* () {
        yield { type: "tool_result", name: "read_file", success: false, result: "读取失败" };
        yield { type: "tool_error", name: "read_file", error: "数据库暂时不可用", recoverable: true };
        yield { type: "text", content: "我已经读取了你的简历。" };
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).rejects.toThrow("数据库暂时不可用");
    const events = await runtime.listEvents({ userId: "user-contract" }, run!.id, 0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "run.model_output_interrupted",
        payload: expect.objectContaining({ charCount: 11 }),
      }),
    ]));
    expect(events.some((event) => event.type === "run.model_output_complete")).toBe(false);
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "user-contract" }, run!.id);
    expect(checkpoint?.boundary).toBe("model_interrupted");
    expect(checkpoint?.context.interruptedModelOutput).toEqual(expect.objectContaining({
      text: "我已经读取了你的简历。",
      charCount: 11,
    }));
    expect(JSON.stringify(events)).not.toContain("我已经读取了你的简历。");
  });

  it("finalizes an after_model checkpoint without invoking the model again", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "user-after-model" },
      {
        requestId: "request-after-model",
        conversationId: 48,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "请完成任务" },
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-after-model" });
    let orchestrateCalls = 0;
    let failConversationProjection = true;
    const savedConversations: unknown[] = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        if (failConversationProjection) throw new Error("projection unavailable");
        savedConversations.push(messages);
      },
      orchestrate: async function* () {
        orchestrateCalls += 1;
        yield { type: "text", content: "任务已经完成。" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).rejects.toThrow("projection unavailable");
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "user-after-model" }, run!.id);
    expect(checkpoint?.boundary).toBe("after_model");
    const failedEvents = await runtime.listEvents({ userId: "user-after-model" }, run!.id, 0);
    expect(failedEvents.filter((event) => (
      event.type === "run.ui_event"
      && (event.payload.event as Record<string, unknown> | undefined)?.type === "text"
    ))).toHaveLength(1); // Advisory text is visible while transcript projection is retried.

    failConversationProjection = false;
    const result = await engine.execute({
      run: run!,
      checkpoint,
      signal: new AbortController().signal,
    });
    const events = await runtime.listEvents({ userId: "user-after-model" }, run!.id, 0);

    expect(result.outcome).toBe("succeeded");
    expect(orchestrateCalls).toBe(1);
    expect(savedConversations).toHaveLength(1);
    expect(events.filter((event) => event.type === "run.model_output_complete")).toHaveLength(1);
    expect(events.filter((event) => (
      event.type === "run.ui_event"
      && (event.payload.event as Record<string, unknown> | undefined)?.type === "text"
    ))).toHaveLength(1);
  });

  it("starts a new model cycle after recovery is decided for a failed completion", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "file_export", target: "导出报告" });
    await runtime.createRun(
      { userId: "user-contract-recovery" },
      {
        requestId: "request-contract-recovery",
        conversationId: 49,
        taskType: "file_export",
        agentId: "general",
        input: { content: "导出报告" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-contract-recovery" });
    let orchestrateCalls = 0;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        orchestrateCalls += 1;
        if (orchestrateCalls === 1) {
          yield { type: "text", content: "报告已经导出。" };
          return;
        }
        yield* toolReceipt(input, {
          type: "tool_result",
          name: "export_file",
          success: true,
          result: "报告已导出",
          data: {
            filename: "report.pdf",
            size: 1024,
            sha256: "verified-hash",
            readBackVerified: true,
          },
        });
        yield { type: "text", content: "报告已导出并完成校验。" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).rejects.toThrow("Run Contract unmet");
    const failedCheckpoint = await runtime.getLatestCheckpoint({ userId: "user-contract-recovery" }, run!.id);
    const recoveryCheckpoint = await runtime.saveCheckpoint({
      runId: run!.id,
      workerId: run!.ownerId!,
      fencingToken: run!.fencingToken,
      boundary: "recovery_observed",
      context: {
        ...(failedCheckpoint?.context || {}),
        recovery: {
          observation: { userSafeSummary: "任务契约尚未满足" },
          decision: { action: "safe_tool_replan" },
        },
      },
      plan: failedCheckpoint?.plan || {},
      budgets: failedCheckpoint?.budgets || {},
      factRefs: failedCheckpoint?.factRefs || [],
    });

    const result = await engine.execute({
      run: run!,
      checkpoint: recoveryCheckpoint,
      signal: new AbortController().signal,
    });

    expect(result.outcome).toBe("succeeded");
    expect(orchestrateCalls).toBe(2);
  });

  it.each(["resume_edit", "general_chat"] as const)("preserves a non-recoverable tool failure without streaming diagnostics for %s", async (taskType) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType, target: "优化简历" });
    await runtime.createRun(
      { userId: "user-permanent-tool-failure" },
      {
        requestId: "request-permanent-tool-failure",
        conversationId: 52,
        taskType,
        agentId: "resume",
        input: { content: "优化简历" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-permanent-tool-failure" });
    const savedConversations: Array<Array<{ role: string; content: string }>> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        savedConversations.push(messages);
      },
      orchestrate: async function* () {
        yield {
          type: "tool_result",
          name: "optimize_resume_section",
          success: false,
          result: "简历优化服务认证失败，请检查服务配置",
        };
        yield {
          type: "tool_error",
          name: "optimize_resume_section",
          error: "简历优化服务认证失败，请检查服务配置",
          recoverable: false,
          category: "permanent",
        };
        yield { type: "text", content: "SYNTHETIC_INTERNAL_AUTH_DIAGNOSTIC" };
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      outcome: "failed",
      failure: {
        category: "tool_permanent",
        retryability: "retry",
        userSafeSummary: "这次处理没有完成。你可以稍后重试；若反复失败，请反馈让我核查。",
      },
    });
    const principal = { userId: "user-permanent-tool-failure" };
    const events = await runtime.listEvents(principal, run!.id, 0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "run.response_failed",
        payload: expect.objectContaining({
          toolName: "optimize_resume_section",
          message: "简历优化服务认证失败，请检查服务配置",
        }),
      }),
    ]));
    expect(savedConversations.flat().filter((message) => message.role === "assistant")).toEqual([]);
    expect(JSON.stringify(await readUserRunEventBatch(runtime, principal, run!.id, 0))).not.toContain("简历优化服务认证失败");
    expect(JSON.stringify(await readUserRunEventBatch(runtime, principal, run!.id, 0))).not.toContain("SYNTHETIC_INTERNAL_AUTH_DIAGNOSTIC");
  });

  it("does not let an earlier wait-user directive hide a later permanent tool failure", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "resume_edit", target: "优化简历" });
    await runtime.createRun(
      { userId: "user-wait-then-permanent-failure" },
      {
        requestId: "request-wait-then-permanent-failure",
        conversationId: 53,
        taskType: "resume_edit",
        agentId: "resume",
        input: { content: "优化简历" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-wait-then-permanent-failure" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* () {
        yield { type: "run_directive", directive: "wait_user", reason: "等待补充信息" };
        yield {
          type: "tool_error",
          name: "optimize_resume_section",
          error: "简历优化服务认证失败，请检查服务配置",
          recoverable: false,
          category: "permanent",
        };
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      outcome: "failed",
      failure: {
        category: "tool_permanent",
        retryability: "retry",
      },
    });
  });

  it("keeps a later user-input failure when it belongs to another tool", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "job_search", target: "发现岗位" });
    await runtime.createRun(
      { userId: "user-wait-then-unrelated-input" },
      {
        requestId: "request-wait-then-unrelated-input",
        conversationId: 54,
        taskType: "job_search",
        agentId: "general",
        input: { content: "发现岗位" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-wait-then-unrelated-input" });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* () {
        yield { type: "run_directive", directive: "wait_user", reason: "等待岗位发现批准" };
        yield {
          type: "tool_result",
          name: "scan_portals",
          success: false,
          result: "等待岗位发现批准",
          data: { gateId: "gate-1" },
          uiPayload: { type: "run_gate", gateId: "gate-1", status: "pending" },
        };
        yield {
          type: "tool_error",
          name: "scan_portals",
          error: "等待岗位发现批准",
          recoverable: false,
          category: "need_user_input",
        };
        yield {
          type: "tool_result",
          name: "read_file",
          success: false,
          result: "缺少岗位来源",
        };
        yield {
          type: "tool_error",
          name: "read_file",
          error: "缺少岗位来源",
          recoverable: false,
          category: "need_user_input",
        };
        yield { type: "done" };
      },
    });

    await expect(engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      outcome: "failed",
      failure: {
        category: "tool_permanent",
      },
    });
  });

  it("passes the durable Run Contract into orchestration-time tool governance", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "resume_query", target: "读取我的简历" });
    await runtime.createRun(
      { userId: "user-contract-propagation" },
      {
        requestId: "request-contract-propagation",
        conversationId: 44,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "读取我的简历" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-contract-propagation" });
    let observedContract: unknown;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        observedContract = input.taskContract;
        yield* toolReceipt(input, { type: "tool_result", name: "read_file", success: true, result: "已读取简历" });
        yield { type: "text", content: "已读取你的简历。" };
      },
    });

    await engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    });

    expect(observedContract).toEqual({
      ...contract,
      routing: {
        allowedTools: [
          "check_ats_compatibility", "check_pipeline_health", "delegate_research", "detect_skill_gaps",
          "get_application_context", "get_pipeline_status", "get_profile", "get_recent_activity",
          "get_reference_detail", "parse_resume", "read_base_resume_draft", "read_file", "search_applications", "transfer_to_agent",
        ],
        contextReadScope: {
          version: "context-read/v1",
          allowedSources: [
            "profile", "cv", "jd", "jd_report", "offer", "offer_report", "reference_resume",
            "interview", "story", "memory", "application", "history", "project_file",
          ],
        },
        intentConstraints: {
          writePolicy: "allowed",
          noProfileWrite: false,
          noResumeWrite: false,
          noReferenceResumeWrite: false,
        },
      },
    });
  });

  it("rebuilds model context from durable plan, gates, attempts, and fact references", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = createAgentTaskContract({ taskType: "resume_query", target: "读取我的简历" });
    await runtime.createRun(
      { userId: "user-context" },
      {
        requestId: "request-context",
        conversationId: 45,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "继续完成原任务" },
        contract,
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-context" });
    let observedMessages: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [{ role: "user", content: "读取我的简历" }],
      saveConversation: async () => undefined,
      contextSource: {
        load: async () => ({
          completedToolFacts: [{ toolName: "read_file", summary: "已读取简历版本 v3" }],
          recoveryObservations: [],
          evidence: [],
          gates: [{ toolName: "save_resume_section", status: "approved", scopeHash: "scope-1" }],
          factRefs: [{ type: "tool_attempt", id: "attempt-1", version: "verified", hash: "args-hash" }],
        }),
      },
      orchestrate: async function* (input) {
        observedMessages = input.messages;
        yield* toolReceipt(input, { type: "tool_result", name: "read_file", success: true, result: "已读取简历" });
        yield { type: "text", content: "已读取你的简历。" };
      },
    });

    await engine.execute({
      run: run!,
      checkpoint: {
        id: 1,
        runId: run!.id,
        userId: "user-context",
        snapshotVersion: 1,
        fencingToken: run!.fencingToken,
        boundary: "recovery_observed",
        context: {},
        plan: { cursor: 2, items: [{ id: "read", status: "completed" }] },
        budgets: {},
        factRefs: [{ type: "resume", id: "resume-1", version: "v3", hash: "resume-hash" }],
        createdAt: new Date().toISOString(),
      },
      signal: new AbortController().signal,
    });

    const prompt = observedMessages.map((message) => message.content).join("\n");
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "user-context" }, run!.id);
    expect(prompt).toContain("Durable Run Contract");
    expect(prompt).toContain("已读取简历版本 v3");
    expect(prompt).toContain("RUN_GATE tool=save_resume_section status=approved scope=scope-1");
    expect(checkpoint?.plan).toEqual({ cursor: 2, items: [{ id: "read", status: "completed" }] });
    expect(checkpoint?.factRefs).toEqual(expect.arrayContaining([
      { type: "resume", id: "resume-1", version: "v3", hash: "resume-hash" },
      { type: "tool_attempt", id: "attempt-1", version: "verified", hash: "args-hash" },
    ]));
  });

  it("does not carry a switch-provider policy into orchestration (single provider)", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "user-provider" },
      {
        requestId: "request-provider",
        conversationId: 46,
        taskType: "resume_query",
        agentId: "resume",
        input: { content: "继续读取简历" },
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-provider" });
    let observedPolicy: unknown;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        observedPolicy = (input as typeof input & { modelRecovery?: unknown }).modelRecovery;
        yield { type: "text", content: "已恢复。" };
      },
    });

    await engine.execute({
      run: run!,
      checkpoint: {
        id: 1,
        runId: run!.id,
        userId: "user-provider",
        snapshotVersion: 1,
        fencingToken: run!.fencingToken,
        boundary: "recovery_observed",
        context: {
          recovery: {
            observation: { userSafeSummary: "首选模型不可用" },
            decision: { action: "retry" },
          },
        },
        plan: {},
        budgets: {},
        factRefs: [],
        createdAt: new Date().toISOString(),
      },
      signal: new AbortController().signal,
    });

    expect(observedPolicy).toBeUndefined();
  });

  it("preserves consumed user turns in the conversation after recovery succeeds", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "user-conversation" },
      {
        requestId: "request-conversation",
        conversationId: 47,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "请继续这个已经开始的任务" },
      },
    );
    const run = await runtime.claimNextRun({ workerId: "worker-conversation" });
    const pending = await runtime.listPendingInputs({ userId: "user-conversation" }, run!.id);
    await runtime.consumeInputs({
      runId: run!.id,
      workerId: "worker-conversation",
      fencingToken: run!.fencingToken,
      inputIds: pending.map((item) => item.id),
    });
    let savedMessages: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => {
        savedMessages = messages;
      },
      orchestrate: async function* () {
        yield { type: "text", content: "任务已继续完成。" };
      },
    });

    await engine.execute({
      run: run!,
      checkpoint: {
        id: 1,
        runId: run!.id,
        userId: "user-conversation",
        snapshotVersion: 1,
        fencingToken: run!.fencingToken,
        boundary: "recovery_observed",
        context: {
          messages: [{ role: "user", content: "请继续这个已经开始的任务" }],
          conversationMessages: [{ role: "user", content: "请继续这个已经开始的任务" }],
          latestInput: "请继续这个已经开始的任务",
        },
        plan: {},
        budgets: {},
        factRefs: [],
        createdAt: new Date().toISOString(),
      },
      signal: new AbortController().signal,
    });

    expect(savedMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: "请继续这个已经开始的任务" }),
      expect.objectContaining({ role: "assistant", content: "任务已继续完成。" }),
    ]));
  });
});
