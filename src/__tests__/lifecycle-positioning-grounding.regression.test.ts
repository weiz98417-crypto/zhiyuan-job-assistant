import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { buildContractForTask } from "@/lib/agent/run-admission";
import * as intent from "@/lib/agent/intent-envelope";
import * as directives from "@/lib/agent/runtime/server-run-context-directives";
import * as modes from "@/lib/server/agent-mode-service";
import { stableContentHash } from "@/lib/agent/verified-action";

const grounding = vi.hoisted(() => vi.fn());
const repair = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/positioning-guided-session", () => ({ savePositioningGuidedSession: vi.fn(async () => true) }));
vi.mock("@/lib/agent/positioning-grounding", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/agent/positioning-grounding")>(), verifyPositioningGrounding: grounding, repairPositioningResponse: repair }));

afterEach(() => { vi.restoreAllMocks(); grounding.mockReset(); repair.mockReset(); });

describe("positioning response grounding", () => {
  it("keeps collecting a response after a prefix verifier outage and publishes only the verified final response", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "grounding-prefix-outage" };
    const content = "我喜欢访谈、梳理流程，不喜欢机械重复录入。";
    await runtime.createRun(principal, { requestId: "grounding-prefix-outage", conversationId: 684,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const run = (await runtime.claimNextRun({ workerId: "grounding-prefix-outage-worker" }))!;
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
    vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: null });
    vi.spyOn(modes, "loadAgentMode").mockReturnValue("Explore without inventing user facts.");
    grounding.mockResolvedValueOnce({ status: "unavailable", reason: "invalid_response" }).mockResolvedValue({ status: "grounded" });
    const response = "你喜欢访谈和梳理流程。在这两类事情中，哪一种更希望成为日常工作的主要部分？";
    let completed = false;
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* () {
        yield { type: "text", content: "你喜欢访谈和梳理流程。" };
        yield { type: "text", content: "在这两类事情中，哪一种更希望成为日常工作的主要部分？" };
        completed = true;
      } });
    expect((await engine.execute({ run, checkpoint: null, signal: new AbortController().signal })).outcome).toBe("succeeded");
    expect(completed).toBe(true);
    const events = await runtime.listEvents(principal, run.id, 0);
    const text = events.filter(event => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    expect(text).toHaveLength(1);
    expect(text[0].payload.event).toMatchObject({ content: response });
    expect(repair).not.toHaveBeenCalled();
  });
  it("continues after an unsupported prefix and publishes only the verified final response", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "grounding-prefix-unsupported" };
    const content = "我喜欢访谈、梳理流程，不喜欢机械重复录入。";
    await runtime.createRun(principal, { requestId: "grounding-prefix-unsupported", conversationId: 685,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const run = (await runtime.claimNextRun({ workerId: "grounding-prefix-unsupported-worker" }))!;
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
    vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: null });
    vi.spyOn(modes, "loadAgentMode").mockReturnValue("Explore without inventing user facts.");
    const finalResponse = "你喜欢访谈和梳理流程。关于成果是否被使用，目前信息还不足。请继续讲讲你的例子。";
    grounding.mockResolvedValueOnce({ status: "grounded" })
      .mockResolvedValueOnce({ status: "unsupported", claims: ["你不在意成果是否被使用"] })
      .mockResolvedValueOnce({ status: "unsupported", claims: ["你不在意成果是否被使用"] });
    repair.mockResolvedValue(finalResponse);
    let generatorFinished = false;
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
      orchestrate: async function* () {
        yield { type: "text", content: "你喜欢访谈和梳理流程。" };
        yield { type: "text", content: "你不在意成果是否被使用。" };
        yield { type: "text", content: "请继续讲讲你的例子。" };
        generatorFinished = true;
      } });
    expect((await engine.execute({ run, checkpoint: null, signal: new AbortController().signal })).outcome).toBe("succeeded");
    expect(generatorFinished).toBe(true);
    const events = await runtime.listEvents(principal, run.id, 0);
    const text = events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    const contents = text.map((event) => (event.payload.event as { content: string }).content);
    expect(contents.at(-1)).toBe(finalResponse);
    expect(contents.some((value) => value.includes("你不在意成果是否被使用"))).toBe(false);
    expect(contents).toContain("");
  });
  it("repairs one unsupported generation into a verified contextual question without asking the user to retry", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "grounding-repair" };
    const content = "我喜欢访谈、梳理流程、用数据验证，不喜欢机械重复录入。未验证FAQ效果不代表我不在乎成果被使用。";
    await runtime.createRun(principal, { requestId: "grounding-repair", conversationId: 683,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const run = (await runtime.claimNextRun({ workerId: "grounding-repair-worker" }))!;
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
    const scene = { kind: "career_positioning_scene" as const, version: 1 as const,
      startAfterTurnId: "repair-scene", startAfterContent: "重新开始定位", startAfterContentHash: stableContentHash("重新开始定位") };
    vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: scene });
    vi.spyOn(modes, "loadAgentMode").mockReturnValue("Explore without inventing user facts.");
    grounding.mockResolvedValue({ status: "unsupported", claims: ["你不在乎成果被使用"] });
    const corrected = "你喜欢访谈、梳理流程、用数据验证。就这三类事情而言，哪一类最愿意投入更多时间？";
    repair.mockResolvedValue(corrected);
    let saved: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [{ role: "user", itemId: "repair-scene", content: "重新开始定位" }],
      saveConversation: async (_principal, _conversationId, messages) => { saved = messages; },
      orchestrate: async function* () { yield { type: "text", content: "你不在乎成果被使用。" }; } });
    const result = await engine.execute({ run, checkpoint: null, signal: new AbortController().signal });
    expect(result.outcome).toBe("succeeded");
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair.mock.calls[0][0].messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", content })]));
    const events = await runtime.listEvents(principal, run.id, 0);
    const visible = events.filter(event => event.type === "run.ui_event").map(event => JSON.stringify(event.payload)).join("\n");
    expect(visible).toContain(corrected);
    expect(visible).not.toContain("请重试");
    expect(visible).not.toContain("你不在乎成果被使用");
    expect(JSON.stringify(saved)).toContain(corrected);
  });
  it("waits for verification before publishing a sentence", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "grounding-gate" };
    const content = "我负责周报口径核对。";
    await runtime.createRun(principal, { requestId: "grounding-gate", conversationId: 681,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const run = (await runtime.claimNextRun({ workerId: "grounding-gate-worker" }))!;
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
    vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: null });
    vi.spyOn(modes, "loadAgentMode").mockReturnValue("Explore without inventing user facts.");
    let unblock: () => void = () => undefined;
    let started: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { unblock = resolve; });
    grounding.mockImplementation(async () => { started(); await gate; return { status: "grounded" }; });
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async () => undefined, orchestrate: async function* () {
        yield { type: "text", content: "你负责周报口径核对。" };
        yield { type: "text", content: "你最喜欢哪一部分？" };
      } });
    const execution = engine.execute({ run, checkpoint: null, signal: new AbortController().signal });
    await entered;
    const before = await runtime.listEvents(principal, run.id, 0);
    expect(before.some((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text")).toBe(false);
    unblock();
    expect((await execution).outcome).toBe("succeeded");
    const after = await runtime.listEvents(principal, run.id, 0);
    const text = after.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    expect(text.map((event) => (event.payload.event as { content: string }).content)).toContain("你负责周报口径核对。");
    expect(text.at(-1)?.payload.event).toMatchObject({ content: "你负责周报口径核对。你最喜欢哪一部分？", textMode: "replace" });
    expect(new Set(text.map((event) => (event.payload.event as { itemId: string }).itemId)).size).toBe(1);
  });

  it.each([
    { status: "unsupported", claims: ["不在意它是否被使用"], notice: "尚未得到你的陈述支持" },
    { status: "unavailable", reason: "verification_failed", notice: "无法完成回复的事实核对" },
  ])("continues collecting after a grounded prefix when a later sentence is $status", async (verdict) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "grounding-late" };
    const content = "我更喜欢归类，是否被使用我没有验证。";
    await runtime.createRun(principal, { requestId: "grounding-late", conversationId: 682,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const run = (await runtime.claimNextRun({ workerId: "grounding-late-worker" }))!;
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
    vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: null });
    vi.spyOn(modes, "loadAgentMode").mockReturnValue("Explore without inventing user facts.");
    grounding.mockResolvedValueOnce({ status: "grounded" }).mockResolvedValue(verdict);
    let thirdChunkRead = false;
    let saved: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => { saved = messages; }, orchestrate: async function* () {
        yield { type: "text", content: "你喜欢整理归类。" };
        yield { type: "text", content: "你不在意它是否被使用。" };
        thirdChunkRead = true;
        yield { type: "text", content: "请继续讲讲。" };
      } });
    const result = await engine.execute({ run, checkpoint: null, signal: new AbortController().signal });
    const events = await runtime.listEvents(principal, run.id, 0);
    const text = events.filter((event) => event.type === "run.ui_event" && (event.payload.event as { type?: string })?.type === "text");
    const contents = text.map((event) => (event.payload.event as { content: string }).content);
    expect(contents).toContain("你喜欢整理归类。");
    expect(contents.some((value) => value.includes("不在意它是否被使用"))).toBe(false);
    expect(contents.at(-1)).toBe("");
    expect(events.find((event) => event.type === "run.response_failed")?.payload).toMatchObject({
      toolName: "positioning_grounding", message: expect.stringContaining(verdict.notice),
    });
    expect(JSON.stringify(saved)).not.toContain(verdict.notice);
    expect(new Set(text.map((event) => (event.payload.event as { itemId: string }).itemId)).size).toBe(1);
    expect(thirdChunkRead).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("不在意它是否被使用");
    expect(result.outcome).toBe("failed");
  });

  it.each([
    { status: "unsupported", claims: ["而不是它被用上的那一刻"], notice: "尚未得到你的陈述支持" },
    { status: "unavailable", reason: "verification_failed", notice: "无法完成回复的事实核对" },
  ])("does not expose unverified prose when verification is $status", async (verdict) => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "grounding-repro" };
    const content = "我更喜欢把相似问题梳理归类，别人是否真的用它查找，我没有验证过。";
    await runtime.createRun(principal, { requestId: "grounding-repro", conversationId: 680,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content },
      contract: buildContractForTask("career_positioning_guidance", content) });
    const run = (await runtime.claimNextRun({ workerId: "grounding-worker" }))!;
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true } } });
    vi.spyOn(directives, "buildServerRunContextDirectives").mockResolvedValue({ interviewContext: "", rebindContext: "",
      guidedDirective: "", interviewState: undefined, interviewRebindAction: null, activeGuidedSession: null, positioningScene: null });
    vi.spyOn(modes, "loadAgentMode").mockReturnValue("Explore without inventing user facts.");
    const unsafe = "让你有劲的是把它理对，而不是它被用上的那一刻。";
    grounding.mockResolvedValue(verdict);
    let generatorReachedNextChunk = false;
    let saved: Array<{ role: string; content: string }> = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [],
      saveConversation: async (_principal, _conversationId, messages) => { saved = messages; }, orchestrate: async function* () {
        yield { type: "text", content: unsafe.slice(0, 12) };
        yield { type: "text", content: unsafe.slice(12) };
        generatorReachedNextChunk = true;
        yield { type: "text", content: "你能举个具体例子吗？" };
      } });
    const result = await engine.execute({ run, checkpoint: null, signal: new AbortController().signal });
    const events = await runtime.listEvents(principal, run.id, 0);
    const visible = events.filter((event) => event.type === "run.ui_event").map((event) => JSON.stringify(event.payload)).join("\n");
    expect(visible).not.toContain("而不是它被用上的那一刻");
    expect(visible).not.toContain(verdict.notice);
    expect(events.find((event) => event.type === "run.response_failed")?.payload).toMatchObject({
      toolName: "positioning_grounding", message: expect.stringContaining(verdict.notice),
    });
    expect(JSON.stringify(saved)).not.toContain(verdict.notice);
    expect(result.outcome).toBe("failed");
    expect(grounding).toHaveBeenCalled();
    expect(generatorReachedNextChunk).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("而不是它被用上的那一刻");
  });
});
