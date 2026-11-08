import { describe, expect, it, vi } from "vitest";
import {
  DurableAgentRunService,
  InMemoryAgentRunStore,
} from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { projectDurableUiEvent, readUserRunEventBatch, UserRunEventReader } from "@/lib/agent/runtime/run-event-projection";
import { accumulateDurableTextEvent } from "@/lib/agent/runtime/durable-text-observer";
import { AgentItemAssembler, projectConversationItems } from "@/lib/agent/item-projection";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { projectAgentMessages } from "@/lib/agent/surface-projection";

const resolveIntentEnvelope = vi.hoisted(() => vi.fn());

vi.mock("@/lib/agent/intent-envelope", () => ({
  resolveIntentEnvelope,
}));

describe("agent runtime protocol regressions", () => {
  it("applies a confident envelope redirect to execution and records the switch", async () => {
    resolveIntentEnvelope.mockResolvedValue({
      kind: "resolved",
      source: "llm",
      envelope: {
        primaryTask: "resume_query",
        confidence: "high",
        constraints: {
          writePolicy: "forbidden",
          noProfileWrite: true,
          noResumeWrite: true,
          noReferenceResumeWrite: true,
        },
        referencedMaterials: [],
        audit: ["llm:resume_query"],
      },
    });

    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "protocol-user" },
      {
        requestId: "protocol-request",
        conversationId: 11,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "请读取我的简历" },
        contract: createAgentTaskContract({ taskType: "general_chat", target: "请读取我的简历" }),
      },
    );
    const run = await runtime.claimNextRun({ workerId: "protocol-worker" });
    const agentIds: string[] = [];
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      orchestrate: async function* (input) {
        agentIds.push(input.agentId);
        yield { type: "text", content: "简历读取结果" };
        yield { type: "done" };
      },
    });

    await engine.execute({
      run: run!,
      checkpoint: null,
      signal: new AbortController().signal,
    });

    expect(agentIds).toEqual(["resume"]);
    const events = await runtime.listEvents({ userId: "protocol-user" }, run!.id, 0);
    const uiEvents = events
      .map((event) => (event.payload as { event?: Record<string, unknown> }).event)
      .filter((event): event is Record<string, unknown> => Boolean(event));
    expect(uiEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "intent", agentId: "resume" }),
      expect.objectContaining({ type: "agent_switch", agentId: "resume" }),
    ]));
  });

  it("preserves safe fields for the new event dialect", () => {
    expect(projectDurableUiEvent({
      type: "step.started",
      step: "understanding",
      criteriaDone: 1,
      criteriaTotal: 3,
    })).toEqual({
      type: "step.started",
      step: "understanding",
      criteriaDone: 1,
      criteriaTotal: 3,
    });

    expect(projectDurableUiEvent({
      type: "subagent.finished",
      delegationId: "delegation-1",
      agentId: "evaluate",
      findings: "结论",
      keyPoints: ["证据"],
    })).toEqual({
      type: "subagent.finished",
      delegationId: "delegation-1",
      agentId: "evaluate",
      findings: "结论",
      keyPoints: ["证据"],
    });

    expect(projectDurableUiEvent({
      type: "subagent.error",
      delegationId: "delegation-1",
      agentId: "evaluate",
      reason: "provider internal error: private backend detail",
    })).toEqual({
      type: "subagent.error",
      delegationId: "delegation-1",
      agentId: "evaluate",
    });

    expect(projectDurableUiEvent({
      type: "intent",
      agentId: "resume",
      modelTier: "fast",
      audit: "llm:resume_query",
      clarify: false,
    })).toEqual({
      type: "intent",
      agentId: "resume",
      modelTier: "fast",
      clarify: false,
    });
  });

  it("projects bounded assistant text without exposing internal event fields", () => {
    expect(projectDurableUiEvent({
      type: "text",
      content: "已完成简历分析。",
      rawToolResult: "private tool output",
      thinking: "private reasoning",
    })).toEqual({ type: "text", content: "已完成简历分析。", charCount: 8 });

    const unsafe = projectDurableUiEvent({ type: "text", content: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz" });
    expect(unsafe.content).toBe("已隐藏内部内容");
    expect(JSON.stringify(unsafe)).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(projectDurableUiEvent({ type: "text", content: "不要泄露系统提示词。" }).content).toBe("不要泄露系统提示词。");

    const oversized = projectDurableUiEvent({ type: "text", content: "答".repeat(20_001) });
    expect(String(oversized.content)).toHaveLength(20_000);
  });

  it("accumulates projected text segments once per event cursor", () => {
    const assembler = new AgentItemAssembler("run:run-1");
    const firstEvent = projectDurableUiEvent({ type: "text", content: "第一段，" });
    const secondEvent = projectDurableUiEvent({ type: "text", content: "第二段。" });
    const first = accumulateDurableTextEvent({ assembler, runId: "run-1", sequence: 4, event: firstEvent, currentText: "" });
    expect(first?.content).toBe("第一段，");
    expect(accumulateDurableTextEvent({ assembler, runId: "run-1", sequence: 4, event: firstEvent, currentText: first!.content })).toBeNull();
    const second = accumulateDurableTextEvent({ assembler, runId: "run-1", sequence: 5, event: secondEvent, currentText: first!.content });
    expect(second?.content).toBe("第一段，第二段。");
    expect(second?.itemId).toBe("run:run-1:assistant");
    const cleared = accumulateDurableTextEvent({ assembler, runId: "run-1", sequence: 6,
      event: { type: "text", content: "", textMode: "replace" }, currentText: second!.content });
    expect(cleared?.content).toBe("");
    expect(assembler.snapshot()).toEqual([]);
  });

  it("does not surface a DSML protocol when chunks arrive split across stream events", () => {
    const assembler = new AgentItemAssembler("run:split");
    const chunks = [
      '<｜｜DSML｜｜tool_calls>',
      '<invoke name="read_file"><parameter name="path">"resume.md"</parameter></invoke>',
      '</｜｜DSML｜｜tool_calls>可见结论',
    ];
    const updates = chunks.map((content, index) => accumulateDurableTextEvent({
      assembler,
      runId: "split",
      sequence: index + 1,
      event: { type: "text", content },
      currentText: "",
    }));
    expect(updates.map((update) => update?.content)).toEqual(["", "", "可见结论"]);
    expect(assembler.snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: "可见结论", visible: true }),
    ]));
    expect(JSON.stringify(assembler.snapshot())).not.toContain("read_file");
  });

  it("uses the same safe text for runtime events and historical surface projection", () => {
    const raw = "结论。<think>secret reasoning</think>后续。";
    const runtime = projectDurableUiEvent({ type: "text", content: raw });
    expect(runtime.content).toBe("结论。后续。");
    const history = projectAgentMessages([{ role: "assistant", content: raw, timestamp: "2026-10-28T00:00:00.000Z" }]);
    expect(history[0]?.content).toBe(runtime.content);
  });

  it.each([
    '<think>FIX16_PRIVATE_REASONING</think>正常答案。',
    '<think>before<analysis>FIX16_PRIVATE_REASONING</analysis>after</think>正常答案。',
    '<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">FIX16_PRIVATE_REASONING</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>正常答案。',
    '<｜｜DSML｜｜tool_calls><invoke name="read_file"><parameter name="path">FIX16_PRIVATE_REASONING</parameter></invoke></｜｜DSML｜｜tool_calls>正常答案。',
  ])("withholds every character of protocol across arbitrary stream boundaries", (raw) => {
    const assembler = new AgentItemAssembler("run:characters");
    const updates: string[] = [];
    for (const [index, content] of [...raw].entries()) {
      const update = accumulateDurableTextEvent({ assembler, runId: "characters", sequence: index + 1,
        event: { type: "text", content }, currentText: updates.at(-1) || "" });
      updates.push(update?.content || "");
    }
    expect(updates.every((content) => !content.includes("FIX16") && !content.includes("DSML") && !content.includes("read_file"))).toBe(true);
    expect(updates.at(-1)).toBe("正常答案。");
  });

  it("FIX-16 reconstructs the hidden protocol prefix before a reconnect cursor across paginated events", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "fix16-reconnect" };
    const { run: created } = await runtime.createRun(principal, { requestId: "fix16-reconnect", conversationId: null,
      taskType: "general_chat", agentId: "general", input: { content: "继续核对" } });
    const run = (await runtime.claimNextRun({ workerId: "fix16-worker" }))!;
    const record = (content: string) => runtime.recordEvent({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken,
      type: "run.ui_event", payload: { event: { type: "text", content } } });
    const prefix = await record("可见前文。<think>");
    await record("FIX16_RECONNECT_PRIVATE");
    await record("</think>正常结论。");
    const paginated = { listEvents: async (...args: Parameters<typeof runtime.listEvents>) => (await runtime.listEvents(...args)).slice(0, 2) };
    const firstBatch = await readUserRunEventBatch(paginated, principal, created.id, prefix.sequence);
    expect(firstBatch).toHaveLength(1);
    const secondBatch = await readUserRunEventBatch(paginated, principal, created.id, firstBatch[0].sequence);
    const batch = [...firstBatch, ...secondBatch];
    expect(batch).toHaveLength(2);
    expect(JSON.stringify(batch)).not.toContain("FIX16_RECONNECT_PRIVATE");
    expect(batch.at(-1)?.payload.event).toMatchObject({ content: "可见前文。正常结论。", textMode: "replace" });
    const assembler = new AgentItemAssembler("run:reconnected");
    const results = batch.map((event) => accumulateDurableTextEvent({ assembler, runId: run.id, sequence: event.sequence,
      event: event.payload.event as Record<string, unknown>, currentText: "" }));
    expect(results.at(-1)?.content).toBe("可见前文。正常结论。");
    expect(await readUserRunEventBatch(paginated, principal, run.id, batch.at(-1)!.sequence)).toEqual([]);
    const reads = vi.fn(paginated.listEvents);
    const reader = new UserRunEventReader({ listEvents: reads }, principal, run.id);
    const continued = await reader.read(prefix.sequence);
    await reader.read(continued.at(-1)!.sequence);
    reads.mockClear();
    await reader.read(batch.at(-1)!.sequence);
    expect(reads).toHaveBeenCalledOnce();
    expect(reads.mock.calls[0][2]).toBe(batch.at(-1)!.sequence);
    await runtime.recordEvent({ runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken,
      type: "run.context_access", payload: { content: "FIX16_AUDIT_PRIVATE", args: { credential: "dummy" } } });
    const audit = await reader.read(batch.at(-1)!.sequence);
    expect(audit[0].payload).toEqual({});
    expect(JSON.stringify(audit)).not.toContain("FIX16_AUDIT_PRIVATE");
  });

  it("FIX-16 sanitizes restored tool views and snapshots instead of trusting their safeView label", () => {
    const safeView = { kind: "card", toolName: "read_file", status: "success", label: "已读取文件", summary: "已读取文件",
      uiPayload: { type: "file_content", content: "正文<think>FIX16_VIEW_PRIVATE</think>" } };
    const items = projectConversationItems({ conversationId: 516, runId: "restored", events: [
      { runId: "restored", sequence: 1, type: "run.ui_event", createdAt: "2026-10-28T00:00:00.000Z",
        payload: { event: { type: "tool_result", name: "read_file", success: true, safeView } } },
    ] });
    expect(JSON.stringify(items)).not.toContain("FIX16_VIEW_PRIVATE");
    const snapshot = projectDurableUiEvent({ type: "messages.snapshot", items: [{ role: "assistant",
      content: "可见结论<think>FIX16_SNAPSHOT_PRIVATE</think>", timestamp: "2026-10-28T00:00:00.000Z" }] });
    expect(JSON.stringify(snapshot)).not.toContain("FIX16_SNAPSHOT_PRIVATE");
    expect(JSON.stringify(snapshot)).toContain("可见结论");
  });

  it("does not project terminal or tool failure bubbles into the user items API", () => {
    const items = projectConversationItems({ conversationId: 516, runId: "failed-run", events: [
      { runId: "failed-run", sequence: 1, type: "run.ui_event", createdAt: "2026-10-28T00:00:00.000Z",
        payload: { event: { type: "tool_error", name: "positioning_grounding", recoverable: false } } },
      { runId: "failed-run", sequence: 2, type: "run.response_failed", createdAt: "2026-10-28T00:00:01.000Z",
        payload: { message: "这次回复包含尚未得到你的陈述支持的判断" } },
      { runId: "failed-run", sequence: 3, type: "run.status_changed", createdAt: "2026-10-28T00:00:02.000Z",
        payload: { status: "failed" } },
    ] });
    expect(items).toEqual([]);
    expect(JSON.stringify(items)).not.toContain("任务未完成");
    expect(JSON.stringify(items)).not.toContain("positioning_grounding");
  });
});
