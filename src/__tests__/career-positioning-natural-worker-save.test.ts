import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import type { GovernedToolAttemptExecutor } from "@/lib/agent/runtime/governed-tool-attempt";
import type { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { stableContentHash } from "@/lib/agent/verified-action";

vi.mock("@/lib/agent/positioning-grounding", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/agent/positioning-grounding")>(), verifyPositioningGrounding: vi.fn(async () => ({ status: "grounded" })) }));

const harness = vi.hoisted(() => ({ executor: null as GovernedToolAttemptExecutor | null, runtime: null as DurableAgentRunService | null }));
vi.mock("@/lib/agent/runtime/runtime-factory", () => ({ getDurableAgentRuntime: () => harness.runtime, isDurableAgentRuntimeAvailable: () => true }));
vi.mock("@/lib/agent/runtime/governed-tool-runtime", () => ({
  executeGovernedRuntimeTool: (input: Parameters<GovernedToolAttemptExecutor["execute"]>[0]) => harness.executor!.execute(input),
}));
let database: PostgresFixture | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await database?.close();
  database = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("natural positioning summary to approved persistence", () => {
  it.each([false, true])("preserves model prose, presents a frozen source review, then respects forbidden writes=%s", async (forbidden) => {
    vi.resetModules();
    database = await createPostgresFixture();
    const { AgentWorker } = await import("@/lib/agent/runtime/agent-worker");
    const { DurableAgentRunService, InMemoryAgentRunStore } = await import("@/lib/agent/runtime/durable-agent-run");
    const { DurableOrchestratorExecutionEngine } = await import("@/lib/agent/runtime/durable-orchestrator-engine");
    const { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } = await import("@/lib/agent/runtime/governed-tool-attempt");
    const { buildContractForTask } = await import("@/lib/agent/run-admission");
    const intent = await import("@/lib/agent/intent-envelope");
    const userId = "natural-positioning-worker";
    const principal = { userId };
    await database.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1, $1, 'fixture', '林澄', 'member', 'active')", [userId]);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const conversationId = await repositories.sessions.create({ title: "自然定位总结保存", messages: [
      { role: "user", itemId: "scene-start", content: "重新开始定位" },
      { role: "user", itemId: "personal-work", content: "我本科毕业，做了四年运营支持。我负责周报口径核对，开发同事负责正式上线。" },
      { role: "user", itemId: "personal-project", content: "我把80条历史工单整理成FAQ分类。我负责的周报从5小时降到2小时，不是团队效率提高60%。" },
      { role: "user", itemId: "chosen-role", content: "我选择业务分析作为主方向。我希望杭州优先，税前月薪底线18K、目标22K，正式全职。" },
    ], agentState: { careerPositioningScene: { kind: "career_positioning_scene", version: 1,
      startAfterTurnId: "scene-start", startAfterContent: "重新开始定位", startAfterContentHash: stableContentHash("重新开始定位") } } }, userId);
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    harness.runtime = runtime;
    const registry = (await import("@/lib/agent/tools")).default;
    harness.executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore(), undefined, runtime);
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    vi.spyOn(intent, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "fast_path",
      envelope: { primaryTask: "career_positioning_guidance", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: forbidden ? "forbidden" : "allowed", noProfileWrite: forbidden,
          noResumeWrite: false, noReferenceResumeWrite: false } } });
    const natural = "你提供的周报口径核对和FAQ分类经历，可以作为业务分析方向的探索起点。方向是你自己的选择，岗位能力仍需用具体JD验证。";
    const worker = new AgentWorker({ runtime, workerId: "natural-positioning-worker", engine: new DurableOrchestratorExecutionEngine({
      runtime, orchestrate: async function* (input) {
        if (input.frozenToolCall) {
          yield* agentLoopServer({ systemPrompt: "Only execute the approved operation", messages: input.messages,
            taskContract: input.taskContract, frozenToolCall: input.frozenToolCall,
            executionContext: { principal, runId: input.runId, conversationId: input.sessionId,
              workerId: input.workerId, fencingToken: input.fencingToken, requestId: input.requestId, allowlist: ["mine_profile"] } });
        } else yield { type: "text", content: natural };
      },
    }) });
    const summaryInput = "请给我阶段性结论和保存前审阅对象。" + (forbidden ? "仅本会话讨论，不要保存画像。" : "");
    await runtime.createRun(principal, { requestId: "natural-summary", conversationId,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content: summaryInput },
      contract: buildContractForTask("career_positioning_guidance", summaryInput) });
    expect((await worker.runOnce())?.status).toBe("succeeded");
    const { loadExecutionConversation } = await import("@/lib/agent/runtime/execution-session-service");
    const summary = (await loadExecutionConversation(principal, conversationId)).findLast((message) => message.role === "assistant")!;
    expect(summary.content.startsWith(natural)).toBe(true);
    expect(summary.content).toContain("保存前来源审阅");
    expect(summary.content).toContain("我把80条历史工单整理成FAQ分类");
    expect(summary.content).toContain("税前月薪底线18K、目标22K");
    expect(summary.toolResult).toHaveProperty("careerPositioningReview");
    expect(await repositories.profiles.get(userId)).toBeUndefined();
    expect(await repositories.signals.query({}, userId)).toEqual([]);

    await runtime.createRun(principal, { requestId: "natural-confirm", conversationId,
      taskType: "career_positioning_guidance", agentId: "profile", input: { content: "确认保存" },
      contract: buildContractForTask("career_positioning_guidance", "确认保存", undefined,
        { writePolicy: forbidden ? "forbidden" : "allowed", noProfileWrite: forbidden, noResumeWrite: false, noReferenceResumeWrite: false }) });
    const confirmation = await worker.runOnce();
    expect(confirmation?.status, JSON.stringify({ confirmation, checkpoint: confirmation && await runtime.getLatestCheckpoint(principal, confirmation.id), events: confirmation && await runtime.listEvents(principal, confirmation.id, 0) })).toBe(forbidden ? "waiting_user" : "succeeded");
    const saved = await repositories.profiles.get(userId);
    if (forbidden) {
      expect(saved).toBeUndefined();
      expect(await repositories.signals.query({}, userId)).toEqual([]);
    } else {
      const goals = JSON.parse(saved!.goals_json!);
      expect(goals.targetRoles).toEqual([{ role: "业务分析", level: "待验证" }]);
      expect(goals.positioningSourceEvidence).toEqual(expect.arrayContaining([
        expect.objectContaining({ claim: "我把80条历史工单整理成FAQ分类" }),
        expect.objectContaining({ claim: "税前月薪底线18K、目标22K" }),
      ]));
      expect((await repositories.signals.query({ source: "dingwei" }, userId))).toHaveLength(1);
      const reply = (await loadExecutionConversation(principal, conversationId)).findLast((message) => message.role === "assistant")!;
      expect(reply.content).toContain("读回");
    }
  });
});
