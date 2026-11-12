import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/positioning-guided-session", () => ({ savePositioningGuidedSession: vi.fn(async () => true) }));
vi.mock("@/lib/agent/positioning-grounding", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/agent/positioning-grounding")>(), verifyPositioningGrounding: vi.fn(async () => ({ status: "grounded" })) }));
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { buildCareerPositioningFallback } from "@/lib/agent/career-positioning-result";
import { agentLoopServer } from "@/lib/agent/loop/server-runner";
import type { ExecutionConversationMessage } from "@/lib/agent/runtime/execution-session-service";
import * as intentEnvelope from "@/lib/agent/intent-envelope";
import * as contextDirectives from "@/lib/agent/runtime/server-run-context-directives";
import * as positioningService from "@/lib/server/career-positioning-service";
import * as dataRepositories from "@/lib/data-repositories";
import { stableContentHash } from "@/lib/agent/verified-action";
import { startOrContinueGuidedSession } from "@/lib/agent/guided-session-state";
import { savePositioningGuidedSession } from "@/lib/server/positioning-guided-session";

const governed = vi.hoisted(() => vi.fn());
vi.mock("@/lib/agent/runtime/governed-tool-runtime", () => ({ executeGovernedRuntimeTool: governed }));
const model = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/model-gateway", async (original) => ({ ...(await original<Record<string, unknown>>()), streamChat: model }));
afterEach(() => { vi.restoreAllMocks(); governed.mockReset(); model.mockReset(); vi.mocked(savePositioningGuidedSession).mockClear(); });

describe("positioning confirmation through the Worker", () => {
  it("rejects unsupported conclusions and delivers a regenerated answer grounded in education and contribution boundaries", async () => {
    const principal = { userId: "positioning-facts-owner" };
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    let transcript: ExecutionConversationMessage[] = [
      { role: "user", itemId: "education", content: "我本科毕业。我朋友是博士。" },
      { role: "user", itemId: "contribution", content: "我只协助数据清洗，团队把处理时间从5天降到2天。我还在学React，不会Python。" },
    ];
    const source = "根据这些材料给我结论";
    const created = await runtime.createRun(principal, { requestId: "positioning-facts", conversationId: 89,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content: source },
      contract: buildContractForTask("career_positioning_guidance", source) });
    vi.spyOn(intentEnvelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false } } });
    vi.spyOn(contextDirectives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: null });
    let attempts = 0;
    const grounded = "你自述本科毕业，只协助数据清洗；团队把处理时间从5天降到2天不能写成你的个人成果。React 正在学习，Python 尚未掌握。[未知] 技能深度还需要项目核验。来源证据是本轮用户原文。你在清洗中具体处理了哪种异常？";
    const worker = new AgentWorker({ workerId: "positioning-facts-worker", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => transcript,
        saveConversation: async (_principal, _conversation, messages) => { transcript = messages; },
        orchestrate: async function* (input) {
          yield* fixtureToolReceipt(input, { type: "tool_result", name: "mine_profile", success: true, data: { stage: 3, done: false } });
          yield { type: "text", content: attempts++ === 0 ? "没有硕博学历。学历层次尚未提供。建议把协助改写为独立负责整个项目。" : grounded };
        },
      }) });
    expect((await worker.runOnce())?.status).toBe("queued");
    expect(transcript.some((message) => message.content.includes("没有硕博学历"))).toBe(false);
    const completed = await worker.runOnce();
    expect(completed, JSON.stringify((await runtime.getLatestCheckpoint(principal, created.run.id))?.context.recovery))
      .toMatchObject({ id: created.run.id, status: "succeeded" });
    const reply = transcript.findLast((message) => message.role === "assistant")?.content || "";
    expect(reply).toContain("本科");
    expect(reply).toContain("只协助数据清洗");
    expect(reply).toContain("团队把处理时间从5天降到2天");
    expect(reply).toContain("React 正在学习");
    expect(reply).toContain("Python 尚未掌握");
    expect(reply).toContain("[未知]");
    expect(reply).toContain("来源证据");
    expect(reply).not.toMatch(/没有硕博学历|学历层次尚未提供|独立负责整个项目/);
  });

  it.each([
    { scenario: "verified", forbidden: false, verified: true, success: true },
    { scenario: "forbidden", forbidden: true, verified: true, success: true },
    { scenario: "unverified", forbidden: false, verified: false, success: true },
    { scenario: "failed", forbidden: false, verified: false, success: false },
  ])("releases positioning only after confirmed verified write: $scenario", async ({ scenario, forbidden, verified, success }) => {
    const principal = { userId: "worker-positioning-owner" };
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const userMessages = [
      { role: "user" as const, content: "我想做AI产品", itemId: "goal" },
      { role: "user" as const, content: "我还在学React，不会Python", itemId: "learn" },
      { role: "user" as const, content: "先给我阶段性结论", itemId: "conclusion" },
    ];
    const displayed = buildCareerPositioningFallback({ messages: userMessages, assistantText: "定位结论：AI 产品经理" })!;
    expect(displayed).toContain("来源证据");
    const sceneTurn = { role: "user" as const, content: "重新开始定位", itemId: "confirm-scene" };
    const scene = { kind: "career_positioning_scene" as const, version: 1 as const,
      startAfterTurnId: sceneTurn.itemId, startAfterContent: sceneTurn.content, startAfterContentHash: stableContentHash(sceneTurn.content) };
    let transcript: ExecutionConversationMessage[] = [sceneTurn, ...userMessages, { role: "assistant", content: displayed }];
    const contract = buildContractForTask("career_positioning_guidance", "自我定位", undefined, {
      writePolicy: forbidden ? "forbidden" : "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false,
    });
    const created = await runtime.createRun(principal, { requestId: "positioning-worker-confirm", conversationId: 82,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content: "确认保存" }, contract });
    const activeSession = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });
    vi.spyOn(contextDirectives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: activeSession, positioningScene: scene });
    vi.spyOn(intentEnvelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false } } });
    governed.mockImplementation(async (input) => ({ runDirective: "continue", attempt: { result: input.policyDenial || {
      success, data: { done: true, readBackVerified: verified, summary: verified ? "定位假设已依据原始来源保存，并完成读回核对。" : "读回未确认。" }, errorCategory: success ? "ok" : "database",
      binding: { runId: input.runId, userId: input.principal.userId, toolName: input.toolName,
        attemptId: "positioning-fixture-attempt", argsHash: hashToolInput(input.args) },
    } } }));
    model.mockImplementation(() => { throw new Error("Positioning confirmation must not invoke model"); });
    const worker = new AgentWorker({ workerId: "positioning-confirm-worker", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => transcript,
        saveConversation: async (_principal, _conversation, messages) => { transcript = messages; },
        orchestrate: (input) => agentLoopServer({ systemPrompt: "profile", messages: input.messages,
          taskContract: input.taskContract, frozenToolCall: input.frozenToolCall,
          executionContext: { principal, runId: input.runId, conversationId: input.sessionId,
            workerId: input.workerId, fencingToken: input.fencingToken, requestId: input.requestId, allowlist: ["mine_profile"] } }),
      }) });
    const result = await worker.runOnce();
    expect(result).toMatchObject({ id: created.run.id, taskType: "profile_update", agentId: "profile" });
    if (scenario === "verified" || scenario === "forbidden") expect(result?.status).toBe(forbidden ? "waiting_user" : "succeeded");
    expect(governed).toHaveBeenCalledTimes(1);
    expect(governed).toHaveBeenCalledWith(expect.objectContaining({ runId: created.run.id, principal,
      toolName: "mine_profile", args: { action: "complete" }, requestId: "positioning-worker-confirm",
      taskContract: expect.objectContaining({ taskType: "profile_update" }),
      ...(forbidden ? { policyDenial: expect.objectContaining({ success: false, errorCategory: "policy_denied" }) } : {}),
    }));
    expect(model).not.toHaveBeenCalled();
    expect(transcript.filter((message) => message.role === "user" && message.content === "确认保存")).toHaveLength(1);
    if (scenario === "verified" || scenario === "forbidden") {
      expect(transcript.findLast((message) => message.role === "assistant")?.content).toContain(forbidden ? "禁止" : "读回");
    }
    const completeWrites = vi.mocked(savePositioningGuidedSession).mock.calls.filter((call) => call[2].status === "completed");
    expect(completeWrites).toHaveLength(scenario === "verified" ? 1 : 0);
    if (scenario === "verified") expect(completeWrites[0]).toEqual([principal, 82,
      expect.objectContaining({ taskId: activeSession.taskId, status: "completed" }), expect.any(String), created.run.id]);
  });

  it.each([false, true])("does not reuse a prior conclusion after a persisted reset, including reset during this loop=%s", async (resetInLoop) => {
    const principal = { userId: "worker-positioning-reset-owner" };
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const oldMessages = [
      { role: "user" as const, content: "我想做AI产品", itemId: "old-goal" },
      { role: "user" as const, content: "我精通React", itemId: "old-skill" },
      { role: "user" as const, content: "先给我阶段性结论", itemId: "old-close" },
    ];
    const displayed = buildCareerPositioningFallback({ messages: oldMessages, assistantText: "定位结论：AI 产品经理" })!;
    const reset = { role: "user" as const, content: "重新开始定位", itemId: "positioning-reset" };
    const scene = { kind: "career_positioning_scene" as const, version: 1 as const,
      startAfterTurnId: reset.itemId, startAfterContent: reset.content, startAfterContentHash: stableContentHash(reset.content) };
    let transcript: ExecutionConversationMessage[] = [...oldMessages, { role: "assistant", content: displayed }, reset];
    vi.spyOn(contextDirectives, "buildServerRunContextDirectives").mockResolvedValue({
      interviewContext: "", rebindContext: "", guidedDirective: "", interviewState: undefined,
      interviewRebindAction: null, activeGuidedSession: null, positioningScene: resetInLoop ? null : scene,
    });
    const reload = vi.spyOn(positioningService, "loadCareerPositioningScene").mockResolvedValue(scene);
    const source = resetInLoop ? reset.content : "确认保存";
    const created = await runtime.createRun(principal, { requestId: "positioning-worker-reset", conversationId: 83,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content: source },
      contract: buildContractForTask("career_positioning_guidance", source) });
    vi.spyOn(intentEnvelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false } } });
    let attempts = 0;
    const orchestration = vi.fn(async function* (input) {
      expect(input.frozenToolCall).toBeUndefined();
      yield* fixtureToolReceipt(input, { type: "tool_result", name: "mine_profile", success: true, data: resetInLoop
        ? { reset: true, stage: 0, done: false, readBackVerified: true, careerPositioningScene: scene }
        : { stage: 0, done: false } });
      yield { type: "text", content: attempts++ === 0 ? "定位结论：你精通React，适合AI产品经理" : "新的定位场次还没有你的实际经历。你希望先梳理哪段工作？" };
    });
    const worker = new AgentWorker({ workerId: "positioning-reset-worker", runtime,
      engine: new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => transcript,
        saveConversation: async (_principal, _conversation, messages) => { transcript = messages; }, orchestrate: orchestration }) });
    expect((await worker.runOnce())?.status).toBe("queued");
    const completed = await worker.runOnce();
    expect(completed, JSON.stringify((await runtime.getLatestCheckpoint(principal, created.run.id))?.context.recovery)).toMatchObject({ id: created.run.id, taskType: "career_positioning_guidance", status: "succeeded" });
    expect(orchestration).toHaveBeenCalledTimes(2);
    expect(governed).not.toHaveBeenCalled();
    expect(transcript.findLast((message) => message.role === "assistant")?.content).toContain("还没有你的实际经历");
    expect(transcript.findLast((message) => message.role === "assistant")?.content).not.toContain("你精通React");
    if (resetInLoop) {
      expect(reload).toHaveBeenCalledWith(principal, 83);
      expect(transcript.find((message) => message.toolName === "mine_profile")?.toolResult).toMatchObject({
        kind: "silent", status: "success", readBackVerified: true, careerPositioningReset: scene, durableRunId: created.run.id,
      });
      vi.spyOn(contextDirectives, "buildServerRunContextDirectives").mockResolvedValue({
        interviewContext: "", rebindContext: "", guidedDirective: "", interviewState: undefined,
        interviewRebindAction: null, activeGuidedSession: null, positioningScene: null,
      });
      const followup = await runtime.createRun(principal, { requestId: "positioning-worker-lost-reset", conversationId: 83,
        taskType: "career_positioning_guidance", agentId: "profile", input: { content: "确认保存" },
        contract: buildContractForTask("career_positioning_guidance", "确认保存") });
      const blocked = await worker.runOnce();
      expect(blocked?.id).toBe(followup.run.id);
      expect(blocked?.status).not.toBe("succeeded");
      expect(orchestration).toHaveBeenCalledTimes(2);
      expect((await runtime.getLatestCheckpoint(principal, followup.run.id))?.context.recovery).toMatchObject({
        observation: { fingerprint: expect.stringContaining("场次边界丢失") },
      });
    }
  });
});

