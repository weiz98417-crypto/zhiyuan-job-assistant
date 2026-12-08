import { describe, expect, it } from "vitest";
import { createAgentTaskContract, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { evaluateToolGovernance, getToolGovernance, requiresUserWriteApproval } from "@/lib/agent/tool-governance";
import { ACTION_TOOL_RISK_AUDIT } from "@/lib/agent/tools/action-tool-risk";
import { deriveToolCapability } from "@/lib/agent/tools/tool-capability";
import { buildRequiredResumeDraftToolCall } from "@/lib/agent/loop/server-runner";
import { admitAgentRun } from "@/lib/agent/run-admission";
import registry from "@/lib/agent/tools";

describe("zero-start resume draft governance and contracts", () => {
  it("registers create_resume_draft and commit_resume_draft in tool registry, risk audit, and capability", () => {
    expect(registry.get("create_resume_draft")).toBeDefined();
    expect(registry.get("commit_resume_draft")).toBeDefined();

    const createRisk = ACTION_TOOL_RISK_AUDIT.find((entry) => entry.toolName === "create_resume_draft");
    const commitRisk = ACTION_TOOL_RISK_AUDIT.find((entry) => entry.toolName === "commit_resume_draft");
    expect(createRisk).toMatchObject({ targets: ["cv"], requiresVerifiedWrite: true });
    expect(commitRisk).toMatchObject({ risk: "high-risk-write", targets: ["cv"], requiresVerifiedWrite: true });

    const createGov = getToolGovernance("create_resume_draft");
    const commitGov = getToolGovernance("commit_resume_draft");
    expect(createGov).toMatchObject({
      effect: "guide",
      requiresUserConfirmation: false,
      requiresReadBack: true,
    });
    expect(commitGov).toMatchObject({
      writeDomain: "resume",
      effect: "high_risk_write",
      requiresUserConfirmation: true,
      requiresReadBack: true,
    });
    expect(deriveToolCapability("create_resume_draft", createGov)?.workerExecution).toBe("server");
    expect(deriveToolCapability("commit_resume_draft", commitGov)?.workerExecution).toBe("server");
  });

  it("allows create_resume_draft without approval gate and gates commit_resume_draft behind user approval", () => {
    const draftContract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "先生成第一份通用基础简历草稿，不要直接写入正式简历",
      resumeEditMode: "draft_only",
      operationPlan: { operation: "draft", phase: "draft", writeScope: ["resume_proposal"] },
    });
    expect(evaluateToolGovernance({
      toolName: "create_resume_draft",
      params: { sections: { summary: "林晓｜杭州｜电商业务数据分析" } },
      taskContract: draftContract,
    })).toMatchObject({ allowed: true });
    expect(requiresUserWriteApproval("create_resume_draft", {}, draftContract)).toBe(false);

    const commitContract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "批准并保存这份基础简历草稿为正式简历",
      resumeEditMode: "apply",
      operationPlan: { operation: "request", phase: "await_approval", writeScope: ["resume_proposal", "resume"] },
    });
    expect(evaluateToolGovernance({
      toolName: "commit_resume_draft",
      params: { artifactId: "draft_base_1" },
      taskContract: commitContract,
    })).toMatchObject({ allowed: true });
    expect(getToolGovernance("commit_resume_draft")?.requiresUserConfirmation).toBe(true);
    expect(getToolGovernance("create_resume_draft")?.requiresUserConfirmation).toBe(false);
  });

  it("includes create_resume_draft in draft_only resume_edit allowedTools even when formal CV write is forbidden", () => {
    const admission = admitAgentRun({
      conversationId: 292,
      input: { content: "不提供虚构 JD，请帮我生成第一份通用基础简历草稿（先只出草稿，暂不写入正式简历）" },
    });
    expect(admission.taskType).toBe("resume_edit");
    expect(admission.contract?.routing?.allowedTools).toContain("create_resume_draft");
    expect(admission.contract?.routing?.allowedTools).not.toContain("commit_resume_draft");

    const revisionAdmission = admitAgentRun({
      conversationId: 292,
      input: { content: "请基于草稿 draft_base_cv_09683ced6ff7e99d42765860 做一次局部修订（只改草稿、暂不写入正式简历）" },
    });
    expect(revisionAdmission.taskType).toBe("resume_edit");
    expect(revisionAdmission.contract?.resumeEditMode).toBe("draft_only");
    expect(revisionAdmission.contract?.routing?.allowedTools).toContain("create_resume_draft");
    expect(revisionAdmission.contract?.routing?.allowedTools).not.toContain("commit_resume_draft");

    const commitAdmission = admitAgentRun({
      conversationId: 292,
      input: { content: "请将基础简历草稿（artifactId=draft_base_cv_09683ced6ff7e99d42765860）提交审批并保存为正式基础简历" },
    });
    expect(commitAdmission.taskType).toBe("resume_edit");
    expect(commitAdmission.contract?.resumeEditMode).toBe("apply");
    expect(commitAdmission.contract?.routing?.allowedTools).toContain("commit_resume_draft");
  });

  it("does not force optimize_resume_section after create_resume_draft or commit_resume_draft succeeds", () => {
    const contract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "生成基础简历草稿",
    });
    expect(buildRequiredResumeDraftToolCall({
      contract,
      userText: "生成基础简历草稿",
      successfulTools: new Set(["read_file", "create_resume_draft"]),
      allowedTools: ["read_file", "create_resume_draft", "optimize_resume_section"],
    })).toBeNull();
    expect(buildRequiredResumeDraftToolCall({
      contract,
      userText: "批准并保存正式简历",
      successfulTools: new Set(["read_file", "commit_resume_draft"]),
      allowedTools: ["read_file", "commit_resume_draft", "optimize_resume_section"],
    })).toBeNull();
  });

  it("completes draft_only and formal commit contract criteria from tool results", () => {
    const draftContract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "生成通用基础简历草稿",
      resumeEditMode: "draft_only",
      successCriteria: ["draft generated", "draft read-back verification passes"],
    });
    const draftCompleted = inferCompletedCriteriaFromToolResult(draftContract, {
      toolName: "create_resume_draft",
      toolSuccess: true,
      readBackVerified: true,
      data: {
        artifactId: "draft_base_1",
        drafts: [{ id: "d1", sectionId: "summary", content: "林晓，电商业务分析" }],
        readBackVerified: true,
      },
    });
    expect(draftCompleted).toEqual(expect.arrayContaining([
      "draft generated",
      "draft read-back verification passes",
    ]));

    const commitContract = createAgentTaskContract({
      taskType: "resume_edit",
      target: "批准保存基础简历",
      resumeEditMode: "apply",
    });
    const commitCompleted = inferCompletedCriteriaFromToolResult(commitContract, {
      toolName: "commit_resume_draft",
      toolSuccess: true,
      readBackVerified: true,
      verifiedAction: {
        action: "commit_resume_draft",
        success: true,
        targetType: "cv",
        readBack: { ok: true },
        evidence: {
          versionId: "v1",
          readBackHash: "hash-v1",
          validators: [{ name: "content", ok: true }],
        },
      } as never,
      data: {
        versionId: "v1",
        readBackVerified: true,
      },
    });
    expect(commitCompleted).toEqual(expect.arrayContaining([
      "draft generated",
      "user approved draft",
      "target section read-back hash matches applied content",
      "version snapshot created",
      "content validator passes",
    ]));
  });
});
