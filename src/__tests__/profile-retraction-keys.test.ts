import { describe, expect, it } from "vitest";
import { resolveRetractionKeys } from "@/lib/server/profile-fact-service";

describe("resolveRetractionKeys (N-04)", () => {
  const facts = [
    { key: "constraint:deal_breaker:当前薪资", detail: { field: "deal_breaker", value: "当前薪资" } },
    { key: "constraint:deal_breaker:外包", detail: { field: "deal_breaker", value: "外包" } },
    { key: "constraint:city", detail: { field: "city", value: "杭州" } },
  ];

  it("resolves the incomplete key the chat model actually sends", () => {
    expect(resolveRetractionKeys(facts, ["constraint:当前薪资"])).toEqual(["constraint:deal_breaker:当前薪资"]);
    expect(resolveRetractionKeys(facts, ["当前薪资"])).toEqual(["constraint:deal_breaker:当前薪资"]);
  });

  it("keeps exact keys and never invents a match", () => {
    expect(resolveRetractionKeys(facts, ["constraint:city"])).toEqual(["constraint:city"]);
    expect(resolveRetractionKeys(facts, ["constraint:current_salary"])).toEqual([]);
    expect(resolveRetractionKeys(facts, ["constraint:不存在的词"])).toEqual([]);
  });
});
