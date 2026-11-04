import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DurableAgentRunService,
  InMemoryAgentRunStore,
} from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { createAgentTaskContract } from "@/lib/agent/task-contract";

afterEach(() => vi.restoreAllMocks());

describe("resolved Agent Gate resume regression", () => {
  it("starts a new model cycle after a waiting-user completion is approved", async () => {
    // Regression: ISSUE-RUN-GATE-001 — approving a Gate replayed the old waiting_user completion
    // Found by /qa on 2026-08-28
    // Report: .gstack/qa-reports/qa-report-121-43-198-13-2026-08-28.md
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(
      { userId: "user-gate-resume" },
      {
        requestId: "request-gate-resume",
        conversationId: 99,
        taskType: "general_chat",
        agentId: "general",
        input: { content: "执行需要确认的动作" },
      },
    );
    const firstRun = await runtime.claimNextRun({ workerId: "worker-gate-resume" });
    let gateId = "";
    let orchestrateCalls = 0;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      contextSource: {
        load: async () => ({
          completedToolFacts: [],
          recoveryObservations: [],
          evidence: [],
          factRefs: [],
          gates: gateId
            ? [{ toolName: "apply_resume_edit_proposal", status: "approved", scopeHash: "scope-1" }]
            : [],
        }),
      },
      orchestrate: async function* ({ runId, workerId, fencingToken }) {
        orchestrateCalls += 1;
        if (orchestrateCalls === 1) {
          const gate = await runtime.openGate({
            runId,
            workerId,
            fencingToken,
            toolName: "apply_resume_edit_proposal",
            risk: "high",
            scopeHash: "scope-1",
            request: { toolName: "apply_resume_edit_proposal", args: { proposalId: "proposal-1" } },
          });
          gateId = gate.id;
          yield { type: "text", content: "请确认是否执行这次修改。" };
          yield {
            type: "tool_result",
            name: "apply_resume_edit_proposal",
            success: false,
            result: "等待确认",
            uiPayload: { type: "run_gate", gateId: gate.id, status: "pending" },
          };
          yield { type: "run_directive", directive: "wait_user" };
          return;
        }
        yield { type: "text", content: "动作已完成并回读校验。" };
      },
    });

    const firstResult = await engine.execute({
      run: firstRun!,
      checkpoint: null,
      signal: new AbortController().signal,
    });
    expect(firstResult.outcome).toBe("waiting_user");
    const checkpoint = await runtime.getLatestCheckpoint({ userId: "user-gate-resume" }, firstRun!.id);
    await runtime.respondGate({ userId: "user-gate-resume" }, gateId, "gate-request-1", "approved");
    const resumedRun = await runtime.claimNextRun({ workerId: "worker-gate-resume" });

    const resumedResult = await engine.execute({
      run: resumedRun!,
      checkpoint,
      signal: new AbortController().signal,
    });

    expect(resumedResult.outcome).toBe("succeeded");
    expect(orchestrateCalls).toBe(2);
    const events = await runtime.listEvents({ userId: "user-gate-resume" }, firstRun!.id, 0);
    const completions = events.filter((event) => event.type === "run.model_output_complete");
    expect(completions).toHaveLength(2);
    expect(new Set(completions.map((event) => event.payload.completionId)).size).toBe(2);
    const latestCheckpoint = await runtime.getLatestCheckpoint({ userId: "user-gate-resume" }, firstRun!.id);
    const latestMessages = latestCheckpoint?.context.conversationMessages as Array<{ role: string; itemId?: string; content: string }>;
    const assistantMessages = latestMessages.filter((message) => message.role === "assistant");
    expect(assistantMessages.map((message) => message.content)).toEqual(["请确认是否执行这次修改。", "动作已完成并回读校验。"]);
    expect(new Set(assistantMessages.map((message) => message.itemId)).size).toBe(2);
    await engine.execute({ run: resumedRun!, checkpoint: latestCheckpoint, signal: new AbortController().signal });
    expect(await runtime.listEvents({ userId: "user-gate-resume" }, firstRun!.id, 0)).toEqual(events);
  });

  it("keeps a gate wait directive authoritative over its tool denial so approval resumes the same Run", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(
      { userId: "user-scan-gate" },
      {
        requestId: "request-scan-gate",
        conversationId: 100,
        taskType: "job_search",
        agentId: "general",
        input: { content: "开始岗位发现" },
        contract: createAgentTaskContract({ taskType: "job_search", target: "开始岗位发现" }),
      },
    );
    let gateId = "";
    let orchestrateCalls = 0;
    let resumedFrozenCall: { name: string; args: Record<string, unknown> } | undefined;
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [],
      saveConversation: async () => undefined,
      contextSource: {
        load: async () => ({
          completedToolFacts: [],
          recoveryObservations: [],
          evidence: [],
          factRefs: [],
          gates: gateId
            ? [{
                gateId,
                toolName: "scan_portals",
                status: "approved",
                scopeHash: "scan-scope",
                request: { toolName: "scan_portals", args: { confirmed: true } },
              }]
            : [],
        }),
      },
      orchestrate: async function* ({ runId, userId, workerId, fencingToken, frozenToolCall }) {
        orchestrateCalls += 1;
        if (orchestrateCalls === 1) {
          const gate = await runtime.openGate({
            runId,
            workerId,
            fencingToken,
            toolName: "scan_portals",
            risk: "high",
            scopeHash: "scan-scope",
            request: { toolName: "scan_portals", args: { confirmed: true } },
          });
          gateId = gate.id;
          yield { type: "run_directive", directive: "wait_user", reason: "等待岗位发现批准" };
          yield {
            type: "tool_result",
            name: "scan_portals",
            success: false,
            result: "该动作需要用户确认后才能执行",
            data: { gateId: gate.id },
            uiPayload: { type: "run_gate", gateId: gate.id, status: "pending", request: gate.request },
          };
          yield {
            type: "tool_error",
            name: "scan_portals",
            error: "该动作需要用户确认后才能执行",
            recoverable: false,
            category: "need_user_input",
          };
          yield { type: "done" };
          return;
        }
        resumedFrozenCall = frozenToolCall;
        yield* fixtureToolReceipt({ runId, userId }, {
          type: "tool_result",
          name: "scan_portals",
          success: true,
          data: { scanId: "scan-1", readBackVerified: true },
          uiPayload: { type: "job_discovery_run", scanId: "scan-1", status: "queued", readBackVerified: true },
        });
        yield { type: "text", content: "岗位发现已开始。" };
        yield { type: "done" };
      },
    });
    const worker = new AgentWorker({ workerId: "worker-scan-gate", runtime, engine });

    expect((await worker.runOnce())?.status).toBe("waiting_user");
    expect((await runtime.getRun({ userId: "user-scan-gate" }, created.run.id))?.status).toBe("waiting_user");

    await runtime.respondGate({ userId: "user-scan-gate" }, gateId, "approve-scan-gate", "approved");
    expect((await worker.runOnce())?.status).toBe("succeeded");
    expect(orchestrateCalls).toBe(2);
    expect(resumedFrozenCall).toEqual({ name: "scan_portals", args: { confirmed: true } });
    const events = await runtime.listEvents({ userId: "user-scan-gate" }, created.run.id, 0);
    const evaluations = events.filter((event) => event.type === "run.contract_evaluated");
    expect(evaluations.map((event) => event.payload.outcome)).toEqual(["waiting_user", "succeeded"]);
    expect(new Set(evaluations.map((event) => event.payload.completionId)).size).toBe(2);
  });

  it("keeps a resolved-gate delivery stable through restart and separates the next user turn", async () => {
    const principal = { userId: "gate-delivery-restart-owner" };
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const created = await runtime.createRun(principal, { requestId: "gate-delivery-source", conversationId: 101,
      taskType: "general_chat", agentId: "general", input: { content: "请先征求我的确认，再执行。" } });
    // Production event stores paginate. A boundary on a later page must still be used.
    const originalListEvents = runtime.listEvents.bind(runtime);
    const pagedEvents = vi.spyOn(runtime, "listEvents").mockImplementation(async (...args) => (await originalListEvents(...args)).slice(0, 2));
    let gateId = "";
    let calls = 0;
    const identities: Array<{ id: string; requestId: string }> = [];
    const model = async function* ({ runId, workerId, fencingToken }: { runId: string; workerId: string; fencingToken: number }) {
      calls += 1;
      identities.push((await runtime.getLatestCheckpoint(principal, runId))?.context.activeModelCompletion as { id: string; requestId: string });
      if (calls === 1) {
        const gate = await runtime.openGate({ runId, workerId, fencingToken, toolName: "apply_resume_edit_proposal",
          risk: "high", scopeHash: "restart-scope", request: { toolName: "apply_resume_edit_proposal", args: { proposalId: "proposal-restart" } } });
        gateId = gate.id;
        yield { type: "text" as const, content: "请确认这次修改。" };
        yield { type: "tool_result" as const, name: "apply_resume_edit_proposal", success: false, result: "等待确认",
          uiPayload: { type: "run_gate", gateId: gate.id, status: "pending" } };
        yield { type: "run_directive" as const, directive: "wait_user" as const };
      } else if (calls === 2) {
        yield { type: "text" as const, content: "批准后这段尚未完成" };
        throw new Error("provider connection reset after gate approval");
      } else if (calls === 3) {
        yield { type: "text" as const, content: "已完成确认的操作。还需要做什么？" };
        yield { type: "run_directive" as const, directive: "wait_user" as const };
      } else {
        yield { type: "text" as const, content: "收到你的下一轮要求。" };
      }
    };
    const engine = () => new DurableOrchestratorExecutionEngine({ runtime, orchestrate: model,
      loadConversation: async () => [], saveConversation: async () => undefined,
      contextSource: { load: async () => ({ completedToolFacts: [], recoveryObservations: [], evidence: [], factRefs: [],
        gates: gateId ? [{ gateId, toolName: "apply_resume_edit_proposal", status: "approved", scopeHash: "restart-scope" }] : [] }) } });
    const worker = (workerId: string) => new AgentWorker({ workerId, runtime, engine: engine() });
    expect((await worker("gate-restart-1").runOnce())?.status).toBe("waiting_user");
    await runtime.respondGate(principal, gateId, "gate-delivery-approval", "approved");
    expect((await worker("gate-restart-2").runOnce())?.status).toBe("queued");
    expect((await worker("gate-restart-3").runOnce())?.status).toBe("waiting_user");
    expect(identities[1]).toEqual(identities[2]);
    expect(identities[0].id).not.toBe(identities[1].id);
    await runtime.submitInput(principal, created.run.id, "gate-delivery-next-turn", { content: "接着讨论下一个问题。" });
    expect((await worker("gate-restart-4").runOnce())?.status).toBe("succeeded");
    expect(identities[3].requestId).toBe("gate-delivery-next-turn");
    expect(identities[3].id).not.toBe(identities[2].id);
    pagedEvents.mockRestore();
    const events = await runtime.listEvents(principal, created.run.id, 0);
    const completions = events.filter((event) => event.type === "run.model_output_complete");
    expect(completions).toHaveLength(3);
    expect(new Set(completions.map((event) => event.payload.completionId)).size).toBe(3);
    const checkpoint = await runtime.getLatestCheckpoint(principal, created.run.id);
    const messages = checkpoint?.context.conversationMessages as Array<{ role: string; content: string; itemId?: string }>;
    const assistantMessages = messages.filter((message) => message.role === "assistant");
    expect(assistantMessages.map((message) => message.content)).toEqual(["请确认这次修改。", "已完成确认的操作。还需要做什么？", "收到你的下一轮要求。"]);
    expect(new Set(assistantMessages.map((message) => message.itemId)).size).toBe(3);
  });
});
import { fixtureToolReceipt } from "./fixtures/tool-receipt";
