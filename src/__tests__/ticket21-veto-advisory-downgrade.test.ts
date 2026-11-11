import { beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({
  cvGet: vi.fn(),
  draftsListByArtifact: vi.fn(),
  draftsCreateArtifact: vi.fn(),
  documentsGetActive: vi.fn(),
  preferencesListRecent: vi.fn(),
  requestModel: vi.fn(),
  memoryContext: vi.fn(),
  referenceSnippets: vi.fn(),
  patternMemory: vi.fn(),
}));

vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({
    cv: { get: boundaries.cvGet },
    resumeDrafts: {
      listByArtifact: boundaries.draftsListByArtifact,
      createArtifact: boundaries.draftsCreateArtifact,
    },
    resumeDocuments: { getActive: boundaries.documentsGetActive },
    referenceResumes: { get: vi.fn(async () => null) },
    preferences: { listRecent: boundaries.preferencesListRecent },
  }),
}));
vi.mock("@/lib/agent/memory-context", () => ({ assembleAgentMemoryContext: boundaries.memoryContext }));
vi.mock("@/lib/reference-resume-vector", () => ({ retrieveReferenceResumeSnippets: boundaries.referenceSnippets }));
vi.mock("@/lib/excellent-resume-patterns", () => ({ retrieveExcellentResumePatternMemory: boundaries.patternMemory }));
vi.mock("@/lib/server/resume-optimization-model", () => ({
  requestResumeOptimizationModel: boundaries.requestModel,
  ResumeOptimizationProviderError: class extends Error {},
}));

import { optimizeResumeSectionForAgent } from "@/lib/server/resume-optimization-service";

const SECTION_CONTENT = "数据：SQL（熟练，窗口函数/复杂关联）、Python 数据分析（pandas）、Excel 数据透视。工具：Axure、Figma。";

const judgeResponse = (payload: Record<string, unknown>) => async () => ({
  text: JSON.stringify(payload),
  toolCalls: [],
  modelUsed: "judge-mock",
  finishReason: "stop",
  usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
});

const modelResponse = (variants: Array<Record<string, unknown>>) => async () => ({
  json: async () => ({ choices: [{ message: { content: JSON.stringify({ variants }) } }] }),
});

const VETO_VARIANT = { variantId: "v_a", label: "关键词强化版", approach: "keyword", content: "熟悉 RAG 检索增强生成链路，了解向量检索与 Prompt Engineering。" };

describe("票21：生产软门 veto 归位为 advisory 降级（ADR-0041:18）", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    boundaries.cvGet.mockResolvedValue({
      data_json: JSON.stringify({
        activeVersion: "v1",
        versions: { v1: { id: "v1", sections: [{ id: "skills", title: "技能", content: SECTION_CONTENT }] } },
      }),
    });
    boundaries.draftsListByArtifact.mockResolvedValue([]);
    boundaries.draftsCreateArtifact.mockImplementation(async (drafts: unknown[]) => {
      boundaries.draftsListByArtifact.mockResolvedValue(drafts);
      return drafts;
    });
    boundaries.documentsGetActive.mockResolvedValue({ id: "doc-1" });
    boundaries.preferencesListRecent.mockResolvedValue([]);
    boundaries.memoryContext.mockResolvedValue("");
    boundaries.referenceSnippets.mockResolvedValue([]);
    boundaries.patternMemory.mockResolvedValue([]);
    boundaries.requestModel.mockResolvedValue(await modelResponse([VETO_VARIANT])());
  });

  it("判官 veto 不再淘汰方案：降级为仅供参考草稿并保留判定条目", async () => {
    const result = await optimizeResumeSectionForAgent(
      { userId: "user-1" },
      { sectionId: "skills", requestKey: "req-veto", jdText: "要求熟悉 RAG、向量检索、Prompt Engineering。" },
      {
        qualityComplete: judgeResponse({
          score: 0.9,
          fabricated: [{ item: "熟悉 RAG 检索增强生成链路", reason: "RAG 只出现在岗位 JD 中，候选人材料无此经历" }],
          reason: "把 JD 要求写成候选人已有能力",
        }),
      },
    );

    expect(result.readBackVerified).toBe(true);
    expect(result.variants).toHaveLength(1);

    const persisted = boundaries.draftsCreateArtifact.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(persisted).toHaveLength(1);
    const content = JSON.parse(String(persisted[0].content_json));
    expect(content.advisory).toBe(true);
    expect(content.label).toContain("仅供参考");
    expect(content.factuality.advisoryReason).toContain("编造判定");
    expect(content.factuality.flagged).toEqual([
      expect.objectContaining({ scorer: "hallucination", kind: "fabricated", item: "熟悉 RAG 检索增强生成链路" }),
    ]);
  });

  it("高分且有编造条目仍降级——veto 不被聚合分掩盖", async () => {
    await optimizeResumeSectionForAgent(
      { userId: "user-1" },
      { sectionId: "skills", requestKey: "req-high-score" },
      {
        qualityComplete: judgeResponse({
          score: 0.99,
          unsupported: [{ item: "", reason: "SOURCE 未提及候选人掌握向量检索" }],
          reason: "无材料依据",
        }),
      },
    );
    const persisted = boundaries.draftsCreateArtifact.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    const content = JSON.parse(String(persisted[0].content_json));
    expect(content.advisory).toBe(true);
    expect(content.factuality.faithfulnessScore).toBe(0.99);
    expect(content.factuality.flagged[0]).toMatchObject({ scorer: "faithfulness", kind: "unsupported" });
  });

  it("无 veto 且高分的方案不降级", async () => {
    boundaries.requestModel.mockResolvedValue(await modelResponse([
      { variantId: "v_clean", label: "结构优化版", approach: "structure", content: "数据：SQL（熟练，窗口函数/复杂关联）、Python 数据分析（pandas）。工具：Axure、Figma。" },
    ])());
    await optimizeResumeSectionForAgent(
      { userId: "user-1" },
      { sectionId: "skills", requestKey: "req-clean" },
      { qualityComplete: judgeResponse({ score: 0.95, reason: "与材料一致" }) },
    );
    const persisted = boundaries.draftsCreateArtifact.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    const content = JSON.parse(String(persisted[0].content_json));
    expect(content.advisory).toBe(false);
    expect(content.label).not.toContain("仅供参考");
    expect(content.factuality.flagged).toEqual([]);
  });
});
