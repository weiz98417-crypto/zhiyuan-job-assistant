import { describe, expect, it } from "vitest";
import { createAgentTaskContract, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { evaluateToolGovernance, getToolGovernance } from "@/lib/agent/tool-governance";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { resolveIntentEnvelope } from "@/lib/agent/intent-envelope";
import { deriveIntentConstraints } from "@/lib/agent/intent-constraints";
import {
  inferRequestedTaskFromText,
  isBaseResumeDraftApplyRequest,
  isBaseResumeDraftRequest,
} from "@/lib/agent/guided-session-state";
import type { VerifiedActionResult } from "@/lib/agent/verified-action";

const APPLY_CONTENT = "展开全部内容，只批准当前展示的这一版基础稿（draft_artifact_base_cv_62ed9eb1be82ba8202999768，base-v2）并保存为正式简历；不要批准未展示的新版本。";

describe("apply base resume draft", () => {
  it("routes an explicitly approved base draft version to resume_edit/apply", async () => {
    expect(isBaseResumeDraftApplyRequest(APPLY_CONTENT)).toBe(true);
    expect(isBaseResumeDraftRequest(APPLY_CONTENT)).toBe(false);
    expect(inferRequestedTaskFromText(APPLY_CONTENT)).toBe("resume_edit");
    const constraints = deriveIntentConstraints(APPLY_CONTENT);
    expect(constraints.writePolicy).toBe("allowed");
    expect(constraints.noResumeWrite).toBe(false);
    const envelope = await resolveIntentEnvelope({ content: APPLY_CONTENT });
    expect(envelope.kind).toBe("resolved");
    expect(envelope.envelope.primaryTask).toBe("resume_edit");
    expect(envelope.envelope.audit.join("|")).toContain("base_resume_draft_apply");
  });

  it("admits the apply turn with only read/apply base-draft tools and an approval requirement", () => {
    const decision = admitAgentRun({ conversationId: 600, input: { content: APPLY_CONTENT } });
    expect(decision.taskType).toBe("resume_edit");
    expect(decision.contract?.resumeEditMode).toBe("apply");
    expect(decision.contract?.requiresUserApproval).toBe(true);
    expect(decision.contract?.routing?.allowedTools).toEqual(expect.arrayContaining([
      "read_base_resume_draft",
      "apply_base_resume_draft",
    ]));
    expect(decision.contract?.routing?.allowedTools).not.toContain("revise_base_resume_draft");
    expect(decision.contract?.routing?.allowedTools).not.toContain("apply_resume_edit_proposal");
    expect(decision.route?.auditSummary).toContain("base_draft_apply");
  });

  it("is a high-risk gated CV write governed for resume_edit", () => {
    expect(getToolGovernance("apply_base_resume_draft")).toMatchObject({
      effect: "high_risk_write",
      writeDomain: "resume",
      requiresUserConfirmation: true,
      requiresReadBack: true,
    });
    const contract = createAgentTaskContract({
      taskType: "resume_edit",
      target: APPLY_CONTENT,
      resumeEditMode: "apply",
      operationPlan: { operation: "execute", phase: "execute", writeScope: ["resume_proposal", "resume"] },
    });
    expect(evaluateToolGovernance({
      toolName: "apply_base_resume_draft",
      params: { baseVersion: "base-v2" },
      taskContract: contract,
      agentId: "resume",
    }).allowed).toBe(true);
    const chat = createAgentTaskContract({ taskType: "general_chat", target: "你好" });
    expect(evaluateToolGovernance({
      toolName: "apply_base_resume_draft",
      params: { baseVersion: "base-v2" },
      taskContract: chat,
      agentId: "resume",
    }).allowed).toBe(false);
  });

  it("marks every resume_edit apply criterion from the gated apply result", () => {
    const contract = createAgentTaskContract({
      taskType: "resume_edit",
      target: APPLY_CONTENT,
      resumeEditMode: "apply",
      operationPlan: { operation: "execute", phase: "execute", writeScope: ["resume_proposal", "resume"] },
    });
    const verifiedAction: VerifiedActionResult = {
      success: true,
      action: "apply_base_resume_draft",
      risk: "high",
      data: null,
      precheck: { phase: "precheck", ok: true, code: "precheck.passed", message: "ok" },
      readBack: { phase: "readBack", ok: true, code: "read_back.match", message: "ok" },
      verifier: { phase: "verifier", ok: true, code: "verifier.passed", message: "ok" },
      evidence: {
        targetType: "cv",
        versionId: "basecv_62ed9eb1be82",
        validators: [{ phase: "verifier", ok: true, code: "content.min_length", message: "ok" }],
      },
    };
    const criteria = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "apply_base_resume_draft",
      toolSuccess: true,
      data: { versionId: "basecv_62ed9eb1be82", readBackVerified: true },
      verifiedAction,
      readBackVerified: true,
    });
    expect(criteria).toEqual(expect.arrayContaining([
      "draft generated",
      "user approved draft",
      "target section read-back hash matches applied content",
      "content validator passes",
      "version snapshot created",
    ]));
  });
});
