import { describe, expect, it } from "vitest";
import { applyTargetedRevision, buildSectionDiff, nextBaseVersion, renderSectionDiff } from "@/lib/server/revise-base-resume-draft-service";
import { createAgentTaskContract, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { evaluateToolGovernance, getToolGovernance } from "@/lib/agent/tool-governance";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { resolveIntentEnvelope } from "@/lib/agent/intent-envelope";
import { resolveTaskOperation } from "@/lib/agent/task-operation";
import { inferRequestedTaskFromText, isBaseResumeDraftApplyRequest } from "@/lib/agent/guided-session-state";

const REVISION_CONTENT = "只按原始事实：把草稿 draft_artifact_base_cv_b3a02ddc8c6e5f66430716d1 的项目经验里「我参与商家服务周报流程改进」改成「参与商家服务周报流程改进的需求梳理」，其余段落保留，给我diff，先不应用。";

describe("revise base resume draft", () => {
  it("bumps base versions monotonically", () => {
    expect(nextBaseVersion("base-v1")).toBe("base-v2");
    expect(nextBaseVersion("base-v9")).toBe("base-v10");
    expect(nextBaseVersion("")).toBe("base-v2");
  });

  it("replaces only the exact target snippet and keeps every other character", () => {
    const original = "- 2024年3到6月我参与商家服务周报流程改进\n- 访谈3位使用者、梳理需求\n- 我不是独立主导研发";
    const revised = applyTargetedRevision(original, "我参与商家服务周报流程改进", "我参与商家服务周报流程改进的需求梳理与使用者访谈");
    expect(revised).toBe("- 2024年3到6月我参与商家服务周报流程改进的需求梳理与使用者访谈\n- 访谈3位使用者、梳理需求\n- 我不是独立主导研发");
  });

  it("rejects missing or ambiguous snippets", () => {
    expect(() => applyTargetedRevision("a\nb", "c", "d")).toThrow("找不到");
    expect(() => applyTargetedRevision("a\na", "a", "d")).toThrow("出现多次");
  });

  it("keeps unchanged lines in the diff and marks removed/added lines", () => {
    const diff = buildSectionDiff("- 参与周报流程改进\n- 访谈3位使用者", "- 参与周报流程改进\n- 访谈 3 位使用者并梳理需求");
    expect(diff).toEqual([
      { type: "same", text: "- 参与周报流程改进" },
      { type: "removed", text: "- 访谈3位使用者" },
      { type: "added", text: "- 访谈 3 位使用者并梳理需求" },
    ]);
    expect(renderSectionDiff(diff)).toContain("访谈 3 位使用者并梳理需求");
  });

  it("is governed as a draft-only guide tool for resume_edit", () => {
    expect(getToolGovernance("revise_base_resume_draft")).toMatchObject({
      effect: "guide",
      writeDomain: "resume_proposal",
      requiresReadBack: true,
    });
    const contract = createAgentTaskContract({ taskType: "resume_edit", target: "修订基础稿", resumeEditMode: "draft_only" });
    expect(evaluateToolGovernance({
      toolName: "revise_base_resume_draft",
      params: {},
      taskContract: contract,
      agentId: "resume",
    }).allowed).toBe(true);
    const chat = createAgentTaskContract({ taskType: "general_chat", target: "你好" });
    expect(evaluateToolGovernance({
      toolName: "revise_base_resume_draft",
      params: {},
      taskContract: chat,
      agentId: "resume",
    }).allowed).toBe(false);
  });

  it("marks draft and read-back criteria from the revision tool result", () => {
    const contract = createAgentTaskContract({ taskType: "resume_edit", target: "修订基础稿", resumeEditMode: "draft_only" });
    const criteria = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "revise_base_resume_draft",
      toolSuccess: true,
      data: { artifactId: "draft_artifact_base_cv_test", draftIds: ["d1"], readBackVerified: true },
      uiPayload: { readBackVerified: true },
    });
    expect(criteria).toEqual(["draft generated", "draft read-back verification passes"]);
  });

  it("admits the revision as a draft-only resume_edit with only the base-draft tools", async () => {
    // POST admission is deterministic without an envelope; the envelope is only
    // resolved in the worker, so this path must already yield resume_edit.
    const decision = admitAgentRun({ conversationId: 600, input: { content: REVISION_CONTENT } });
    const withEnvelope = admitAgentRun({
      conversationId: 600,
      input: { content: REVISION_CONTENT },
      envelope: await resolveIntentEnvelope({ content: REVISION_CONTENT }),
    });
    expect(withEnvelope.taskType).toBe("resume_edit");
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.contract?.resumeEditMode).toBe("draft_only");
    expect(decision.contract?.routing?.allowedTools).toEqual(expect.arrayContaining([
      "read_base_resume_draft",
      "revise_base_resume_draft",
    ]));
    expect(decision.contract?.routing?.allowedTools).not.toContain("optimize_resume_section");
    expect(decision.contract?.routing?.allowedTools).not.toContain("apply_resume_edit_proposal");
    expect(decision.route?.auditSummary).toContain("base_draft_revision");
    expect(decision.contract?.routing?.auditSummary).toContain("base_draft_revision");
    expect(decision.contract?.successCriteria).toEqual(["draft generated", "draft read-back verification passes"]);
  });

  it("keeps a draft-shaped revision of a saved artifact on the revision path", async () => {
    const content = "请先实际委派岗位评估专家（delegate_research）：基于 A 的报告 3 解释硬门槛、我缺少的证据和表述夸大风险。收到专家结论后，把结论写进基础稿 a3d8f980d7293a3b71d50429 的工作经历与技能两个部分的修改理由，并生成一份 A 定向简历草稿；只改有事实依据的表达，不改正式简历、不应用。";
    const decision = admitAgentRun({ conversationId: 600, input: { content } });
    const withEnvelope = admitAgentRun({
      conversationId: 600,
      input: { content },
      envelope: await resolveIntentEnvelope({ content }),
    });
    expect(withEnvelope.taskType).toBe("resume_edit");
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.contract?.resumeEditMode).toBe("draft_only");
    expect(decision.contract?.routing?.allowedTools).toEqual(expect.arrayContaining([
      "read_base_resume_draft",
      "revise_base_resume_draft",
      "delegate_research",
      "get_application_context",
    ]));
    expect(decision.route?.auditSummary).toContain("base_draft_revision");
    expect(withEnvelope.contract?.resumeEditMode).toBe("draft_only");
    expect(withEnvelope.contract?.routing?.auditSummary).toContain("base_draft_revision");
  });

  it("does not turn 请专家解释 into a read-only explanation turn for a base draft revision", () => {
    const content = "请先实际委派岗位评估专家（delegate_research）：基于 A 的报告 3 解释硬门槛、我缺少的证据和表述夸大风险。收到专家结论后，把结论写进基础稿 a3d8f980d7293a3b71d50429 的工作经历与技能两个部分的修改理由，并生成一份 A 定向简历草稿；只改有事实依据的表达，不改正式简历、不应用。";
    const plan = resolveTaskOperation("resume_edit", content, {
      writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false,
    }, "draft_only");
    expect(plan.operation).toBe("draft");
    expect(plan.writeScope).toEqual([]);
  });

  it("keeps a read-only draft diff review out of the revision path", () => {
    const content = "只读审阅，不修改也不应用：请展开基础稿 base-v7（f672114280df7c5c5c242f97）相对正式 BASE-CV（basecv_d109b8c2b0c4）的完整五板块 diff，逐条给出改前、改后、为什么改、源事实、基版；标明本次要批准的明确范围。不要写入任何数据。";
    expect(inferRequestedTaskFromText(content)).toBe("resume_query");
    const decision = admitAgentRun({ conversationId: 600, input: { content } });
    expect(decision.taskType).toBe("resume_query");
  });

  it("does not read '不应用正式简历' as an apply approval", () => {
    const content = "请先委派岗位评估专家，基于 A 报告 3 说明硬门槛、我缺少的证据和夸大风险；然后用结论修改基础稿 a3d8f980d7293a3b71d50429 的工作经历与技能两个部分，只生成新草稿，不要应用。";
    expect(isBaseResumeDraftApplyRequest(content)).toBe(false);
    expect(inferRequestedTaskFromText(content)).toBe("resume_edit");
    const decision = admitAgentRun({ conversationId: 600, input: { content } });
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.contract?.resumeEditMode).toBe("draft_only");
  });
});
