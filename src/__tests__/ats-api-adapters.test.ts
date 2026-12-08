import { afterEach, describe, expect, it, vi } from "vitest";
import { getAdapter } from "../../lib/scan/adapters/router.mjs";
import { buildFeishuJobUrl, parseFeishuPortal } from "../../lib/scan/adapters/feishu-hire.mjs";
import { selectApiKeywords, buildJdSnippet } from "../../lib/scan/adapters/search-keywords.mjs";
import { loadPortals } from "../../lib/scan/orchestrator.mjs";
import { createCompanyScope } from "../../lib/scan/company-scope.mjs";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("ATS API adapters", () => {
  it("registers all Chinese ATS API adapters with supportsAPI=true", () => {
    for (const type of ["feishu_hire", "beisen", "tencent", "meituan", "netease", "xiaohongshu", "jd"]) {
      const adapter = getAdapter(type);
      expect(adapter.supportsAPI).toBe(true);
      expect(typeof adapter.fetchJobsAPI).toBe("function");
    }
  });

  it("selects deduplicated concise API keywords and builds clean snippets", () => {
    expect(selectApiKeywords(undefined)).toEqual([""]);
    expect(
      selectApiKeywords({ titleFilter: { positive: ["AI产品经理", "ai 产品经理", "数据产品经理", "策略产品", "额外词"] } }, 3),
    ).toEqual(["AI产品经理", "数据产品经理", "策略产品"]);
    expect(buildJdSnippet(["<p>负责<b>电商</b>分析</p>", "  熟练掌握 SQL  "])).toBe("负责 电商 分析 | 熟练掌握 SQL");
  });

  it("parses Feishu Hire portals and fetches jobs via CSRF + search API", async () => {
    const bdPortal = parseFeishuPortal({
      name: "字节跳动",
      careers_url: "https://jobs.bytedance.com/society/position",
      ats_type: "feishu_hire",
      api_config: { website_path: "society" },
    });
    expect(bdPortal).toEqual({ host: "jobs.bytedance.com", portal: "society", isByteDance: true });
    expect(buildFeishuJobUrl(bdPortal, "123")).toBe("https://jobs.bytedance.com/experienced/position/123/detail");

    const feishuPortal = parseFeishuPortal({
      name: "安克创新",
      careers_url: "https://anker-in.jobs.feishu.cn/index",
      ats_type: "feishu_hire",
    });
    expect(feishuPortal).toEqual({ host: "anker-in.jobs.feishu.cn", portal: "index", isByteDance: false });
    expect(buildFeishuJobUrl(feishuPortal, "456")).toBe("https://anker-in.jobs.feishu.cn/index/position/456/detail");

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/api/v1/csrf/token")) {
        return jsonResponse({ data: { token: "csrf-tok-1" } }, { "set-cookie": "atsx-csrf-token=csrf-tok-1; Path=/" });
      }
      return jsonResponse({
        data: {
          count: 1,
          job_post_list: [
            {
              id: "7701",
              title: "电商业务分析师",
              city_info: { name: "杭州" },
              job_category: { name: "数据分析" },
              description: "负责电商经营指标分析",
              requirement: "熟练使用 SQL 和 Python",
            },
          ],
        },
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const adapter = getAdapter("feishu_hire");
    const jobs = await adapter.fetchJobsAPI!(
      {
        name: "字节跳动",
        careers_url: "https://jobs.bytedance.com/society/position",
        ats_type: "feishu_hire",
        api_config: { website_path: "society" },
      },
      { titleFilter: { positive: ["电商业务分析", "数据分析"] } },
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: "电商业务分析师",
      url: "https://jobs.bytedance.com/experienced/position/7701/detail",
      company: "字节跳动",
      location: "杭州",
      department: "数据分析",
    });
    expect(jobs[0].jd_snippet).toContain("负责电商经营指标分析");
  });

  it("fetches Beisen jobs via public JSON API with location fallback", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        Count: 1,
        Data: [
          {
            JobAdId: 230918623,
            JobAdName: "AI产品经理(J1001)",
            JobAdNameWithoutJobCode: "AI产品经理",
            LocNames: [],
            Category: "产品类",
            Salary: "25k-40k",
            Duty: "负责大模型应用产品规划",
            Require: "3年以上产品经验",
          },
        ],
      }),
    ) as typeof fetch;

    const adapter = getAdapter("beisen");
    const jobs = await adapter.fetchJobsAPI!(
      {
        name: "宇树科技",
        careers_url: "https://unitree.zhiye.com/social",
        ats_type: "beisen",
        api_config: { default_location: "杭州" },
      },
      { titleFilter: { positive: ["AI产品经理"] } },
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: "AI产品经理",
      url: "https://unitree.zhiye.com/zpdetail/230918623",
      company: "宇树科技",
      location: "杭州",
      department: "产品类",
    });
    expect(jobs[0].jd_snippet).toContain("薪资：25k-40k");
  });

  it("fetches major Chinese internet company public JSON APIs", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("careers.tencent.com")) {
        return jsonResponse({
          Data: {
            Posts: [
              {
                PostId: "9001",
                RecruitPostName: "AI产品经理",
                PostURL: "http://careers.tencent.com/jobdesc.html?postId=9001",
                LocationName: "深圳",
                BGName: "TEG",
                CategoryName: "产品",
                Responsibility: "负责大模型产品落地",
              },
            ],
          },
        });
      }
      if (url.includes("zhaopin.meituan.com")) {
        return jsonResponse({
          data: {
            list: [
              {
                jobUnionId: "8001",
                name: "商业数据分析师",
                cityList: [{ name: "北京市" }],
                department: [{ name: "核心本地商业" }],
                jobDuty: "负责业务经营分析",
              },
            ],
          },
        });
      }
      if (url.includes("hr.163.com")) {
        return jsonResponse({
          data: {
            list: [
              {
                id: 7001,
                name: "电商数据分析师",
                workPlaceNameList: ["杭州市"],
                firstDepName: "严选事业部",
                description: "负责严选电商转化分析",
              },
            ],
          },
        });
      }
      if (url.includes("job.xiaohongshu.com")) {
        return jsonResponse({
          data: {
            list: [
              {
                positionId: 6001,
                positionName: "电商策略产品经理",
                workplace: "上海市",
                jobType: "产品经理",
                duty: "负责电商交易策略",
              },
            ],
          },
        });
      }
      if (url.includes("zhaopin.jd.com")) {
        return jsonResponse([
          {
            positionId: 5001,
            positionName: "数据产品经理",
            workCity: "北京市",
            positionDeptName: "京东零售",
            workContent: "负责零售数据中台产品",
          },
        ]);
      }
      return jsonResponse({});
    }) as typeof fetch;

    const cases = [
      { type: "tencent", name: "腾讯", url: "https://careers.tencent.com/search.html", expectUrl: "https://careers.tencent.com/jobdesc.html?postId=9001", loc: "深圳" },
      { type: "meituan", name: "美团", url: "https://zhaopin.meituan.com/web/position", expectUrl: "https://zhaopin.meituan.com/web/position/detail?jobUnionId=8001&highlightType=social", loc: "北京市" },
      { type: "netease", name: "网易", url: "https://hr.163.com/job-list.html", expectUrl: "https://hr.163.com/position/detail.html?id=7001", loc: "杭州市" },
      { type: "xiaohongshu", name: "小红书", url: "https://job.xiaohongshu.com/social/position", expectUrl: "https://job.xiaohongshu.com/social/position/6001", loc: "上海市" },
      { type: "jd", name: "京东", url: "https://zhaopin.jd.com/web/job/job_list", expectUrl: "https://zhaopin.jd.com/web/job/job_info_list/3?positionId=5001", loc: "北京市" },
    ];

    for (const c of cases) {
      const jobs = await getAdapter(c.type).fetchJobsAPI!(
        { name: c.name, careers_url: c.url, ats_type: c.type as never },
        { titleFilter: { positive: ["产品经理"] } },
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0].url).toBe(c.expectUrl);
      expect(jobs[0].location).toBe(c.loc);
    }
  });

  it("loads portals.yml with >=20 API-first sources and valid adapters preserved in company scope", async () => {
    const portals = await loadPortals();
    expect(portals.length).toBeGreaterThanOrEqual(25);
    let apiCount = 0;
    for (const company of portals) {
      const adapter = getAdapter(company.ats_type);
      if (adapter.supportsAPI) apiCount++;
    }
    expect(apiCount).toBeGreaterThanOrEqual(20);

    const scope = createCompanyScope(portals, ["字节跳动", "宇树科技"]);
    expect(scope.companies).toHaveLength(2);
    expect(scope.companies[0].api_config).toEqual({ website_path: "society" });
    expect(scope.companies[1].api_config).toEqual({ default_location: "杭州" });
  });
});
