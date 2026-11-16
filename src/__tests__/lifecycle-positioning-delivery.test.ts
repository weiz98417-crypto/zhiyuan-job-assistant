import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { buildContractForTask } from "@/lib/agent/run-admission";
import type { AgentTaskType } from "@/lib/agent/task-contract";
import type { GuidedSessionState } from "@/lib/agent/guided-session-state";
import type { ExecutionConversationMessage } from "@/lib/agent/runtime/execution-session-service";
import * as intent from "@/lib/agent/intent-envelope";
import * as directives from "@/lib/agent/runtime/server-run-context-directives";
import * as modes from "@/lib/server/agent-mode-service";
import { stableContentHash } from "@/lib/agent/verified-action";

vi.mock("@/lib/server/positioning-guided-session", () => ({ savePositioningGuidedSession: vi.fn(async () => true) }));
vi.mock("@/lib/agent/positioning-grounding", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/agent/positioning-grounding")>(), verifyPositioningGrounding: vi.fn(async () => ({ status: "grounded" })) }));

afterEach(() => vi.restoreAllMocks());

async function execute(
  reply: string | string[],
  prior: ExecutionConversationMessage[],
  exhausted = false,
  contentOverride?: string,
  options: { envelopeTask?: AgentTaskType; activeGuidedSession?: GuidedSessionState | null } = {},
) {
  const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
  const principal = { userId: "lifecycle-delivery-owner" };
  const sceneTurn: ExecutionConversationMessage = { role: "user", itemId: "delivery-scene", content: "重新开始定位" };
  const scene = { kind: "career_positioning_scene" as const, version: 1 as const,
    startAfterTurnId: "delivery-scene", startAfterContent: "重新开始定位", startAfterContentHash: stableContentHash("重新开始定位") };
  prior = [sceneTurn, ...prior];
  const content = contentOverride || "只在当前会话继续定位，不要保存画像和记忆。";
  const created = await runtime.createRun(principal, { requestId: "delivery", conversationId: 680,
    taskType: "career_positioning_guidance", agentId: "profile", input: { content },
    contract: buildContractForTask("career_positioning_guidance", content) });
  const run = (await runtime.claimNextRun({ workerId: "delivery-worker" }))!;
  vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
    envelope: { primaryTask: options.envelopeTask ?? "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
      constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
  vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
    guidedDirective: "", interviewState: undefined, interviewRebindAction: null,
    activeGuidedSession: options.activeGuidedSession ?? null, positioningScene: scene });
  vi.spyOn(modes, "loadAgentMode").mockReturnValue("FRAMEWORK_FROM_SERVER: explore before choosing a role");
  let saved: ExecutionConversationMessage[] = prior;
  let prompt = "";
  let beforeCompletion: unknown[] = [];
  const checkpoint = exhausted ? await runtime.saveCheckpoint({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken,
    boundary: "before_model", context: {}, plan: {}, budgets: { actionAttempts: { safe_tool_replan: 2 } }, factRefs: [] }) : null;
  const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => prior,
    saveConversation: async (_owner, _id, messages) => { saved = messages; }, orchestrate: async function* (input) {
      prompt = input.promptContextInjection || "";
      for (const chunk of typeof reply === "string" ? [reply] : reply) {
        yield { type: "text", content: chunk };
        if (beforeCompletion.length === 0) beforeCompletion = await runtime.listEvents(principal, run.id, 0);
      }
    } });
  let result: Awaited<ReturnType<typeof engine.execute>> | undefined;
  let error: unknown;
  try { result = await engine.execute({ run, checkpoint, signal: new AbortController().signal }); } catch (caught) { error = caught; }
  return { runtime, principal, run, saved, prompt, result, error, beforeCompletion,
    checkpoint: await runtime.getLatestCheckpoint(principal, created.run.id), events: await runtime.listEvents(principal, run.id, 0) };
}

