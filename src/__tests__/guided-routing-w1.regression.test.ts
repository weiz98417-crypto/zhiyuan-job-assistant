import { describe, expect, it } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { routeAgentTask } from "@/lib/agent/task-routing";
import { evaluateToolGovernance, requiresUserWriteApproval } from "@/lib/agent/tool-governance";
import {
  buildCareerPositioningReview,
  isCareerPositioningConfirmation,
  renderCareerPositioningReview,
  verifyCareerPositioningReview,
  type PositioningMessage,
} from "@/lib/agent/career-positioning-result";
import type { AgentTaskType } from "@/lib/agent/task-contract";
import { startOrContinueGuidedSession, type GuidedSessionState } from "@/lib/agent/guided-session-state";

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sortKeys(item)]));
  }
  return value;
}

function activeTask(taskType: AgentTaskType, status: GuidedSessionState["status"] = "waiting_user"): GuidedSessionState {
  return { ...startOrContinueGuidedSession({ taskType }), status };
}

describe("guided routing — keyword mentions are not switch requests", () => {
  it("keeps a substantive positioning answer in the active positioning task", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "我已经工作3年了，不算应届生，现在在投简历找工作。之前主要做电商SaaS产品运营。",
      activeTask: activeTask("career_positioning_guidance"),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.auditSummary).toContain("locked");
  });

  it("keeps a positioning answer that merely mentions a JD in the active task", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "我做过 RAG 检索优化项目，和算法团队一起做知识库；也看过大模型产品经理的 JD，但还没系统学习产品方法论。",
      activeTask: activeTask("career_positioning_guidance"),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(false);
  });

  it("treats the documented positioning acceptance phrase as a confirmation, not a profile switch", () => {
    expect(isCareerPositioningConfirmation("确认并交接画像更新")).toBe(true);
    const decision = routeAgentTask({
      agentId: "general",
      content: "确认并交接画像更新",
      activeTask: activeTask("career_positioning_guidance"),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(false);
  });

  it("still asks confirmation for an explicit switch to resume query", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "我现在的简历是什么",
      activeTask: activeTask("career_positioning_guidance", "active"),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("简历查询");
  });

  it("still asks confirmation for an explicit offer evaluation request", () => {
    const decision = routeAgentTask({
      agentId: "offer",
      content: "先评估一下这个 offer",
      activeTask: activeTask("career_positioning_guidance", "active"),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("Offer 评估");
  });

  it("still routes a confirmed switch away from positioning", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "确认切换到简历查询",
      activeTask: activeTask("career_positioning_guidance", "active"),
    });
    expect(decision.taskType).toBe("resume_query");
    expect(decision.requiresClarification).toBe(false);
  });
});

describe("interview control words stay on the active interview task", () => {
  it.each(["请结束本场面试，给我完整复盘。", "结束面试", "继续面试", "我回答完了，请结束本场模拟。"])(
    "keeps %s on interview_coaching instead of general_chat",
    (content) => {
      const decision = routeAgentTask({
        agentId: "general",
        content,
        activeTask: activeTask("interview_coaching"),
      });
      expect(decision.taskType).toBe("interview_coaching");
      expect(decision.requiresClarification).toBe(false);
    },
  );

  it("admits the end-interview message as a continuation of the waiting run", () => {
    const admission = admitAgentRun({
      conversationId: 689,
      input: { content: "请结束本场面试，给我完整复盘。" },
      activeRun: {
        id: "interview-run",
        taskType: "interview_coaching",
        status: "waiting_user",
        contract: { taskType: "interview_coaching", successCriteria: [] },
      },
    });
    expect(admission.kind).toBe("continue_current_run");
    expect(admission.taskType).toBe("interview_coaching");
    expect(admission.currentRunId).toBe("interview-run");
  });
});

describe("positioning review survives JSONB key reordering", () => {
  it("verifies a persisted review whose object keys were normalized by the database", () => {
    const messages: PositioningMessage[] = [
      { role: "user", itemId: "u1", content: "B，还没开始找，想先搞清楚自己适合什么。我之前做过 RAG 检索优化项目，也看过大模型产品经理的 JD，但还在了解阶段，暂时没投简历找工作。" },
      { role: "assistant", itemId: "a1", content: "你最不想做什么类型的工作？" },
      { role: "user", itemId: "u2", content: "我不接受外包派遣和固定996，希望杭州优先、月薪25K以上，方向想转AI产品经理。" },
      { role: "assistant", itemId: "a2", content: "你希望一年后有什么不同？" },
      { role: "user", itemId: "u3", content: "是团队里主动揽下来的。我发现自己对判定标准和评测更感兴趣，就主动承担了运营侧负责人的角色。" },
    ];
    const review = buildCareerPositioningReview(messages, "display-1");
    expect(review).toBeTruthy();
    const displayed: PositioningMessage = {
      role: "assistant",
      itemId: "display-1",
      content: renderCareerPositioningReview(review!),
      toolResult: { careerPositioningReview: review },
    };
    expect(() => verifyCareerPositioningReview(review!, displayed, messages)).not.toThrow();
    const afterJsonbRoundTrip = sortKeys(review) as typeof review;
    expect(() => verifyCareerPositioningReview(afterJsonbRoundTrip!, displayed, messages)).not.toThrow();
  });
});

describe("resume section wording routes to the gated proposal flow", () => {
  const content = "优化工作经历，生成修改提案，先让我确认，不要直接写入";

  it("routes 优化工作经历 to resume_edit propose", () => {
    const decision = routeAgentTask({ agentId: "resume", content });
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.allowedTools).toContain("optimize_resume_section");
    expect(decision.allowedTools).toContain("create_resume_edit_proposal");
  });

  it("keeps the proposal flow deferred but able to create the proposal", () => {
    const admission = admitAgentRun({ conversationId: 700, input: { content } });
    expect(admission.taskType).toBe("resume_edit");
    expect(admission.contract?.resumeEditMode).toBe("propose");
    expect(admission.contract?.routing?.intentConstraints).toMatchObject({ writePolicy: "proposal_only" });
    expect(evaluateToolGovernance({
      toolName: "optimize_resume_section",
      taskContract: admission.contract,
      agentId: "resume",
    }).allowed).toBe(true);
    expect(evaluateToolGovernance({
      toolName: "create_resume_edit_proposal",
      taskContract: admission.contract,
      agentId: "resume",
    }).allowed).toBe(true);
    expect(requiresUserWriteApproval("create_resume_edit_proposal", {}, admission.contract)).toBe(false);
    expect(evaluateToolGovernance({
      toolName: "apply_resume_edit_proposal",
      taskContract: admission.contract,
      agentId: "resume",
    }).allowed).toBe(false);
  });

  it("releases the deferred proposal when the user applies it from the proposal card", () => {
    const admission = admitAgentRun({
      conversationId: 701,
      input: { content: "应用简历修改提案 rep_353ac8ce2a3aeb47509749448def3df2" },
      inheritedIntentConstraints: {
        writePolicy: "proposal_only",
        noProfileWrite: false,
        noResumeWrite: false,
        noReferenceResumeWrite: false,
      },
    });
    expect(admission.taskType).toBe("resume_edit");
    expect(admission.contract?.routing?.intentConstraints?.writePolicy).toBe("allowed");
    expect(admission.contract?.routing?.allowedTools).toContain("apply_resume_edit_proposal");
  });
});
