import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { resolveContextReadScope, contextToolAllowed, PRIVATE_CONTEXT_SOURCES } from "@/lib/agent/context-read-scope";
import { agentReadAccesses, assertAgentSourceRead, withAgentReadScope } from "@/lib/server/agent-read-scope";
import { ToolRegistry } from "@/lib/agent/tools/registry";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("FIX-03 task-scoped private context at the Worker boundary", () => {
  it("does not append historical research text to a current-input-only answer", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "owner" };
    const content = "仅根据当前输入回答：23000乘12是多少？";
    const { run } = await runtime.createRun(principal, { conversationId: 591, requestId: "old-research-run",
      agentId: "general", taskType: "general_chat", input: { content: "旧研究任务" }, contract: buildContractForTask("general_chat", "旧研究任务") });
    const claimed = (await runtime.claimNextRun({ workerId: "old-research-worker" }))!;
    await runtime.recordEvent({ runId: run.id, workerId: claimed.ownerId!, fencingToken: claimed.fencingToken,
      type: "run.ui_event", payload: { event: { type: "tool_result", name: "delegate_research", success: false,
        uiPayload: { delegationId: "old-research", dependency: "supporting", limitation: "OLD_RESEARCH_LIMITATION_SENTINEL" } } } });
    await runtime.transitionRun({ runId: run.id, workerId: claimed.ownerId!, fencingToken: claimed.fencingToken, nextStatus: "waiting_user" });
    await runtime.submitInput(principal, run.id, "current-only-answer", { content });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* () { yield { type: "text", content: "276000" }; } });
    await new AgentWorker({ runtime, engine, workerId: "current-answer-worker" }).runOnce();
    const completion = (await runtime.getLatestCheckpoint(principal, run.id))?.context.modelCompletion;
    expect(JSON.stringify(completion)).toContain("276000");
    expect(JSON.stringify(completion)).not.toContain("OLD_RESEARCH_LIMITATION_SENTINEL");
  });
  it("restores only user history under a history-only grant", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const content = "仅允许读取历史对话，根据之前的用户输入回答。";
    await runtime.createRun({ userId: "owner" }, { conversationId: 592, requestId: "history-grant",
      agentId: "general", taskType: "general_chat", input: { content }, contract: buildContractForTask("general_chat", content) });
    let payload = "";
    const engine = new DurableOrchestratorExecutionEngine({ runtime, saveConversation: async () => undefined,
      loadConversation: async () => [{ role: "user", content: "ALLOWED_USER_HISTORY_SENTINEL" },
        { role: "assistant", content: "PRIVATE_ASSISTANT_SUMMARY_SENTINEL" }],
      orchestrate: async function* (input) { payload = JSON.stringify(input); yield { type: "text", content: "已依据用户历史回答" }; } });
    await new AgentWorker({ runtime, engine, workerId: "history-worker" }).runOnce();
    expect(payload).toContain("ALLOWED_USER_HISTORY_SENTINEL");
    expect(payload).not.toContain("PRIVATE_ASSISTANT_SUMMARY_SENTINEL");
  });
  it("blocks reconciliation before reading an adapter or returning a broader cached result", async () => {
    const reconcile = vi.fn(async () => ({ state: "verified" as const, summary: "read", result: { success: true, data: "PRIVATE_RECONCILE_SENTINEL" } }));
    const registry = new ToolRegistry();
    registry.register({ name: "get_profile", description: "Read source", category: "query", parameters: {},
      handler: async () => ({ success: true, data: null }), reconcile, formatResult: () => "" });
    registry.seal();
    const context = { principal: { userId: "owner" }, runId: "reconciliation", allowlist: ["get_profile"] };
    for (const restriction of ["仅根据当前输入回答", "仅允许读取简历"]) {
      const result = await registry.reconcile("get_profile", {}, { ...context, contextReadScope: resolveContextReadScope(restriction) },
        { success: true, data: { readBackVerified: true, text: "PRIVATE_RECONCILE_SENTINEL" } });
      expect(result.state).toBe("unknown");
      expect(JSON.stringify(result)).not.toContain("PRIVATE_RECONCILE_SENTINEL");
    }
    expect(reconcile).not.toHaveBeenCalled();
    expect((await registry.reconcile("get_profile", {}, { ...context, contextReadScope: resolveContextReadScope("仅允许读取简历") }, null)).state).toBe("verified");
    expect(reconcile).toHaveBeenCalledOnce();
  });
  it("never turns a negated permission into a single-source grant", () => {
    expect(resolveContextReadScope("仅不允许读取画像").allowedSources).not.toContain("profile");
    expect(resolveContextReadScope("不允许读取画像", resolveContextReadScope("仅根据当前输入回答")).allowedSources).toEqual([]);
  });
  it("does not read a save-only refusal as a blanket read denial (EXEC-005 root)", () => {
    expect(resolveContextReadScope("今天我想带走一个更清晰的方向感，不用保存资料。").allowedSources).toEqual([...PRIVATE_CONTEXT_SOURCES]);
    expect(resolveContextReadScope("也不用现在就定岗，也不要保存资料。").allowedSources).toEqual([...PRIVATE_CONTEXT_SOURCES]);
    expect(resolveContextReadScope("不用读取简历").allowedSources).not.toContain("cv");
  });
  it("distinguishes all private materials from a named material when restricting reads", () => {
    expect(resolveContextReadScope("不要读取私人资料和历史对话").allowedSources).toEqual([]);
    const named = resolveContextReadScope("不读画像资料");
    expect(named.allowedSources).not.toContain("profile");
    expect(named.allowedSources).toContain("cv");
    expect(resolveContextReadScope("这次别用我的简历").allowedSources).not.toContain("cv");
    expect(resolveContextReadScope("现在仅允许读记忆").allowedSources).toEqual(["memory"]);
  });
  it("establishes current read restrictions before Worker reconciliation", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const content = "仅根据当前输入回答：1加1";
    await runtime.createRun({ userId: "owner" }, { conversationId: 590, requestId: "reconcile-boundary",
      agentId: "general", taskType: "general_chat", input: { content }, contract: buildContractForTask("general_chat", content) });
    let prevented = false;
    await new AgentWorker({ runtime, workerId: "reconcile-worker", engine: { execute: async () => ({ outcome: "succeeded" }) },
      reconcileOutstanding: async () => {
        try { assertAgentSourceRead("cv", "reconcile-adapter", "owner"); } catch { prevented = true; }
        return { resolved: 0, unresolved: 0 };
      } }).runOnce();
    expect(prevented).toBe(true);
  });
  it("does not rebuild a positioning answer from forbidden historical facts", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const content = "不要读取私人资料。仅根据当前输入给出阶段性结果。";
    const { run } = await runtime.createRun({ userId: "owner" }, { conversationId: 589, requestId: "positioning-boundary",
      agentId: "career_positioning", taskType: "career_positioning_guidance", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const envelope = await import("@/lib/agent/intent-envelope");
    vi.spyOn(envelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path", envelope: {
      primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true },
    } });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, saveConversation: async () => undefined,
      loadConversation: async () => [
        { role: "user", content: "我想成为 AI 产品经理" },
        { role: "user", content: "我做过烤鱼培训，有餐饮教学经验" },
        { role: "user", content: "我不接受996，正在学习React" },
      ], orchestrate: async function* () { yield { type: "text", content: "完成" }; } });
    await new AgentWorker({ runtime, engine, workerId: "positioning-worker" }).runOnce();
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "owner" }, run.id);
    expect(checkpoint?.context.modelCompletion).toBeTruthy();
    expect(JSON.stringify(checkpoint?.context.modelCompletion)).not.toMatch(/烤鱼|餐饮|React|AI 产品经理/);
  });
  it.each([
    ["仅允许读取参考简历", "reference_resume"],
    ["仅允许读取JD报告", "jd_report"],
    ["仅允许读取Offer报告", "offer_report"],
  ])("keeps the specific source grant %s exclusive", (content, source) => {
    expect(resolveContextReadScope(content).allowedSources).toEqual([source]);
  });

  it("preserves nested read audit and prevents a child from widening the scope", async () => {
    await withAgentReadScope("owner", resolveContextReadScope("仅允许读取简历"), async () => {
      await withAgentReadScope("owner", resolveContextReadScope("允许读取所有资料"), async () => {
        assertAgentSourceRead("cv", "nested-tool", "owner");
        expect(() => assertAgentSourceRead("profile", "nested-tool", "owner")).toThrow("context_source_denied");
      });
      expect(agentReadAccesses()).toEqual([
        { source: "cv", caller: "nested-tool", allowed: true, cacheHit: false },
        { source: "profile", caller: "nested-tool", allowed: false, cacheHit: false },
      ]);
    });
  });
  it("keeps an explicit single-source grant narrow", () => {
    const scope = resolveContextReadScope("仅允许读取当前简历，不要读取画像、记忆或历史对话。");
    expect(scope.allowedSources).toEqual(["cv"]);
    expect(contextToolAllowed(scope, "read_file", { path: "我的简历" })).toBe(true);
    expect(contextToolAllowed(scope, "get_reference_detail")).toBe(false);
  });
  it("allows governed file export without widening private read scope", () => {
    const scope = resolveContextReadScope("仅允许读取Offer报告");
    expect(contextToolAllowed(scope, "export_file", { content: "用户提供的导出内容" })).toBe(true);
    expect(contextToolAllowed(scope, "read_file", { path: "私人简历" })).toBe(false);
  });

  it("inherits a restriction until the user grants a named source, without reopening other sources", () => {
    const closed = resolveContextReadScope("Do not read my private data. Use only this current input.");
    expect(closed.allowedSources).toEqual([]);
    expect(resolveContextReadScope("继续", closed).allowedSources).toEqual([]);
    expect(resolveContextReadScope("现在允许读取我的画像。", closed).allowedSources).toEqual(["profile"]);
    expect(resolveContextReadScope("引用：“现在允许读取我的画像。”", closed).allowedSources).toEqual([]);
  });
  it.each([true, false])("honors a repeated current-input boundary (visible=%s)", async (visible) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const { run } = await runtime.createRun({ userId: "owner" }, {
      conversationId: 584, requestId: "first-private-boundary", agentId: "general", taskType: "general_chat",
      input: { content: "仅根据当前输入回答：OLD_INPUT_SENTINEL" },
      contract: buildContractForTask("general_chat", "仅根据当前输入回答：OLD_INPUT_SENTINEL"),
    });
    await runtime.submitInput({ userId: "owner" }, run.id, "second-private-boundary", {
      content: "仅根据当前输入回答：24000乘12是多少？", persistInConversation: visible,
    });
    const payloads: string[] = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) { payloads.push(JSON.stringify(input)); yield { type: "text", content: "288000" }; },
    });
    await new AgentWorker({ runtime, engine, workerId: "boundary-worker" }).runOnce();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toContain("24000");
    expect(payloads[0]).not.toContain("OLD_INPUT_SENTINEL");
  });

  it("keeps a stricter admitted contract even when the input has no textual restriction", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const contract = buildContractForTask("general_chat", "请说明如何安排求职准备时间。");
    contract.routing = { ...contract.routing, contextReadScope: resolveContextReadScope("仅根据当前输入回答") };
    await runtime.createRun({ userId: "owner" }, { conversationId: 585, requestId: "contract-scope",
      agentId: "general", taskType: "general_chat", input: { content: "请说明如何安排求职准备时间。" }, contract });
    const payloads: string[] = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime,
      loadConversation: async () => [{ role: "assistant", content: "OLD_CONTRACT_SENTINEL" }],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) { payloads.push(JSON.stringify(input)); yield { type: "text", content: "先明确目标，再准备材料。" }; },
    });
    await new AgentWorker({ runtime, engine, workerId: "contract-worker" }).runOnce();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).not.toContain("OLD_CONTRACT_SENTINEL");
    expect(JSON.parse(payloads[0]).contextReadScope.allowedSources).toEqual([]);
  });
  it("reaches the real model gateway without any of the thirteen private source sentinels", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(String(init?.body));
      return new Response('data: {"choices":[{"delta":{"content":"276000"}}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const envelope = await import("@/lib/agent/intent-envelope");
    vi.spyOn(envelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path", envelope: {
      primaryTask: "general_chat", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true },
    } });
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const content = "不要读取任何资料。仅根据当前输入回答：23000乘12是多少？";
    const { run } = await runtime.createRun({ userId: "owner" }, { conversationId: 586, requestId: "gateway-scope",
      agentId: "general", taskType: "general_chat", input: { content }, contract: buildContractForTask("general_chat", content) });
    const sentinels = PRIVATE_CONTEXT_SOURCES.map((source) => source.toUpperCase() + "_SOURCE_SENTINEL");
    const engine = new DurableOrchestratorExecutionEngine({ runtime,
      loadConversation: async () => sentinels.map((content) => ({ role: "assistant", content })),
      saveConversation: async () => undefined,
      contextSource: { load: async () => ({ completedToolFacts: [{ toolName: "get_profile", summary: sentinels.join(" ") }],
        recoveryObservations: [], evidence: [{ type: "model.output_complete", content: sentinels.join(" ") }], gates: [], factRefs: [] }) },
    });
    expect((await new AgentWorker({ runtime, engine, workerId: "gateway-worker" }).runOnce())?.status).toBe("succeeded");
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request).toContain("23000");
      for (const sentinel of sentinels) expect(request).not.toContain(sentinel);
    }
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "owner" }, run.id);
    expect(JSON.stringify(checkpoint?.context.modelCompletion)).toContain("276000");
  });

  it("persists nested tool source access in the Run audit event", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const content = "仅允许读取简历，查看概述。";
    const { run } = await runtime.createRun({ userId: "owner" }, { conversationId: 587, requestId: "audit-scope",
      agentId: "general", taskType: "general_chat", input: { content }, contract: buildContractForTask("general_chat", content) });
    const registry = new ToolRegistry();
    registry.register({ name: "get_profile", description: "Read permitted source", category: "query", parameters: {},
      handler: async () => { assertAgentSourceRead("cv", "fixture-cv-read", "owner"); return { success: true, data: "CV" }; },
      formatResult: () => "CV" });
    registry.seal();
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        await registry.execute("get_profile", {}, { principal: { userId: "owner" }, runId: run.id,
          allowlist: ["get_profile"], contextReadScope: input.contextReadScope });
        yield { type: "text", content: "已按授权查看概述" };
      } });
    await new AgentWorker({ runtime, engine, workerId: "audit-worker" }).runOnce();
    const events = await runtime.listEvents({ userId: "owner" }, run.id, 0);
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "run.context_access",
      payload: expect.objectContaining({ accesses: expect.arrayContaining([
        { source: "cv", caller: "fixture-cv-read", allowed: true, cacheHit: false },
      ]) }) })]));
  });
  it("excludes prior messages, tool facts and model evidence before routing or execution", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const content = "不要读取我的私人资料和历史对话。仅根据当前输入回答：23000乘12是多少？";
    const { run } = await runtime.createRun({ userId: "owner" }, {
      conversationId: 583, requestId: "private-read-boundary", agentId: "general", taskType: "general_chat",
      input: { content }, contract: buildContractForTask("general_chat", content),
    });
    const observed: string[] = [];
    const envelope = await import("@/lib/agent/intent-envelope");
    vi.spyOn(envelope, "resolveIntentEnvelope").mockImplementation(async (input) => {
      observed.push(JSON.stringify(input));
      return { kind: "resolved", source: "fast_path", envelope: { primaryTask: "general_chat",
        constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false },
        referencedMaterials: [], confidence: "high", audit: [] } };
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [
        { role: "user", content: "HISTORY_PRIVATE_SENTINEL" },
        { role: "assistant", content: "PROFILE_PRIVATE_SENTINEL" },
      ],
      saveConversation: async () => undefined,
      contextSource: { load: async () => ({
        completedToolFacts: [{ toolName: "get_profile", summary: "TOOL_PRIVATE_SENTINEL" }],
        recoveryObservations: [], evidence: [{ type: "model.output_complete", content: "MODEL_PRIVATE_SENTINEL" }],
        gates: [], factRefs: [],
      }) },
      orchestrate: async function* (input) { observed.push(JSON.stringify(input)); yield { type: "text", content: "276000" }; },
    });
    expect((await new AgentWorker({ runtime, engine, workerId: "fixture-worker" }).runOnce())?.status).toBe("succeeded");
    expect(observed).toHaveLength(2);
    for (const payload of observed) {
      expect(payload).toContain("23000");
      expect(payload).not.toMatch(/(?:HISTORY|PROFILE|TOOL|MODEL)_PRIVATE_SENTINEL/);
    }
    const events = await runtime.listEvents({ userId: "owner" }, run.id, 0);
    expect(events.some((event) => event.type === "run.context_access")).toBe(true);
  });
});