describe("server-owned positioning scene directives", () => {
  it("reads the persisted scene instead of a client-advertised reset boundary", async () => {
    const content = "重新开始定位";
    const scene = { kind: "career_positioning_scene", version: 1, startAfterTurnId: "server-reset",
      startAfterContent: content, startAfterContentHash: stableContentHash(content) };
    const repositories = { sessions: { get: vi.fn(async () => ({ agent_state_json: JSON.stringify({ careerPositioningScene: scene }) })) } };
    vi.spyOn(dataRepositories, "getDataRepositories").mockReturnValue(repositories as unknown as ReturnType<typeof dataRepositories.getDataRepositories>);
    expect(await contextDirectives.buildServerRunContextDirectives({ principal: { userId: "scene-owner" }, conversationId: 84,
      content: "继续", agentState: { careerPositioningScene: { ...scene, startAfterTurnId: "client-forgery" } } }))
      .toMatchObject({ positioningScene: scene });
    expect(repositories.sessions.get).toHaveBeenCalledWith(84, "scene-owner");
  });

  it.each(["not-json", JSON.stringify({ careerPositioningScene: { startAfterTurnId: "broken" } })])("rejects corrupted persisted positioning state %s", async (state) => {
    const repositories = { sessions: { get: async () => ({ agent_state_json: state }) } };
    vi.spyOn(dataRepositories, "getDataRepositories").mockReturnValue(repositories as unknown as ReturnType<typeof dataRepositories.getDataRepositories>);
    await expect(contextDirectives.buildServerRunContextDirectives({ principal: { userId: "scene-owner" }, conversationId: 84,
      content: "确认保存" })).rejects.toThrow();
  });

  it("keeps an unrelated task independent of a damaged prior positioning scene", async () => {
    const repositories = { sessions: { get: async () => ({ agent_state_json: JSON.stringify({ careerPositioningScene: { startAfterTurnId: "broken" } }) }) } };
    vi.spyOn(dataRepositories, "getDataRepositories").mockReturnValue(repositories as unknown as ReturnType<typeof dataRepositories.getDataRepositories>);
    await expect(contextDirectives.buildServerRunContextDirectives({ principal: { userId: "scene-owner" }, conversationId: 84,
      content: "评估这个JD", includePositioningScene: false })).resolves.toMatchObject({ positioningScene: null });
  });
});
import { fixtureToolReceipt } from "./fixtures/tool-receipt";
import { hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";
