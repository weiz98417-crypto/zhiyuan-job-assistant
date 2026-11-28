import { afterEach, describe, expect, it, vi } from "vitest";
import { scanPortals } from "@/lib/agent/tools/action/scan-portals";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";
import { routeAgentTask } from "@/lib/agent/task-routing";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { jobDiscoveryInputFromCriteria, normalizeJobDiscoveryCriteria } from "@/lib/job-discovery-criteria";
import { deriveIntentConstraints, mergeIntentConstraints } from "@/lib/agent/intent-constraints";
import { createToolGateScope } from "@/lib/agent/runtime/run-gate";

afterEach(() => vi.unstubAllGlobals());

describe("FIX-12 job discovery criteria", () => {
  it("shows every explicit condition even when the model omits salary and work-schedule arguments", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await scanPortals.handler({
      query: "只看腾讯、网易，找杭州的AI产品经理岗位，月薪不低于20K人民币，不接受996，最多3个。",
      titleKeywords: ["AI产品经理"], location: "杭州", maxResults: 3,
    });
    expect(result.uiPayload).toMatchObject({
      type: "job_discovery_confirmation",
      criteria: { companies: ["腾讯", "网易"], location: "杭州", maxResults: 3,
        titlePositive: ["AI产品经理"], titleNegative: ["996"],
        salary: { min: 20_000, max: null, currency: "CNY", period: "month" } },
      criteriaHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["杭州AI产品经理，月薪20-30K人民币", { min: 20_000, max: 30_000, currency: "CNY", period: "month" }],
    ["杭州AI产品经理，年薪不超过60万美元", { min: null, max: 600_000, currency: "USD", period: "year" }],
    ["杭州AI产品经理，月薪不少于2.5万元", { min: 25_000, max: null, currency: null, period: "month" }],
  ])("keeps salary units and bounds: %s", async (query, salary) => {
    const result = await scanPortals.handler({ query });
    expect(result.uiPayload?.criteria).toMatchObject({ salary });
  });

  it("leaves unknown conditions unspecified and retains multi-word role names", async () => {
    const result = await scanPortals.handler({ titleKeywords: ["AI Product Manager"] });
    expect(result.uiPayload?.criteria).toMatchObject({ companies: null, location: "", maxResults: null,
      salary: null, titlePositive: ["AI Product Manager"] });
  });

  it("preserves multiple explicit roles and cities", async () => {
    const result = await scanPortals.handler({ query: "找杭州、上海的AI产品经理、数据产品经理岗位，最多5个" });
    expect(result.uiPayload?.criteria).toMatchObject({ location: "杭州、上海", titlePositive: ["AI产品经理", "数据产品经理"], maxResults: 5 });
  });

  it("does not turn excluded roles or cities into positive discovery conditions", async () => {
    const result = await scanPortals.handler({ query: "找杭州AI产品经理岗位，不要上海，不考虑销售，最多3个" });
    expect(result.uiPayload?.criteria).toMatchObject({ titlePositive: ["AI产品经理"], location: "杭州", titleNegative: ["上海", "销售"] });
  });

  it("does not mistake a salary ceiling for a result count", async () => {
    const result = await scanPortals.handler({ query: "杭州AI产品经理，月薪最多30K人民币" });
    expect(result.uiPayload?.criteria).toMatchObject({ maxResults: null, salary: { min: null, max: 30_000 } });
  });

  it("retains the confirmation credential through the user-facing projection", async () => {
    const result = await scanPortals.handler({ query: "杭州AI产品经理，月薪不低于20K人民币，不接受996，最多3个" });
    const projected = projectToolResultForUser({ toolName: "scan_portals", ...result });
    expect(projected.uiPayload).toMatchObject({ criteriaHash: result.uiPayload?.criteriaHash, criteria: result.uiPayload?.criteria });
  });

  it("routes an exact confirmation credential to discovery without asking for the criteria again", () => {
    expect(routeAgentTask({ agentId: "general", content: `确认开始岗位发现 [条件凭据:${"a".repeat(64)}]` }))
      .toMatchObject({ taskType: "job_search", requiresClarification: false });
  });

  it("keeps the same snapshot and hash when replaying a persisted card", async () => {
    const input = { query: "只看腾讯、网易，杭州AI产品经理，月薪不低于20K人民币，不接受996，最多3个" };
    const first = await scanPortals.handler(input);
    const persisted = JSON.parse(JSON.stringify(first.uiPayload));
    const replay = await scanPortals.handler(input);
    expect(replay.uiPayload).toEqual(persisted);
    const changed = await scanPortals.handler({ ...input, query: input.query.replace("20K", "25K") });
    expect(changed.uiPayload?.criteriaHash).not.toBe(persisted.criteriaHash);
  });
});

describe("LF-22 discovery criteria completeness", () => {
  const LIFECYCLE_MESSAGE = "帮我找已确认方向的岗位，杭州、税前月薪至少18K、正式全职，排除外包和劳务派遣，不接受固定996，先要约定数量。只整理条件，不改长期画像，不开始扫描。";

  it("keeps conditions, keeps control phrases out of exclusions, and refuses an incomplete card", async () => {
    const result = await scanPortals.handler({ query: LIFECYCLE_MESSAGE });
    expect(result.uiPayload?.type).toBe("job_discovery_error");
    expect((result.data as { needsInput?: boolean } | null)?.needsInput).toBe(true);
    const criteria = result.uiPayload?.criteria as Record<string, unknown>;
    expect(criteria).toMatchObject({
      location: "杭州",
      employment: { type: "full_time", formal: true },
      titleNegative: ["外包", "劳务派遣", "固定996"],
      operationConstraints: ["禁止保存画像", "禁止开始扫描"],
      salary: { min: 18_000, max: null, currency: "CNY", period: "month", taxBasis: "pre_tax" },
      maxResults: null,
      titlePositive: [],
    });
    expect(Array.isArray(criteria.titleNegative) && (criteria.titleNegative as string[]).join("|")).not.toContain("画像");
    expect(Array.isArray(criteria.titleNegative) && (criteria.titleNegative as string[]).join("|")).not.toContain("扫描");
  });





  it("does not inherit a prior scan approval into a later JD save", () => {
    const previous = { writePolicy: "allowed" as const, noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false,
      approvalAllWrites: true, approvalWriteDomains: ["resume" as const, "report" as const],
      forbiddenWriteDomains: ["reference_resume", "report", "interview_session", "memory_candidate", "application"] as Array<"resume" | "resume_proposal" | "profile" | "reference_resume" | "report" | "file" | "job_search" | "interview_session" | "memory_candidate" | "application"> };
    const content = "获取并保存 A 这份完整 JD，保留来源和原文。公司：杭州澄川协作科技有限公司（虚构）。岗位：业务流程产品助理。职责：访谈使用者并记录流程痛点；整理流程图和验收说明。任职要求：本科，2年以上业务运营或流程分析经历，会基础SQL。";
    const merged = mergeIntentConstraints(previous, deriveIntentConstraints(content), content);
    expect(merged.approvalAllWrites).toBeUndefined();
    expect(merged.forbiddenWriteDomains || []).not.toContain("report");
    const decision = admitAgentRun({ conversationId: 30, input: { content }, inheritedIntentConstraints: previous });
    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.contract?.routing?.allowedTools).toContain("evaluate_jd_full");
  });

  it("hashes gated args like their persisted JSONB shape", () => {
    const withUndefined = { confirmed: true, titleKeyword: undefined, excludeKeyword: undefined, maxResults: 5 };
    const persisted = JSON.parse(JSON.stringify(withUndefined));
    expect(createToolGateScope("scan_portals", withUndefined, "high", { a: 1, b: undefined }))
      .toBe(createToolGateScope("scan_portals", persisted, "high", { a: 1 }));
  });

  it("keeps untouched employment and salary qualifiers on a one-field edit", () => {
    const prior = normalizeJobDiscoveryCriteria({
      query: "找杭州的数据运营岗位，税前月薪至少18K，正式全职，排除外包和劳务派遣、固定996，最多5个",
      titleKeywords: ["数据运营"], location: "杭州",
    });
    const edited = normalizeJobDiscoveryCriteria({
      ...jobDiscoveryInputFromCriteria(prior),
      query: "这次只把城市改成宁波，其余岗位、18K月薪底线、全职、非外包非派遣、非固定996和数量都不变。先展示新条件，确认后再搜。",
    });
    expect(edited.location).toBe("宁波");
    expect(edited.employment).toEqual({ type: "full_time", formal: true });
    expect(edited.salary).toEqual(prior.salary);
    expect(edited.maxResults).toBe(5);
    expect(edited.titlePositive).toEqual(["数据运营"]);
    expect(edited.titleNegative).toEqual(prior.titleNegative);
  });

  it("releases an inherited read-only stance for a credential-bound confirmation", () => {
    const decision = admitAgentRun({
      conversationId: 600,
      input: { content: `确认开始岗位发现 [条件凭据:${"a".repeat(64)}]` },
      inheritedIntentConstraints: {
        writePolicy: "forbidden",
        noProfileWrite: false,
        noResumeWrite: false,
        noReferenceResumeWrite: false,
      },
    });
    expect(decision.taskType).toBe("job_search");
    expect(decision.contract?.routing?.intentConstraints?.writePolicy).toBe("allowed");
    expect(decision.contract?.writeScope).toEqual(["job_search"]);
    expect(decision.contract?.successCriteria).toEqual(expect.arrayContaining(["job discovery criteria confirmed"]));
  });

  it("treats 18K as a CNY monthly floor", async () => {
    const result = await scanPortals.handler({ query: "杭州AI产品经理，税前月薪至少18K，最多5个" });
    expect(result.uiPayload?.criteria).toMatchObject({
      salary: { min: 18_000, max: null, currency: "CNY", period: "month", taxBasis: "pre_tax" },
      maxResults: 5,
    });
  });
});
