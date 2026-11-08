import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine, type DurableOrchestratorExecutionEngineOptions } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { startOrContinueGuidedSession } from "@/lib/agent/guided-session-state";

const mocks = vi.hoisted(() => ({ complete: vi.fn(), getSession: vi.fn(), saveGuided: vi.fn(async () => true) }));
vi.mock("@/lib/ai/model-gateway", () => ({ complete: mocks.complete, getThinkModelChain: () => [] }));
vi.mock("@/lib/data-repositories", () => ({ getDataRepositories: () => ({ sessions: { get: mocks.getSession } }) }));
vi.mock("@/lib/server/positioning-guided-session", () => ({ savePositioningGuidedSession: mocks.saveGuided }));

afterEach(() => vi.clearAllMocks());

describe("positioning continuation across completed runs", () => {
  it.each([
    {
      question: "那80条工单的分类是你自己划出来的吗？第一版有没有发现不对、得推翻重来的？",
      answer: "是我根据这80条工单做的分类和检索草图。第一版有没有推翻重来，我没有可靠记录，不想编。",
      classifiedTask: "interview_coaching",
    },
    {
      question: "访谈那3位使用者的时候，有没有谁说的话让你意外？或者让你原本的想法变了？",
      answer: "访谈原话和我当时预期的差异没有可靠记录，我不想编。能确认的是我整理了3位使用者的需求、核对周报口径；我自己的固定周报从每周5小时变为2小时，只是个人环节节省3小时。请基于这些已经确认的事实继续，不要把未知补成事实。",
      classifiedTask: "interview_coaching",
    },
    {
      question: "有没有具体在招岗位、心仪公司，或者可以参考的简历？",
      answer: "没有，我还没有具体在招岗位、心仪公司，也没有简历。请先基于我们已经聊过的经历和限制，给2到3个值得验证的方向，每个分清已有证据、可迁移的贡献、门槛、未知与反证。也请用已有经历检验‘运营支持没优势、快27岁转行太晚’这个担心，给一周8小时内可做的小验证；我现在26岁。不必替我选主方向，未验证的能力不要当成事实，仍只在本对话使用。",
      classifiedTask: "resume_query",
    },
  ])("keeps an answer to a positioning question in the active task", async ({ question, answer, classifiedTask }) => {
    mocks.getSession.mockResolvedValue({ agent_state_json: {
      serverGuidedSession: startOrContinueGuidedSession({ taskType: "career_positioning_guidance" }),
    }, interview_state_json: {} });
    mocks.complete.mockResolvedValue({ text: JSON.stringify({ primaryTask: classifiedTask, confidence: "high" }), modelUsed: "test" });
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun({ userId: "positioning-continuation" }, {
      requestId: "next-turn", conversationId: 13, agentId: "general", taskType: "general_chat",
      input: { content: answer }, contract: buildContractForTask("general_chat", answer),
    });
    const run = await runtime.claimNextRun({ workerId: "positioning-worker" });
    const orchestrate = vi.fn<NonNullable<DurableOrchestratorExecutionEngineOptions["orchestrate"]>>(async function* () {
      yield { type: "text", content: "明白，未知的细节先保留。你在这件事中最喜欢哪个部分？" };
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [
        { role: "user", content: "我没有确定求职方向，请从自我定位开始。未经确认不要保存画像或记忆。" },
        { role: "assistant", content: question },
      ],
      saveConversation: async () => undefined,
      orchestrate,
    });
    await engine.execute({ run: run!, checkpoint: null, signal: new AbortController().signal }).catch(() => undefined);
    expect(orchestrate).toHaveBeenCalled();
    const request = orchestrate.mock.calls[0][0];
    expect(request.agentId).toBe("profile");
    expect(request.taskContract?.taskType).toBe("career_positioning_guidance");
    expect(request.taskContract?.writeScope).not.toContain("interview_session");
    expect(request.taskContract?.routing?.allowedTools).not.toContain("generate_interview_questions");
    expect(mocks.saveGuided).toHaveBeenCalledWith(expect.anything(), 13,
      expect.objectContaining({ taskType: "career_positioning_guidance", status: "waiting_user" }), expect.any(String), expect.any(String));
  });

  it("allows an explicit request to start a mock interview", async () => {
    const content = "我已经完成定位，现在开始模拟面试。";
    mocks.getSession.mockResolvedValue({ agent_state_json: {}, interview_state_json: {} });
    mocks.complete.mockResolvedValue({ text: JSON.stringify({ primaryTask: "interview_coaching", confidence: "high" }), modelUsed: "test" });
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun({ userId: "positioning-switch" }, {
      requestId: "switch-turn", conversationId: 14, agentId: "general", taskType: "general_chat",
      input: { content }, contract: buildContractForTask("general_chat", content),
    });
    const run = await runtime.claimNextRun({ workerId: "switch-worker" });
    const orchestrate = vi.fn<NonNullable<DurableOrchestratorExecutionEngineOptions["orchestrate"]>>(async function* () {
      yield { type: "text", content: "我们开始模拟面试。" };
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [
        { role: "user", content: "请帮我做职业定位。" },
        { role: "assistant", content: "你的定位讨论已经完成。" },
      ],
      saveConversation: async () => undefined,
      orchestrate,
    });
    await engine.execute({ run: run!, checkpoint: null, signal: new AbortController().signal }).catch(() => undefined);
    expect(orchestrate).toHaveBeenCalled();
    expect(orchestrate.mock.calls[0][0]).toMatchObject({ agentId: "interview", taskContract: { taskType: "interview_coaching" } });
  });
});