describe("lifecycle positioning delivery", () => {
  it("streams grounded sentence prefixes with a stable identity", async () => {
    const result = await execute(["你参与了周报口径整理。", "这项工作中你最享受的是哪部分？"], [{ role: "user", content: "我参与周报口径整理。" }]);
    const preview = result.beforeCompletion as Array<{ type: string; payload: Record<string, unknown> }>;
    expect(preview.some((event) => event.type === "run.model_output_complete")).toBe(false);
    expect(preview.find((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text")?.payload.event)
      .toMatchObject({ content: "你参与了周报口径整理。" });
    const textEvents = result.events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    expect(textEvents.at(-1)?.payload.event).toMatchObject({ content: "你参与了周报口径整理。这项工作中你最享受的是哪部分？", textMode: "replace" });
    expect(new Set(textEvents.map((event) => (event.payload.event as { itemId: string }).itemId)).size).toBe(1);
    expect(result.saved.findLast((message) => message.role === "assistant")?.itemId).toBe((textEvents.at(-1)?.payload.event as { itemId: string }).itemId);
  });

  it.each([
    "先别收口，请继续问一个最需要了解的具体问题，不要保存。",
    "继续当前自我定位引导，先纠正一下：我26岁，不是已经27岁；Python完全不会且没在学，React才是刚入门且没有实际项目。周报从5小时到2小时只是个人单个环节节省60%，不是团队效率提高60%。请把这些更正用于后续判断，别重问已回答的经历。当前我属于“还没开始找，先搞清楚适合什么”的B类。请读取自我定位引导框架，取出当前阶段的一个具体问题继续，不保存长期画像或记忆。",
    "请提出当前阶段的一个问题让我回答。",
  ])("does not mark a summary successful when the user explicitly requested the next question: %s", async (request) => {
    const result = await execute("我先把这轮自我定位收束成阶段结果。建议找个目标JD核验。", [
      { role: "user", content: "我做运营支持，还没有求职方向。" },
    ], true, request);
    expect(result.result?.outcome).toBe("failed");
    expect(result.saved.filter((message) => message.role === "assistant")).toEqual([]);
    const textEvents = result.events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    expect(textEvents.at(-1)?.payload.event).toMatchObject({ content: "" });
    expect(result.events.find((event) => event.type === "run.response_failed")?.payload).toMatchObject({ toolName: "response_delivery", message: expect.stringContaining("未能生成有效") });
  });
  it("allows a requested stage summary when the user explicitly stops questions", async () => {
    const reply = "你在周报口径整理上有已陈述的经历，可以把运营分析作为待验证方向，下一步核验真实JD。";
    const result = await execute(reply, [{ role: "user", content: "我负责周报口径整理。" }], false,
      "不用继续问我问题了。先给我阶段性总结，不要保存。");
    expect(result.result?.outcome).toBe("succeeded");
    expect(result.saved.findLast((message) => message.role === "assistant")?.content).toBe(reply);
  });
  it("loads the real framework server-side on a continuation and delivers the actual model question", async () => {
    const reply = "你提到周报由你整理、开发同事上线。你最享受的是分析口径，还是跨团队沟通？";
    const result = await execute(reply, [{ role: "user", content: "我负责周报的数据口径。开发同事负责上线。" }]);
    expect(result.prompt).toContain("FRAMEWORK_FROM_SERVER");
    expect(result.result?.outcome).toBe("succeeded");
    expect(result.saved.findLast((message) => message.role === "assistant")?.content).toBe(reply);
    expect(result.checkpoint?.context.modelCompletion).toMatchObject({ contractEvaluation: { canClaimSuccess: true } });
  });

  it("does not turn repeated generic completion into an invented positioning result or a nonexistent question", async () => {
    const result = await execute("操作完成。", [
      { role: "user", content: "我没有方向" }, { role: "assistant", content: "你过去做过哪些工作？" },
      { role: "user", content: "我做运营支持" }, { role: "user", content: "我正在学React" },
    ], true);
    expect(result.result?.outcome).toBe("failed");
    expect(result.checkpoint?.context.modelCompletion).toMatchObject({ contractEvaluation: { canClaimSuccess: false, outcome: "failed" } });
    expect(result.saved.filter((message) => message.role === "assistant").map((message) => message.content)).toEqual(["你过去做过哪些工作？"]);
    expect(result.events.find((event) => event.type === "run.response_failed")?.payload).toMatchObject({ message: expect.stringContaining("未能生成有效") });
    const textEvents = result.events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    expect(textEvents.every((event) => ((event.payload.event as { content?: string })?.content ?? "") === "")).toBe(true);
  });

  it("rejects an unsupported personal skill claim instead of laundering it into a successful template", async () => {
    const result = await execute("你精通React，可以申请高级前端岗位。", [{ role: "user", content: "我只在自学入门React，没有项目。" }], true);
    expect(result.result?.outcome).toBe("failed");
    expect(JSON.stringify(result.events.filter((event) => event.type === "run.ui_event"))).not.toContain("你精通React");
    expect(result.saved.filter((message) => message.role === "assistant")).toEqual([]);
  });

  it("preserves a supported proficiency statement and contextual question", async () => {
    const reply = "你自述熟练使用SQL，这是一条用户陈述，尚需项目核验。你如何处理重复订单？";
    const result = await execute(reply, [{ role: "user", content: "我熟练使用SQL" }]);
    expect(result.result?.outcome).toBe("succeeded");
    expect(result.saved.findLast((message) => message.role === "assistant")?.content).toBe(reply);
  });

  it("replaces a false 'saved' claim with an honest correction when no verified write happened (F2)", async () => {
    const result = await execute("现在这张画像我按你的确认保存。", [{ role: "user", content: "我负责周报口径整理。" }]);
    const saved = result.saved.findLast((message) => message.role === "assistant")?.content || "";
    expect(saved).not.toContain("按你的确认保存");
    expect(saved).toContain("还没有把结果写入");
  });

  it("keeps a response that does not claim a save (F2 control)", async () => {
    const reply = "你负责周报口径整理，这可以作为待验证方向。你想先核验哪个目标岗位？";
    const result = await execute(reply, [{ role: "user", content: "我负责周报口径整理。" }]);
    expect(result.saved.findLast((message) => message.role === "assistant")?.content).toBe(reply);
  });

  it("does not replace a substantive positioning question that says it will not save (EXEC-001)", async () => {
    const reply = "好，目标很清楚——今天不追求“定岗”，而是带走三个东西：**几个值得试的方向、每个方向背后的理由、以及一周内能做的验证动作**。不保存资料，聊完你就带走。\n\n在开始之前，我想先确认一件事，因为它会决定我们从哪儿切入：\n\n你现在更接近哪种情况？\n\n**A.** 已经在投简历找工作了，但投得有点乱，想先校准方向\n**B.** 还没开始找，想先搞清楚自己适合什么\n**C.** 应届生或在校生\n\n选一个最接近的就行，不用纠结。";
    const result = await execute(reply, [{ role: "user", content: "今天我想带走一个更清晰的方向感，不用保存资料。" }]);
    const saved = result.saved.findLast((message) => message.role === "assistant")?.content || "";
    expect(saved).toBe(reply);
    expect(saved).not.toContain("这次还没有把结果写入求职画像");
    const textEvents = result.events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    expect(textEvents.at(-1)?.payload.event).toMatchObject({ content: reply });
  });

  it("keeps a substantive question and appends an honest correction when an unverified save claim is present (EXEC-001)", async () => {
    const result = await execute("画像已保存。你更想先验证哪个方向？", [{ role: "user", content: "我负责周报口径整理。" }]);
    const saved = result.saved.findLast((message) => message.role === "assistant")?.content || "";
    expect(saved).toContain("你更想先验证哪个方向？");
    expect(saved).not.toContain("画像已保存");
    expect(saved).toContain("这次还没有把结果写入求职画像");
  });

  it("does not let a conflicting intent envelope switch an active positioning session to interview (EXEC-002/003)", async () => {
    const activePositioning: GuidedSessionState = {
      taskId: "positioning-694",
      taskType: "career_positioning_guidance",
      agentId: "profile",
      status: "waiting_user",
      phase: "career_direction_discovery",
      startedAt: "2026-11-16T09:48:52.005Z",
      lastUpdatedAt: "2026-11-16T09:48:52.006Z",
    };
    const reply = "你更想先验证哪个方向？";
    const result = await execute(reply, [{ role: "user", content: "我负责周报口径整理。" }], false, undefined, {
      envelopeTask: "interview_coaching",
      activeGuidedSession: activePositioning,
    });
    const switches = result.events.filter((event) => {
      const ui = event.type === "run.ui_event" ? event.payload.event as { type?: string; agentId?: string } : null;
      return ui?.type === "agent_switch" && ui.agentId === "interview";
    });
    expect(switches).toHaveLength(0);
    expect(result.saved.findLast((message) => message.role === "assistant")?.content).toBe(reply);
  });
});
