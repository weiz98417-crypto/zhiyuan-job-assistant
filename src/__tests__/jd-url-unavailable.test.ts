import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJDTextFromUrl, JDUrlUnavailableError } from "@/lib/server/durable-jd-evaluation";

function htmlResponse(body: string, status = 200) {
  return new Response(body, { status, headers: { "content-type": "text/html" } });
}

describe("JD URL unreadable pages", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("treats an App-only JS shell as unreadable instead of retrying", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(
      '<!doctype html><html><head><title>BOSS直聘</title><script>var a=1</script></head><body><div id="app"></div></body></html>',
    )));
    await expect(fetchJDTextFromUrl("https://m.zhipin.com/mpa/html/weijd/weijd-job/abc"))
      .rejects.toBeInstanceOf(JDUrlUnavailableError);
  });

  it("treats login/blocked statuses as unreadable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse("forbidden", 403)));
    await expect(fetchJDTextFromUrl("https://example.com/job/1"))
      .rejects.toMatchObject({ name: "JDUrlUnavailableError" });
  });

  it("keeps a readable JD page working", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(
      "<html><head><title>数据分析师 - 示例公司</title></head><body><h1>数据分析师</h1><p>岗位职责：负责电商平台经营分析、报表体系和指标口径对齐，输出日报周报月报。</p><p>任职要求：3 年以上电商数据经验，熟练 SQL 和 Excel，Power BI 优先。</p></body></html>",
    )));
    const text = await fetchJDTextFromUrl("https://example.com/job/2");
    expect(text).toContain("岗位职责");
  });
});
