import { describe, expect, it } from "vitest";
import { routeAgentTask } from "@/lib/agent/task-routing";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { readUserRunEventBatch, UserRunEventReader } from "@/lib/agent/runtime/run-event-projection";
import { mergeServerTranscript } from "@/lib/agent/transcript-merge";
import { admitAgentRun } from "@/lib/agent/run-admission";

describe("lifecycle dialogue continuation", () => {
  it("keeps distinct completions even when adjacent model replies contain identical text", () => {
    const first = { role: "assistant", itemId: "run:a:completion:one:assistant", content: "好的。", timestamp: "2026-11-04T10:00:00Z" };
    const second = { ...first, itemId: "run:a:completion:two:assistant", timestamp: "2026-11-04T10:00:01Z" };
    expect(mergeServerTranscript([second], [first]).map((message) => message.itemId)).toEqual([first.itemId, second.itemId]);
  });
  it("keeps an answer and its no-save constraint in the current positioning task", () => {
    const route = routeAgentTask({ agentId: "profile",
      content: "我参与需求梳理，开发同事负责上线。只在当前会话使用，不要保存画像和记忆。",
      activeTask: { taskId: "positioning", taskType: "career_positioning_guidance", agentId: "profile",
        status: "waiting_user", startedAt: "2026-11-04T10:00:00Z", lastUpdatedAt: "2026-11-04T10:00:00Z" } });
    expect(route.taskType).toBe("career_positioning_guidance");
    expect(route.requiresClarification).not.toBe(true);
    expect(route.contractPolicy).toBe("guidance");
    const admission = admitAgentRun({ conversationId: 680, input: { content: "我参与需求梳理，开发同事负责上线。只在当前会话使用，不要保存画像和记忆。" },
      entryHints: { agentId: "profile" }, activeRun: { id: "positioning", taskType: "career_positioning_guidance", status: "waiting_user", contract: null } });
    expect(admission.kind).toBe("continue_current_run");
    expect(admission.contract?.routing?.intentConstraints).toMatchObject({ noProfileWrite: true });
  });

  it("starts each completion with its own text during live reads and paginated reconnects", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "lifecycle-projection" };
    await runtime.createRun(principal, { requestId: "first", conversationId: null,
      taskType: "general_chat", agentId: "general", input: { content: "第一轮" } });
    const run = (await runtime.claimNextRun({ workerId: "projection-worker" }))!;
    const record = (type: string, payload: Record<string, unknown>) => runtime.recordEvent({ runId: run.id,
      workerId: run.ownerId!, fencingToken: run.fencingToken, type, payload });
    const first = await record("run.ui_event", { completionId: "first", event: { type: "text", content: "第一轮回答。" } });
    const reader = new UserRunEventReader(runtime, principal, run.id);
    await reader.read(0);
    await record("run.model_output_complete", { completionId: "second" });
    await record("run.ui_event", { completionId: "second", event: { type: "text", content: "第二轮回答。" } });
    const live = await reader.read(first.sequence);
    expect(live.at(-1)?.payload.event).toMatchObject({ content: "第二轮回答。", textMode: "replace", itemId: `run:${run.id}:completion:second:assistant` });
    const paginated = { listEvents: async (...args: Parameters<typeof runtime.listEvents>) => (await runtime.listEvents(...args)).slice(0, 1) };
    let cursor = first.sequence;
    const replayed = [];
    while (true) {
      const batch = await readUserRunEventBatch(paginated, principal, run.id, cursor);
      if (!batch.length) break;
      replayed.push(...batch);
      cursor = batch.at(-1)!.sequence;
    }
    expect(replayed.at(-1)?.payload.event).toMatchObject({ content: "第二轮回答。", textMode: "replace" });
  });
});
