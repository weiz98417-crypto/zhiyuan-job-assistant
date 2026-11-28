import { describe, expect, it } from "vitest";
import { buildBaseResumeMarkdown } from "@/lib/server/export-base-resume-service";
import { createAgentTaskContract, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { evaluateToolGovernance, getToolGovernance } from "@/lib/agent/tool-governance";
import { inferRequestedTaskFromText, isBaseResumeDraftApplyRequest } from "@/lib/agent/guided-session-state";
import { deriveIntentConstraints } from "@/lib/agent/intent-constraints";
import { admitAgentRun } from "@/lib/agent/run-admission";

const EXPORT_CONTENT = "导出刚批准的基础CV，先给PDF和可编辑文本。";

describe("export base resume", () => {
  it("routes a base CV export to file_export, not to the apply path", () => {
    expect(inferRequestedTaskFromText(EXPORT_CONTENT)).toBe("file_export");
    expect(isBaseResumeDraftApplyRequest(EXPORT_CONTENT)).toBe(false);
  });

  it("renders editable markdown from the formal CV sections", () => {
    const markdown = buildBaseResumeMarkdown([
      { id: "summary", title: "个人概述", content: "姓名：林澄" },
      { id: "experience", title: "工作经历", content: "- 运营支持专员" },
    ]);
    expect(markdown).toBe("# 基础简历\n\n## 个人概述\n姓名：林澄\n\n## 工作经历\n- 运营支持专员");
  });

  it("is governed as a file export for file_export tasks", () => {
    expect(getToolGovernance("export_base_resume")).toMatchObject({
      effect: "export",
      writeDomain: "file",
      requiresReadBack: true,
      requiresUserConfirmation: false,
    });
    const contract = createAgentTaskContract({ taskType: "file_export", target: EXPORT_CONTENT });
    expect(evaluateToolGovernance({
      toolName: "export_base_resume",
      params: {},
      taskContract: contract,
      agentId: "general",
    }).allowed).toBe(true);
    const chat = createAgentTaskContract({ taskType: "general_chat", target: "你好" });
    expect(evaluateToolGovernance({
      toolName: "export_base_resume",
      params: {},
      taskContract: chat,
      agentId: "general",
    }).allowed).toBe(false);
  });

  it("releases an inherited file-write ban on a direct export request", () => {
    const contaminated = {
      writePolicy: "allowed" as const,
      noProfileWrite: false,
      noResumeWrite: true,
      noReferenceResumeWrite: false,
      approvalWriteDomains: ["resume" as const],
      forbiddenWriteDomains: ["resume_proposal", "reference_resume", "report", "file", "job_search", "interview_session", "memory_candidate", "application"] as Array<"resume" | "resume_proposal" | "profile" | "reference_resume" | "report" | "file" | "job_search" | "interview_session" | "memory_candidate" | "application">,
    };
    expect(deriveIntentConstraints(EXPORT_CONTENT).writePolicy).toBe("allowed");
    const decision = admitAgentRun({
      conversationId: 600,
      input: { content: EXPORT_CONTENT },
      inheritedIntentConstraints: contaminated,
    });
    expect(decision.taskType).toBe("file_export");
    expect(decision.contract?.routing?.allowedTools).toEqual(expect.arrayContaining(["export_base_resume"]));
    expect(decision.contract?.routing?.intentConstraints?.forbiddenWriteDomains || []).not.toContain("file");
  });

  it("marks all export criteria when PDF and markdown files are read back", () => {
    const contract = createAgentTaskContract({ taskType: "file_export", target: EXPORT_CONTENT });
    const files = [
      { filename: "基础简历.pdf", format: "pdf", size: 1024, sha256: "a".repeat(64), downloadUrl: "/api/agent/artifacts/1", readBackVerified: true },
      { filename: "基础简历.md", format: "md", size: 512, sha256: "b".repeat(64), downloadUrl: "/api/agent/artifacts/2", readBackVerified: true },
    ];
    const criteria = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "export_base_resume",
      toolSuccess: true,
      data: { versionId: "basecv_test", files, readBackVerified: true },
      uiPayload: { files, readBackVerified: true },
    });
    expect(criteria).toEqual(expect.arrayContaining([
      "export generated",
      "file exists",
      "file size is non-zero",
      "file hash verified",
    ]));
  });
});
