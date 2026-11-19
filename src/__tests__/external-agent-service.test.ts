import { beforeEach, describe, expect, it, vi } from "vitest";

const mcp = vi.hoisted(() => ({
  initServer: vi.fn(),
  getServerTools: vi.fn(),
  callTool: vi.fn(),
}));

vi.mock("@/lib/agent/mcp/manager", () => ({ mcpManager: mcp }));

import { searchWeb } from "@/lib/server/external-agent-service";

describe("external Agent service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ query: { search: [] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
  });

  it("uses the configured search MCP with the run cancellation signal", async () => {
    const controller = new AbortController();
    mcp.getServerTools.mockReturnValue([{
      name: "serpapi_search",
      parameters: { query: { type: "string", required: true, description: "query" } },
    }]);
    mcp.callTool.mockResolvedValue({ success: true, data: "甲公司官网与招聘页" });

    const result = await searchWeb("甲公司", controller.signal);

    expect(result).toEqual({ text: "【SerpAPI MCP】\n甲公司官网与招聘页", sources: ["SerpAPI MCP"] });
    expect(mcp.initServer).toHaveBeenCalledWith("serpapi", controller.signal);
    expect(mcp.callTool).toHaveBeenCalledWith("serpapi", "search", { query: "甲公司" }, controller.signal);
  });

  it("includes DeepSeek live search results with source dates and URLs", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "deepseek-test-key");
    const searchRequests: Array<{ url: string; init?: RequestInit }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      searchRequests.push({ url, init });
      if (url.includes("/v1/tools/search")) {
        return new Response(JSON.stringify({
          results: [{
            title: "杭州 Java 后端薪资行情",
            url: "https://example.com/hangzhou-java-salary",
            snippet: "杭州 Java 后端 3 年经验薪资区间。",
            summary: "杭州 Java 后端 3-5 年经验月薪多在 18K-28K，数据来自多家招聘平台样本。",
            site_name: "招聘行情网",
            date: "2026-11-10T00:00:00+00:00",
            authority: 3,
          }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await searchWeb("杭州 Java 后端 薪资");

    expect(result.text).toContain("【DeepSeek 实时搜索】");
    expect(result.text).toContain("杭州 Java 后端薪资行情");
    expect(result.text).toContain("https://example.com/hangzhou-java-salary");
    expect(result.text).toContain("2026-11-10");
    expect(result.text).toContain("招聘行情网");
    expect(result.sources).toContain("DeepSeek Search");
    const searchRequest = searchRequests.find((request) => request.url.includes("/v1/tools/search"));
    expect(searchRequest).toBeDefined();
    expect((searchRequest?.init?.headers as Record<string, string>)?.Authorization).toBe("Bearer deepseek-test-key");
    expect(JSON.parse(String(searchRequest?.init?.body))).toMatchObject({ query: "杭州 Java 后端 薪资", count: 6 });
  });

  it("keeps aggregate search alive when DeepSeek search fails", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "deepseek-test-key");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/v1/tools/search")) {
        return new Response("upstream error", { status: 500 });
      }
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    mcp.getServerTools.mockReturnValue([]);

    const result = await searchWeb("甲公司");

    expect(result.sources).not.toContain("DeepSeek Search");
    expect(result.text).toBe("未找到相关结果");
  });

  it("does not call DeepSeek search without an API key", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ query: { search: [] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    mcp.getServerTools.mockReturnValue([]);

    await searchWeb("甲公司");

    const calledUrls = fetchSpy.mock.calls.map((call) => String(call[0]));
    expect(calledUrls.some((url) => url.includes("/v1/tools/search"))).toBe(false);
  });
});
