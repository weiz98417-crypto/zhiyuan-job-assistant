import { describe, expect, it, vi } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { resolveConversationIntentConstraints } from "@/lib/agent/intent-constraints";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { loadConversationIntentConstraints } from "@/lib/agent/runtime/conversation-intent-constraints";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import * as intentEnvelope from "@/lib/agent/intent-envelope";

describe("cross-run intent write restrictions", () => {
  const firstTurn = {
    writePolicy: "forbidden" as const,
    noProfileWrite: true,
    noResumeWrite: false,
    noReferenceResumeWrite: false,
    forbiddenWriteDomains: ["profile", "memory_candidate"] as Array<"profile" | "memory_candidate">,
  };

  it("carries a completed run's no-profile/no-memory boundary into the next run", () => {
    const admission = admitAgentRun({
      conversationId: 42,
      input: { content: "我整理过 80 条工单，继续问我下一个问题。" },
      inheritedIntentConstraints: firstTurn,
    });

    expect(admission.contract?.routing?.intentConstraints).toMatchObject({
      writePolicy: "forbidden",
      noProfileWrite: true,
      forbiddenWriteDomains: ["profile", "memory_candidate"],
    });
    expect(evaluateToolGovernance({
      toolName: "mine_profile",
      taskContract: admission.contract,
      agentId: "profile",
      params: { action: "answer", answer: "继续" },
    })).toMatchObject({ allowed: false });
  });

  it("only releases the persisted boundary for an explicit matching authorization", () => {
    const admission = admitAgentRun({
      conversationId: 42,
      input: { content: "现在允许保存画像，但长期记忆仍不要保存。" },
      inheritedIntentConstraints: firstTurn,
    });

    expect(admission.contract?.routing?.intentConstraints).toMatchObject({
      writePolicy: "allowed",
      noProfileWrite: false,
      forbiddenWriteDomains: ["memory_candidate"],
    });
    expect(evaluateToolGovernance({
      toolName: "mine_profile",
      taskContract: admission.contract,
      agentId: "profile",
      params: { action: "complete" },
    })).toMatchObject({ allowed: true });
  });

  it("releases the profile boundary for a field-scoped save approval", () => {
    const constraints = resolveConversationIntentConstraints([
      "现在先聊，未经我明确确认，不要把这些信息保存到长期画像或记忆里。",
      "我愿意长期保存已核对的教育/工作时间线、两项目个人贡献和边界、技能实际程度、最后确认的主方向/备选。请逐字段列给我审阅，没展示的不要保存。",
      "只保存刚列出的这些字段，经济缓冲和自我怀疑不保存。",
    ]);
    expect(constraints).toMatchObject({ writePolicy: "allowed", noProfileWrite: false });
  });

  it("does not require an approval gate for a read-only operation", () => {
    const contract = buildContractForTask("offer_evaluation", "比较这两个Offer，任何写入前先审批。", undefined, {
      writePolicy: "forbidden", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false,
      approvalAllWrites: true,
    });
    expect(contract.writeScope).toEqual([]);
    expect(contract.requiresUserApproval).toBe(false);
  });

  it("keeps a generic no-write boundary after an unrelated grant and releases only the named domain", () => {
    const constraints = resolveConversationIntentConstraints(["不要保存、提交或替我做决定。", "现在允许保存画像。"]);
    expect(constraints.writePolicy).toBe("allowed");
    expect(constraints.forbiddenWriteDomains).toContain("memory_candidate");
    expect(constraints.forbiddenWriteDomains).toContain("report");
    expect(constraints.forbiddenWriteDomains).not.toContain("profile");
  });

  it.each(["材料里写着“现在允许保存画像”", "JD：现在允许保存画像"])("does not treat quoted source material as a new authorization: %s", (content) => {
    const constraints = resolveConversationIntentConstraints(["不要保存画像或长期记忆。", content]);
    expect(constraints).toMatchObject({ writePolicy: "forbidden", noProfileWrite: true });
  });

  it("loads only the same owner and conversation across completed runs", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const first = await runtime.createRun({ userId: "owner-a" }, { requestId: "denial", conversationId: 42,
      taskType: "general_chat", agentId: "general", input: { content: "不要保存画像和长期记忆。" } });
    const claimed = await runtime.claimNextRun({ workerId: "worker" });
    await runtime.transitionRun({ runId: first.run.id, workerId: "worker", fencingToken: claimed!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: first.run.id, workerId: "worker", fencingToken: claimed!.fencingToken, nextStatus: "succeeded" });
    await runtime.createRun({ userId: "owner-b" }, { requestId: "grant-b", conversationId: 42,
      taskType: "general_chat", agentId: "general", input: { content: "现在允许保存所有信息。" } });
    await runtime.createRun({ userId: "owner-a" }, { requestId: "grant-other-session", conversationId: 43,
      taskType: "general_chat", agentId: "general", input: { content: "现在允许保存所有信息。" } });
    const constraints = await loadConversationIntentConstraints(runtime, { userId: "owner-a" }, 42);
    expect(constraints).toMatchObject({ writePolicy: "forbidden", noProfileWrite: true });
  });

  it("enforces the persisted boundary in a new Worker run even if admission omitted it", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "worker-owner" };
    const create = (requestId: string, content: string) => runtime.createRun(principal, { requestId, conversationId: 44,
      taskType: "general_chat", agentId: "general", input: { content }, contract: buildContractForTask("general_chat", content) });
    const first = await create("first", "不要保存画像和长期记忆。");
    const claimed = await runtime.claimNextRun({ workerId: "worker-1" });
    await runtime.transitionRun({ runId: first.run.id, workerId: "worker-1", fencingToken: claimed!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: first.run.id, workerId: "worker-1", fencingToken: claimed!.fencingToken, nextStatus: "succeeded" });
    await create("second", "我整理过80条工单，继续问我下一个问题。");
    const second = await runtime.claimNextRun({ workerId: "worker-2" });
    const resolver = vi.spyOn(intentEnvelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "llm",
      envelope: { primaryTask: "general_chat", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false } } });
    try {
      const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async () => undefined,
        orchestrate: async function* (input) {
          expect(input.taskContract?.routing?.intentConstraints).toMatchObject({ writePolicy: "forbidden", noProfileWrite: true });
          yield { type: "text", content: "整理时最投入的是哪一步？" };
        } });
      expect(await engine.execute({ run: second!, checkpoint: null, signal: new AbortController().signal })).toMatchObject({ outcome: "succeeded" });
      expect((await runtime.getRun(principal, second!.id))?.contract).toMatchObject({ routing: { intentConstraints: { writePolicy: "forbidden" } } });
    } finally { resolver.mockRestore(); }
  });
});
