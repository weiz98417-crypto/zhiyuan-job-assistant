import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sources = vi.hoisted(() => ({
  getProfile: vi.fn(), listApplications: vi.fn(), querySignals: vi.fn(), assembleMemory: vi.fn(),
}));
vi.mock("@/lib/agent/runtime/agent-read-service", () => ({
  getAgentReadService: () => ({ getProfile: sources.getProfile, listApplications: sources.listApplications }),
}));
vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({ signals: { query: sources.querySignals } }),
}));
vi.mock("@/lib/agent/memory-context", () => ({ assembleAgentMemoryContext: sources.assembleMemory }));

import { getProfileInsightsForUser, getRecommendationsForUser } from "@/lib/server/agent-insight-service";
import { profileAgent } from "@/lib/agent/registry/agents/profile-agent";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { listToolNamesForTask } from "@/lib/agent/tool-governance";
import registry from "@/lib/agent/tools";
import { getProfileInsights } from "@/lib/agent/tools/query/get-profile-insights";
import { getRecommendations } from "@/lib/agent/tools/query/get-recommendations";

const principal = { userId: "lifecycle-profile-owner" };
const emptyMemory = () => ({
  task: "profile_growth", policyId: "profile", agentId: "profile", sourceTypes: [],
  structuredFacts: [], semanticSnippets: [], llmSummary: "", warnings: [], deniedSources: [],
});

describe("career positioning evidence and research readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sources.getProfile.mockResolvedValue(null);
    sources.listApplications.mockResolvedValue([]);
    sources.querySignals.mockResolvedValue([]);
    sources.assembleMemory.mockResolvedValue(emptyMemory());
  });
  afterEach(() => vi.restoreAllMocks());

  it("does not turn a memory warning into sufficient profile evidence", async () => {
    sources.assembleMemory.mockResolvedValue({ ...emptyMemory(),
      llmSummary: "[warning] memory retrieval is unavailable", warnings: ["memory retrieval is unavailable"] });
    const result = await getProfileInsightsForUser(principal);
    expect(result).toMatchObject({ signalCount: 0, hasEnoughData: false });
    expect(result.semanticContext).toBe("");
    expect(result.warnings).toEqual(["memory retrieval is unavailable"]);
  });

  it("does not use an empty stored profile or an empty structured JSON fact as evidence", async () => {
    sources.getProfile.mockResolvedValue({ data: {}, goals: {}, lastUpdated: "2026-11-04" });
    sources.assembleMemory.mockResolvedValue({ ...emptyMemory(),
      structuredFacts: [{ label: "profile", sourceType: "profile", text: '{"data":{},"goals":{}}' }],
      llmSummary: '[structured:profile] profile: {"data":{},"goals":{}}' });
    expect(await getProfileInsightsForUser(principal)).toMatchObject({ hasEnoughData: false, semanticContext: "" });
  });

  it.each(["structured", "semantic", "profile", "signals"])("can use actual %s evidence without warning-based readiness", async (kind) => {
    if (kind === "structured") sources.assembleMemory.mockResolvedValue({ ...emptyMemory(),
      structuredFacts: [{ label: "经历", sourceType: "profile", text: "用户陈述：4年运营支持" }],
      llmSummary: "用户陈述：4年运营支持" });
    if (kind === "semantic") sources.assembleMemory.mockResolvedValue({ ...emptyMemory(),
      semanticSnippets: [{ sourceType: "session", sourceId: "session-1", snippet: "用户陈述：希望在杭州全职工作" }],
      llmSummary: "用户陈述：希望在杭州全职工作" });
    if (kind === "profile") sources.getProfile.mockResolvedValue({ data: { skills: ["Excel"] }, goals: {}, lastUpdated: "2026-11-04" });
    if (kind === "signals") sources.querySignals.mockResolvedValue(Array.from({ length: 10 }, (_, id) => ({ id, signal: "全职" })));
    expect(await getProfileInsightsForUser(principal)).toMatchObject({ hasEnoughData: true });
  });

  it("reports absent saved recommendations without requiring a profile write or fabricating market results", async () => {
    const result = await getRecommendationsForUser(principal, {});
    expect(result).toMatchObject({ profile: null, source: "saved_applications", availability: "profile_missing", recentApps: [] });
    const text = getRecommendations.formatResult!({ success: true, data: result });
    expect(text).toContain("未保存画像");
    expect(text).toContain("不代表市场没有合适岗位");
    expect(text).not.toContain("请先创建画像");
  });

  it("preserves real owned application history and labels it as history even without a saved profile", async () => {
    sources.listApplications.mockResolvedValue([
      { company: "测试企业", role: "数据运营", score: 4, status: "待投递", date: "2026-11-04" },
    ]);
    const result = await getRecommendationsForUser(principal, { role: "数据" });
    expect(result.recentApps).toHaveLength(1);
    expect(sources.listApplications).toHaveBeenCalledWith(principal, { limit: 100 });
    const text = getRecommendations.formatResult!({ success: true, data: result });
    expect(text).toContain("已保存");
    expect(text).not.toContain("基于画像推荐");
  });

  it("makes insufficient saved data actionable without requiring storage or discarding current-session facts", async () => {
    const text = getProfileInsights.formatResult!({ success: true, data: await getProfileInsightsForUser(principal) });
    expect(text).toContain("当前对话");
    expect(text).toContain("不需要先保存画像");
    expect(text).not.toContain("自动积累");
  });

  it("exposes only contract-permitted profile research tools to the worker", () => {
    const contract = createAgentTaskContract({ taskType: "career_positioning_guidance", target: "请联网研究两个职业方向，不保存画像" });
    contract.routing = { allowedTools: listToolNamesForTask(contract.taskType) };
    const available = profileAgent.toolNames.filter((name) => contract.routing!.allowedTools!.includes(name));
    const names = registry.toOpenAITools(available, true).map((tool) => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(["get_profile_insights", "web_search", "delegate_research"]));
    const restricted = available.filter((name) => name !== "web_search" && name !== "delegate_research");
    expect(registry.toOpenAITools(restricted, true).some((tool) => ["web_search", "delegate_research"].includes(tool.function.name))).toBe(false);
  });

  it("states research provenance and explicit save boundaries in the model-facing profile instructions", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("use builtin instructions"));
    const prompt = await profileAgent.buildSystemPrompt({ careerDNA: "", agentKnowledge: "", currentMessages: [] });
    expect(prompt).toContain("delegate_research");
    expect(prompt).toContain("不需要先保存画像");
    expect(prompt).toContain("不得伪造");
    expect(prompt).toContain("明确授权");
    expect(prompt).not.toContain("禁止 web_search");
    expect(prompt).not.toContain('对话结束后调用 mine_profile(action="complete")');
  });
});
