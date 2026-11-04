import { createCompanyScope } from "../../lib/scan/company-scope.mjs";
import { createScanWorkerFixture } from "./helpers/scan-worker-fixture";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyJobMatch, expandTitleFilter } from "../../lib/scan/query-expansion.mjs";

function source(file: string): string {
  return readFileSync(path.join(process.cwd(), file), "utf-8");
}

describe("job discovery recall v3 evals - baseline", () => {
  it("B1 persists source-level scan observability across PostgreSQL and Worker readback", async () => {
      const scenario = await createScanWorkerFixture([{ title: "AI产品经理", company: "授权公司", url: "https://jobs.example.com/source" }]);
      const result = await scenario.run({ minResultsBeforeFallback: 0 });
      expect(result.status?.companies).toEqual([expect.objectContaining({ name: "授权公司", status: "done", parsed: 1, matched: 1, inserted: 1, deduped: 0 })]);
      expect(result.jobs).toEqual([expect.objectContaining({ source_name: "授权公司", source_type: "company_portal", verification_status: "verified_jd" })]);
    });

  it("B2 exposes source, verification and match metadata on Discover and Agent cards", () => {
    const discover = source("src/app/discover/page.tsx");
    const chat = source("src/components/agent/AgentDomainCards.tsx");

    for (const text of [discover, chat]) {
      expect(text).toContain("source_name");
      expect(text).toContain("verification_status");
      expect(text).toContain("match_confidence");
      expect(text).toContain("待校验线索");
      expect(text).toContain("详情受阻");
    }
    expect(discover).toContain('activeTab, setActiveTab] = useState<"results" | "sources" | "history">');
    expect(chat).toContain("已尝试来源");
  });
});

describe("job discovery recall v3 evals - boundary", () => {
  it("E1 keeps AI product manager roles and filters obvious engineering role pollution", () => {
    expect(classifyJobMatch({ title: "AI 产品经理", jd_snippet: "负责大模型应用产品设计" })).toMatchObject({
      keep: true,
      confidence: "high",
    });
    expect(classifyJobMatch({ title: "大模型产品专家", jd_snippet: "AI Agent 平台" })).toMatchObject({
      keep: true,
    });
    expect(classifyJobMatch({ title: "AI 全栈工程师", jd_snippet: "负责大模型应用研发" })).toMatchObject({
      keep: false,
      reason: "engineering_role_title",
    });
    expect(classifyJobMatch({ title: "算法工程师", jd_snippet: "推荐系统与 NLP" })).toMatchObject({
      keep: false,
    });
  });

  it("E2 expands Hangzhou AI PM intent without dropping negative filters", () => {
    const expanded = expandTitleFilter({ positive: ["AI 产品经理"], negative: ["实习", "销售"] });

    expect(expanded.positive).toEqual(expect.arrayContaining([
      "大模型产品经理",
      "AIGC 产品经理",
      "智能体产品经理",
      "AI 应用产品经理",
    ]));
    expect(expanded.negative).toEqual(["实习", "销售"]);
  });

  it("E3 strips WAF and captcha pollution instead of saving it as JD detail", async () => {
      const scenario = await createScanWorkerFixture([{ title: "AI产品经理", company: "授权公司", url: "https://jobs.example.com/waf", jd_snippet: "CF_APP_WAF captcha 安全验证" }]);
      const result = await scenario.run({ minResultsBeforeFallback: 0 });
      expect(result.jobs).toEqual([expect.objectContaining({ jd_snippet: "", verification_status: "blocked_detail" })]);
    });
});

describe("job discovery recall v3 evals - regression", () => {
  it("R1 prevents one source from monopolizing fallback results", () => {
    const fallback = source("lib/scan/job-board-fallback.mjs");

    expect(fallback).toContain("SCAN_SOURCE_RESULT_QUOTA");
    expect(fallback).toContain("SOURCE_RESULT_QUOTA");
    expect(fallback).toContain("sourceLimited(");
    expect(fallback).toContain("finalizeSourceJobs");
  });

  it("R2 city filters do not add companies outside the authorized scope", () => {
      const scope = createCompanyScope([{ name: "授权公司", careers_url: "https://careers.example.com", ats_type: "custom" }, { name: "恒生电子", careers_url: "https://other.example.com", ats_type: "custom" }], ["授权公司"]);
      expect(scope.companies.map((company: { name: string }) => company.name)).toEqual(["授权公司"]);
    });

  it("R3 preserves the authorized total through fallback and terminal readback", async () => {
      const scenario = await createScanWorkerFixture();
      const result = await scenario.run();
      expect(scenario.fallback).toHaveBeenCalledOnce();
      expect(result.status).toMatchObject({ status: "done", companiesTotal: 1, companiesDone: 1 });
      expect(result.status?.companyScope.companies).toHaveLength(1);
    });

  it("R4 keeps source-run observability in the private PostgreSQL restore and erasure inventory", () => {
      const repositories = source("src/lib/data-repositories.ts");
      const restore = source("scripts/restore-postgres.mjs");
      expect(repositories).toContain('"scan_source_runs"');
      expect(restore.indexOf('"scan_queue"')).toBeLessThan(restore.indexOf('"scan_source_runs"'));
      expect(restore.indexOf('"scan_source_runs"')).toBeLessThan(restore.indexOf('"scan_jobs"'));
    });
});
