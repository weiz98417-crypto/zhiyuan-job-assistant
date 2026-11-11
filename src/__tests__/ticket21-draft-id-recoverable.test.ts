import { beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({
  createProposal: vi.fn(),
  optimize: vi.fn(),
  draftsGet: vi.fn(),
  draftsListByArtifact: vi.fn(),
}));

vi.mock("@/lib/server/resume-edit-proposal-service", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/resume-edit-proposal-service")>("@/lib/server/resume-edit-proposal-service");
  return { ...actual, createResumeEditProposalForUser: boundaries.createProposal };
});
vi.mock("@/lib/server/resume-optimization-service", () => ({
  optimizeResumeSectionForAgent: boundaries.optimize,
  ResumeOptimizationInputError: class extends Error {},
  ResumeOptimizationProviderError: class extends Error {},
}));
vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({
    resumeDrafts: { get: boundaries.draftsGet, listByArtifact: boundaries.draftsListByArtifact },
  }),
}));

import { createResumeEditProposal } from "@/lib/agent/tools/action/create-resume-edit-proposal";
import { optimizeResumeSection } from "@/lib/agent/tools/action/optimize-resume-section";
import { ResumeProposalServiceError } from "@/lib/server/resume-edit-proposal-service";

const realProposalService = await vi.importActual<typeof import("@/lib/server/resume-edit-proposal-service")>("@/lib/server/resume-edit-proposal-service");

const context = {
  principal: { userId: "user-1" },
  runId: "run-1",
  requestId: "request-1",
  allowlist: ["create_resume_edit_proposal", "optimize_resume_section"],
  signal: new AbortController().signal,
};

describe("票21 F33：draftId 参数错误可恢复，且回灌可用 id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    boundaries.draftsGet.mockResolvedValue(undefined);
    boundaries.createProposal.mockImplementation(realProposalService.createResumeEditProposalForUser);
  });

  it("service 在误用 artifactId 时回灌该 artifact 下的真实草稿 id", async () => {
    boundaries.draftsListByArtifact.mockResolvedValue([
      { id: "draft_1_abc", title: "仅供参考：定向" },
      { id: "draft_2_abc", title: "通用" },
    ]);
    await expect(realProposalService.createResumeEditProposalForUser(
      { userId: "user-1" },
      { draftId: "draft_artifact_abc", sectionId: "skills" } as never,
    )).rejects.toThrow(/draft_1_abc[\s\S]*draft_2_abc/);
    expect(boundaries.draftsListByArtifact).toHaveBeenCalledWith("draft_artifact_abc", "user-1");
  });

  it("查不到兄弟草稿时仍给出 draftId 形状指引", async () => {
    boundaries.draftsListByArtifact.mockResolvedValue([]);
    await expect(realProposalService.createResumeEditProposalForUser(
      { userId: "user-1" },
      { draftId: "nonexistent", sectionId: "skills" } as never,
    )).rejects.toThrow(/draftIds/);
  });

  it("工具把 not_found 映射为可恢复，不再判整条 run 死亡", async () => {
    boundaries.createProposal.mockRejectedValue(new ResumeProposalServiceError("not_found", "简历草稿不存在或不属于当前用户。可用草稿：draft_1_abc"));
    const result = await createResumeEditProposal.handler({ section: "技能", draftId: "draft_artifact_abc" }, context);
    expect(result.success).toBe(false);
    expect(result.recoverable).toBe(true);
    expect(result.errorCategory).not.toBe("need_user_input");
    expect(result.error).toContain("draft_1_abc");
  });

  it("对照：其他需用户输入的错误仍不可恢复", async () => {
    boundaries.createProposal.mockRejectedValue(new Error("提案基线已变化，请重新生成"));
    const result = await createResumeEditProposal.handler({ section: "技能", proposedContent: "x" }, context);
    expect(result.recoverable).toBe(false);
    expect(result.errorCategory).toBe("need_user_input");
  });

  it("optimize 的 llmSummary 先给 draftId 并明确 artifactId 不可当 draftId", async () => {
    boundaries.optimize.mockResolvedValue({
      sectionId: "skills",
      artifactId: "draft_artifact_abc",
      baseVersion: "v1",
      baseHash: "h1",
      variants: [{ id: "draft_1_abc", label: "仅供参考：定向", approach: "keyword", content: "## 技能\n\n- SQL（熟练）" }],
      readBackVerified: true,
    });
    const result = await optimizeResumeSection.handler({ section: "技能" }, context);
    const summary = String(result.llmSummary || "");
    expect(summary.indexOf("draftId=draft_1_abc")).toBeLessThan(summary.indexOf("artifactId=draft_artifact_abc"));
    expect(summary).toContain("不是 artifactId");
    expect(summary).toContain("不可当 draftId 传");
  });
});
