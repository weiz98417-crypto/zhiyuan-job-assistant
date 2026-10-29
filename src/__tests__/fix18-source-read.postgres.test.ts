import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { fetchJDTextFromUrl } from "@/lib/server/durable-jd-evaluation";
import { getRecentJDContext } from "@/lib/agent/tools/query/get-recent-jd-context";
import { getApplicationContext } from "@/lib/application-workflow";
import { reportDetailUrl, resolveReportDetailUrl } from "@/lib/report-links";

afterEach(() => vi.unstubAllGlobals());
let fixture: PostgresFixture;
const owner = "fix18-source-" + randomUUID();
let jdId: number;
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX18 source','active')", [owner]);
  const { getDataRepositories } = await import("@/lib/data-repositories");
  const repos = getDataRepositories();
  jdId = await repos.jds.insert({ company: "EXACT source company", role: "EXACT source role", source_type: "url", source_url: "https://jobs.example.test/exact-614", body: "EXACT_JD_614 独立JD正文，不依赖投递记录。SQL已记载。", report_id: 614, keywords_json: "[]" }, owner);
  await repos.jds.insert({ company: "UNRELATED", role: "NEWER", source_type: "paste", body: "UNRELATED_NEWER_JD", keywords_json: "[]" }, owner);
}, 40_000);
afterAll(async () => fixture?.close());

describe("FIX-18 exact source reads", () => {
  it("fetches the requested public JD URL and retains that source in the returned text", async () => {
    const requested = "https://jobs.example.test/postings/exact-614?ref=e2e";
    const fetchMock = vi.fn(async (url: string) => {
      expect(String(url)).toBe(requested);
      return new Response("<html><head><title>Exact role</title></head><body><main>职位描述：负责 Exact 614 产品交付、需求分析和业务流程设计。任职要求：需要真实证据、SQL数据查询、跨团队协作，并且说明具体工作的边界和实际产出。</main></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const text = await fetchJDTextFromUrl(requested);
    expect(text).toContain(`URL: ${requested}`);
    expect(text).toContain("Exact 614 产品交付");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("selects a standalone saved JD by its exact report association instead of a recent unrelated JD", async () => {
    const result = await getRecentJDContext.handler({ reportNum: 614 }, {
      principal: { userId: owner },
      runId: "fix18-source-run",
      allowlist: ["get_recent_jd_context"],
    });
    expect(result.success, result.error).toBe(true);
    expect(result.llmSummary).toContain("EXACT_JD_614");
    expect(result.llmSummary).not.toContain("UNRELATED_NEWER_JD");
    expect(result.data).toMatchObject({ id: jdId, reportId: 614, sourceUrl: "https://jobs.example.test/exact-614" });
  });

  it("does not convert an untracked standalone JD into a tracked application", async () => {
    const result = await getApplicationContext({ jdId }, owner);
    expect(result.application).toBeUndefined();
    expect(result.needsClarification).toBe(true);
    expect(result.message).toContain("投递追踪记录");
    const { getRecentJDContext } = await import("@/lib/agent/tools/query/get-recent-jd-context");
    const source = await getRecentJDContext.handler({ jdId }, { principal: { userId: owner }, runId: "fix18-source-run", allowlist: ["get_recent_jd_context"] });
    expect(source.success, source.error).toBe(true);
    expect(source.llmSummary).toContain("EXACT_JD_614");
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM applications WHERE user_id=$1", [owner])).rows[0].count).toBe(0);
  });
  it("writes an exact authenticated report entry and resolves legacy links without guessing another report", async () => {
    const { trackApplication } = await import("@/lib/application-workflow");
    const result = await trackApplication({ company: "TRACK_EXACT", role: "PDF_ROLE", reportNum: 614, score: 4, status: "evaluated" }, owner);
    expect(result.success).toBe(true);
    expect(result.data?.report_path).toBe("/evaluate/reports?report=614");
    expect(reportDetailUrl(614)).toBe("/evaluate/reports?report=614");
    expect(resolveReportDetailUrl("/reports/614-company-2026-10-29.md")).toBe("/evaluate/reports?report=614");
    expect(resolveReportDetailUrl("reports/001.md")).toBe("/evaluate/reports?report=1");
    expect(resolveReportDetailUrl("/api/reports/614/pdf")).toBe("/evaluate/reports?report=614");
    expect(resolveReportDetailUrl("/evaluate/reports?report=614")).toBe("/evaluate/reports?report=614");
    for (const path of ["/reports/broken.md", "https://other.test/reports/614.md", "javascript:alert(1)", "/reports/9007199254740992.md"]) expect(resolveReportDetailUrl(path)).toBeNull();
  });
});
