import { afterEach, describe, expect, it, vi } from "vitest";
import { scanPortals } from "@/lib/agent/tools/action/scan-portals";
import { projectToolResultForUser } from "@/lib/agent/surface-projection";
import { routeAgentTask } from "@/lib/agent/task-routing";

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

  it("treats “开始岗位发现” as confirming the card already shown to the user", () => {
    expect(routeAgentTask({ agentId: "general", content: "开始岗位发现" }))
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
