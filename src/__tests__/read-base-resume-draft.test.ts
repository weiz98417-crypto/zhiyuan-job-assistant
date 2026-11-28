import { describe, expect, it } from "vitest";
import { BASE_DRAFT_ARTIFACT_PREFIX, draftsFromDraftRows } from "@/lib/server/read-base-resume-draft-service";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { evaluateToolGovernance, getToolGovernance, listToolNamesForTask } from "@/lib/agent/tool-governance";
import type { ResumeDraftRecord } from "@/lib/resume/document";

function draftRow(variant: string, content: string, contentPatch: Record<string, unknown> = {}): ResumeDraftRecord {
  return {
    id: `draft_${variant}`,
    artifact_id: `${BASE_DRAFT_ARTIFACT_PREFIX}_test`,
    variant_id: variant,
    title: variant,
    status: "draft",
    base_version: "base-v1",
    base_hash: "hash_test",
    patches_json: "[]",
    content_json: JSON.stringify({ sectionId: variant, label: variant, content, ...contentPatch }),
    integrity_json: "{}",
  };
}

describe("read base resume draft", () => {
  it("orders sections canonically and drops empty sections", () => {
    const sections = draftsFromDraftRows([
      draftRow("skills", "- SQL：join、group by"),
      draftRow("summary", "姓名：林澄"),
      draftRow("projects", ""),
      draftRow("experience", "- 运营支持专员"),
      draftRow("education", "- 本科"),
    ]);
    expect(sections.map((section) => section.sectionId)).toEqual(["summary", "education", "experience", "skills"]);
    expect(sections.find((section) => section.sectionId === "skills")?.content).toContain("group by");
  });

  it("is governed as a read tool for resume diagnosis", () => {
    expect(getToolGovernance("read_base_resume_draft")).toMatchObject({
      effect: "read",
      requiresUserConfirmation: false,
      requiresReadBack: false,
    });
    expect(listToolNamesForTask("resume_diagnosis")).toContain("read_base_resume_draft");
    const contract = createAgentTaskContract({ taskType: "resume_diagnosis", target: "诊断这份基础稿的结构与缺项" });
    expect(evaluateToolGovernance({
      toolName: "read_base_resume_draft",
      params: {},
      taskContract: contract,
      agentId: "resume",
    }).allowed).toBe(true);
  });

  it("is rejected for tasks that do not diagnose or read a resume", () => {
    const contract = createAgentTaskContract({ taskType: "jd_evaluation", target: "评估这个 JD" });
    expect(evaluateToolGovernance({
      toolName: "read_base_resume_draft",
      params: {},
      taskContract: contract,
      agentId: "resume",
    }).allowed).toBe(false);
  });
});
