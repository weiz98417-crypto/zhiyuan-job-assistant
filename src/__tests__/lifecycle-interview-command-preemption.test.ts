import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine, type DurableOrchestratorExecutionEngineOptions } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { buildInterviewPlanSnapshot, createInterviewState, updateInterviewStateWithAssistantMessage } from "@/lib/agent/interview-session-state";

const mocks = vi.hoisted(() => ({ complete: vi.fn(), getSession: vi.fn() }));
vi.mock("@/lib/ai/model-gateway", () => ({ complete: mocks.complete, getThinkModelChain: () => [] }));
vi.mock("@/lib/data-repositories", () => ({ getDataRepositories: () => ({ sessions: { get: mocks.getSession } }) }));

afterEach(() => vi.clearAllMocks());

describe("N-36 interview turn command preemption", () => {
  it("routes an explicit resume command to resume_edit instead of the interview shortcut", async () => {
    const question = "请介绍一个你主导的项目，重点说你的行动和结果。";
    const snapshot = buildInterviewPlanSnapshot({ resumeText: "负责电商数据看板与复购分析。" });
    const interviewState = updateInterviewStateWithAssistantMessage(createInterviewState(snapshot), {
      role: "assistant", content: question, timestamp: "2026-12-09T12:00:00.000Z",
    });
    mocks.getSession.mockResolvedValue({ interview_state_json: JSON.stringify(interviewState), agent_state_json: "{}" });

    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun({ userId: "user-interview-preempt" }, {
      requestId: "request-interview-preempt",
      conversationId: 349,
      taskType: "interview_coaching",
      agentId: "interview",
      input: { content: "把 2022 会员复购移到橙海/提交简历" },
      contract: { ...createAgentTaskContract({ taskType: "interview_coaching", target: "继续当前面试" }), successCriteria: ["one question generated"] },
    });
    const run = await runtime.claimNextRun({ workerId: "worker-interview-preempt" });
    const orchestrate = vi.fn<NonNullable<DurableOrchestratorExecutionEngineOptions["orchestrate"]>>(async function* () {
      yield { type: "text" as const, content: "我已经在简历方向上处理这条命令。" };
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [{ role: "assistant", content: question }],
      saveConversation: async () => undefined,
      orchestrate,
    });
    await engine.execute({ run: run!, checkpoint: null, signal: new AbortController().signal }).catch(() => undefined);

    expect(orchestrate).toHaveBeenCalledTimes(1);
    const call = orchestrate.mock.calls[0]![0]!;
    expect(call.content).toContain("提交简历");
    // 命令优先：契约被改到简历任务，面试 agent 不再接管这一轮。
    expect(call.taskContract?.taskType).toBe("resume_edit");
    expect(call.agentId).toBe("resume");
    // 命令仲裁是确定性的，不需要再让分类模型把命令判成“面试回答”。
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("keeps a substantive answer on the interview turn", async () => {
    const question = "请介绍一个你主导的项目，重点说你的行动和结果。";
    const snapshot = buildInterviewPlanSnapshot({ resumeText: "负责电商数据看板与复购分析。" });
    const interviewState = updateInterviewStateWithAssistantMessage(createInterviewState(snapshot), {
      role: "assistant", content: question, timestamp: "2026-12-09T12:00:00.000Z",
    });
    mocks.getSession.mockResolvedValue({ interview_state_json: JSON.stringify(interviewState), agent_state_json: "{}" });
    mocks.complete.mockResolvedValue({ text: JSON.stringify({ primaryTask: "interview_coaching", confidence: "high" }), modelUsed: "test" });

    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun({ userId: "user-interview-answer" }, {
      requestId: "request-interview-answer",
      conversationId: 350,
      taskType: "interview_coaching",
      agentId: "interview",
      input: { content: "我负责需求分析，上线后客服自动解决率提升了20%。" },
      contract: { ...createAgentTaskContract({ taskType: "interview_coaching", target: "继续当前面试" }), successCriteria: ["one question generated"] },
    });
    const run = await runtime.claimNextRun({ workerId: "worker-interview-answer" });
    const orchestrate = vi.fn<NonNullable<DurableOrchestratorExecutionEngineOptions["orchestrate"]>>(async function* () {
      yield { type: "text" as const, content: "反馈：结果说得清楚，下一题……" };
    });
    const engine = new DurableOrchestratorExecutionEngine({
      runtime,
      loadConversation: async () => [{ role: "assistant", content: question }],
      saveConversation: async () => undefined,
      orchestrate,
    });
    await engine.execute({ run: run!, checkpoint: null, signal: new AbortController().signal }).catch(() => undefined);

    expect(orchestrate.mock.calls[0]![0]!.taskContract?.taskType).toBe("interview_coaching");
    expect(orchestrate.mock.calls[0]![0]!.agentId).toBe("interview");
  });
});
