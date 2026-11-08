import { afterEach, describe, expect, it, vi } from "vitest";
import { scanPortals } from "@/lib/agent/tools/action/scan-portals";
import { jobDiscoveryInputFromCriteria, normalizeJobDiscoveryCriteria, type JobDiscoveryCriteria, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";
import { jobDiscoveryCriteriaHash, resolveJobDiscoveryToolInput } from "@/lib/server/job-discovery-confirmation";
import * as postgres from "@/lib/postgres";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";
import { applyJobDiscoveryCriteria } from "../../lib/scan/discovery-criteria.mjs";

const original = "请帮我真实搜索岗位：杭州优先，宁波备选；岗位为业务流程产品助理或商家数据运营分析；税前月薪不低于18000元，正式全职，排除外包、劳务派遣、固定996和销售KPI岗位；最多10个。先完整列出搜索条件让我确认，再开始搜索，不要替我投递，也不要保存画像。";
const correction = "确认卡条件不完整：请保留杭州优先、宁波备选，精确职位业务流程产品助理或商家数据运营分析，人民币税前月薪不低于18000元、正式全职，排除外包、劳务派遣、固定996和销售KPI，最多10个；禁止投递和保存画像是操作限制，不是岗位排除关键词。先修正确认卡，我核对后再开始。";
const expected = {
  titlePositive: ["业务流程产品助理", "商家数据运营分析"],
  titleNegative: ["外包", "劳务派遣", "固定996", "销售KPI"],
  location: "杭州、宁波",
  locations: [{ name: "杭州", priority: "preferred" }, { name: "宁波", priority: "fallback" }],
  salary: { min: 18000, max: null, currency: "CNY", period: "month", taxBasis: "pre_tax" },
  employment: { type: "full_time", formal: true },
  operationConstraints: ["禁止投递", "禁止保存画像"],
  maxResults: 10,
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function sourceTurn(content: string, previous?: Record<string, unknown>) {
  const query = vi.fn().mockResolvedValueOnce({ rows: [{ content_json: { content }, session_id: 17 }] })
    .mockResolvedValueOnce({ rows: previous ? [{ result_json: { uiPayload: previous } }] : [] })
    .mockResolvedValueOnce({ rows: [{ request_id: "natural-search" }] });
  vi.spyOn(postgres, "withPostgresClient").mockImplementation(async callback => callback({ query } as never));
  return { principal: { userId: "natural-search-owner" }, runId: "natural-search-run", requestId: "natural-search",
    workerId: "natural-search-worker", allowlist: ["scan_portals"] };
}

describe("NAT-07 lifecycle search criteria", () => {
  it("keeps every sourced condition despite narrowed model arguments and separates operation restrictions", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    const context = sourceTurn(original);
    const card = await scanPortals.handler({ titleKeywords: ["产品", "数据运营"], location: "杭州", confirmed: true }, context);
    expect(card.uiPayload).toMatchObject({ type: "job_discovery_confirmation", criteria: expected });
    expect(fetch).not.toHaveBeenCalled();
    const projected = projectToolResultForUser({ toolName: "scan_portals", ...card });
    expect(projected.uiPayload).toMatchObject({ criteria: expected });
  });

  it("replaces corrected legacy exclusions without carrying operation commands or parser debris forward", async () => {
    const prior = normalizeJobDiscoveryCriteria({ query: original, titleKeywords: ["产品", "数据运营"] });
    prior.titleNegative = ["外包", "劳务派遣", "固定996和销售KPI岗位", "替我投递", "保存画像", "关键词"];
    const priorHash = jobDiscoveryCriteriaHash(prior);
    const context = sourceTurn(correction, { criteria: prior, criteriaHash: priorHash });
    const resolved = await resolveJobDiscoveryToolInput<JobDiscoveryRunInput & { confirmed?: boolean }>({ confirmed: true }, context);
    const criteria = normalizeJobDiscoveryCriteria(resolved);
    expect(criteria).toMatchObject(expected);
    expect(resolved.confirmed).toBe(false);
    expect(resolved.criteriaHash).not.toBe(priorHash);
  });

  it("round-trips the confirmed criteria into execution input with an identical credential", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: original });
    expect(criteria).toMatchObject(expected);
    const restored = normalizeJobDiscoveryCriteria(jobDiscoveryInputFromCriteria(criteria));
    expect(restored).toEqual(criteria);
    expect(jobDiscoveryCriteriaHash(restored)).toBe(jobDiscoveryCriteriaHash(criteria));
    const changed = { ...criteria, locations: [...expected.locations].reverse() } as unknown as JobDiscoveryCriteria;
    expect(jobDiscoveryCriteriaHash(changed)).not.toBe(jobDiscoveryCriteriaHash(criteria));
  });

  it("uses the confirmed full criteria for actual candidates and leaves unread conditions explicitly unverified", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: original });
    const jobs = [
      { title: "业务流程产品助理", company: "合成A", location: "杭州", url: "https://example.test/a", discovered_at: "", jd_snippet: "正式全职，税前月薪20000元，无外包，无劳务派遣，无固定996，没有销售KPI。" },
      { title: "商家数据运营分析", company: "合成B", location: "宁波", url: "https://example.test/b", discovered_at: "", jd_snippet: "正式全职，税前月薪24000元，无固定996，无外包派遣和销售KPI。" },
      { title: "业务流程产品助理", company: "低薪", location: "杭州", url: "https://example.test/c", discovered_at: "", jd_snippet: "正式全职，税前月薪15000元。" },
      { title: "业务流程产品助理", company: "派遣", location: "杭州", url: "https://example.test/d", discovered_at: "", jd_snippet: "正式全职，劳务派遣，税前月薪22000元。" },
      { title: "业务流程产品助理", company: "未知", location: "杭州", url: "https://example.test/e", discovered_at: "", jd_snippet: "负责流程梳理。" },
    ];
    const result = applyJobDiscoveryCriteria(jobs, criteria as never, jobDiscoveryCriteriaHash(criteria));
    expect(result.map(job => job.company)).toEqual(["合成A", "未知", "合成B"]);
    expect(result.find(job => job.company === "未知")).toMatchObject({ verification_status: "lead", source_metadata: {
      criteria_hash: jobDiscoveryCriteriaHash(criteria), criteria_unverified: expect.arrayContaining(["salary", "employment"]),
    } });
    expect(result.every(job => (job.source_metadata as Record<string, unknown> | undefined)?.criteria_hash === jobDiscoveryCriteriaHash(criteria))).toBe(true);
  });
});
