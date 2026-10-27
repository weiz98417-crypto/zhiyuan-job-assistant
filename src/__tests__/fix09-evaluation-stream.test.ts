import { afterEach, describe, expect, it, vi } from "vitest";

const { complete, snapshot } = vi.hoisted(() => ({ complete: vi.fn(), snapshot: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ userId: "stream-owner" }) }));
vi.mock("@/lib/llm-retry", () => ({ llmRetry: complete, LLMError: class extends Error {} }));
vi.mock("@/lib/data-repositories", () => ({ getDataRepositories: () => ({
  cv: { getSnapshot: snapshot }, resumeDocuments: {}, reports: { list: async () => [] },
}) }));
vi.mock("@/lib/server/salary-benchmarks-store", () => ({ lookupBenchmark: async () => null, detectLevelBand: () => undefined }));
import { POST } from "@/app/api/evaluate/stream/route";
import { POST as evaluateJSON } from "@/app/api/evaluate/route";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); complete.mockReset(); snapshot.mockReset(); });

describe("FIX-09 streaming evaluation", () => {
  it("uses the same selected source through the JSON evaluation API", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-api-key");
    snapshot.mockResolvedValue({ cv: { data_json: JSON.stringify({ activeVersion: "v2", versions: {
      v1: { sections: [{ id: "skills", title: "技能", content: "SQL查询；不会Python。" }] },
      v2: { sections: [{ id: "skills", title: "技能", content: "Excel" }] },
    } }) } });
    complete.mockImplementation(async () => Response.json({ choices: [{ message: { content: JSON.stringify({ company: "纸鸢", role: "数据分析师", overallScore: 4,
      scores: { a: 4, b: 4, c: 4, d: 4, e: 4, f: 4, g: "待核对" }, blocks: { b: "简历已记载SQL，Python尚未掌握。" },
    }) } }] }));
    const response = await evaluateJSON(new Request("http://localhost/api/evaluate", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jdText: "负责数据分析和治理、SQL查询、指标建设、数据清洗及跨团队合作，需要用真实项目说明分析过程与结论依据，提供进一步业务改善建议。", cvVersion: "v1", cvText: "篡改为精通Python" }) }));
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload.data.blocks.b).toContain("本人简历 v1");
    const prompt = complete.mock.calls[0][2].messages[1].content;
    expect(prompt).toContain("SQL查询；不会Python");
    expect(prompt).not.toContain("篡改为精通Python");
  });

  it.each([false, true])("withholds false chunks and retries before exposing a result, repeated violation=%s", async (repeat) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-stream-key");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    snapshot.mockResolvedValue({ cv: { data_json: JSON.stringify({ activeVersion: "v2", versions: {
      v1: { sections: [{ id: "skills", title: "技能", content: "SQL查询；React正在学习；不会Python。" }] },
      v2: { sections: [{ id: "skills", title: "技能", content: "Excel" }] },
    } }) } });
    let matchingCalls = 0;
    complete.mockImplementation(async (_url, _key, input) => {
      const system = input.messages[0].content as string;
      let content = "信息待核对。**评分：4/5**";
      if (system.includes("archetype类型")) content = JSON.stringify({ archetype: "数据分析师" });
      if (system.includes("只生成「B板块")) {
        matchingCalls += 1;
        content = repeat || matchingCalls === 1 ? "候选人没有SQL技能，精通Python。**评分：4/5**" : "SQL已记载，复杂查询深度证据不足；Python尚未掌握。**评分：4/5**";
      }
      return Response.json({ choices: [{ message: { content } }] });
    });
    const response = await POST(new Request("http://localhost/api/evaluate/stream", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jdText: "杭州数据分析师，薪资24–42K。负责经营分析和数据治理，要求SQL查询、指标建设、数据清洗、跨团队合作，并能清晰说明分析过程及结论依据。", cvVersion: "v1", cvText: "精通Python，没有SQL" }) }));
    const events = (await response.text()).split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
    expect(matchingCalls).toBe(2);
    expect(events.filter((event) => event.type === "block_chunk").map((event) => event.content).join(" ")).not.toMatch(/没有SQL|精通Python/);
    const done = events.findLast((event) => event.type === "done");
    if (repeat) {
      expect(events.some((event) => event.type === "error" && event.message.includes("事实核对失败"))).toBe(true);
      expect(done?.blocks).toBeUndefined();
    } else {
      expect(done?.blocks.b.content).toContain("SQL已记载");
      expect(done?.blocks.b.content).toContain("本人简历 v1");
      expect(done?.blocks.d.content).toContain("24000–42000 元/月");
      expect(done?.blocks.d.content).toContain("33000");
    }
  });
});
