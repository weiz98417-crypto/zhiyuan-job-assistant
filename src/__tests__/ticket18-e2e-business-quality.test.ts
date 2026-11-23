import { describe, expect, it } from "vitest";
import { projectCvBusinessDocument } from "@/lib/cv-storage";
import { hasUnsupportedPositioningClaims, type PositioningMessage } from "@/lib/agent/career-positioning-result";

const user = (content: string): PositioningMessage => ({ role: "user", content });

describe("ticket 18 E2E-004: CV business read-back projection", () => {
  it("strips concurrency metadata while preserving business fields", () => {
    const readBack = {
      activeVersion: "v3",
      versions: { v3: { id: "v3", sections: [{ id: "skills", title: "技能", content: "SQL" }] } },
      writeToken: "token-abc",
      reservedVersionIds: ["v4"],
    };
    const business = projectCvBusinessDocument(readBack);
    expect(business).not.toHaveProperty("writeToken");
    expect(business).not.toHaveProperty("reservedVersionIds");
    expect(business.activeVersion).toBe("v3");
    expect(business.versions).toEqual(readBack.versions);
    expect(readBack.writeToken).toBe("token-abc");
  });

  it("compares equal across metadata-only changes", () => {
    const base = { activeVersion: "v1", versions: {} };
    const first = projectCvBusinessDocument({ ...base, writeToken: "t1", reservedVersionIds: ["v2"] });
    const second = projectCvBusinessDocument({ ...base, writeToken: "t2", reservedVersionIds: [] });
    expect(first).toEqual(second);
  });
});

describe("ticket 18 E2E-012/013/014: deterministic positioning hard rules", () => {
  it("flags an unsourced salary range stated as fact", () => {
    const messages = [user("我底线18K，目标22K。")];
    expect(hasUnsupportedPositioningClaims("你的第一个 offer 大概率落在 16–20K。", messages)).toBe(true);
  });

  it("allows a salary range the user provided or that is hedged", () => {
    expect(hasUnsupportedPositioningClaims("你提到的 18–22K 区间可以作为参考。", [user("我期望 18–22K。")])).toBe(false);
    expect(hasUnsupportedPositioningClaims("薪资待验证，假设落在 16–20K 区间。", [user("我底线18K。")])).toBe(false);
  });

  it("allows a salary range backed by tool research evidence", () => {
    const research: PositioningMessage = {
      role: "tool",
      content: "【研究结果】商家服务类 15-30k·15薪（猎聘，2025-12-21）",
      toolName: "delegate_research",
      toolResult: { data: { findings: "阿里国际站平台售后服务（猎聘，2025-12-21）15-30k·15薪，本科3年以上。" } },
    };
    expect(hasUnsupportedPositioningClaims(
      "杭州商家服务/客户支持体系类薪资分层明显：执行层 7千-1.1万，规则与体系设计层 15-30k·15薪，来源猎聘（2025-12-21）。",
      [user("请研究杭州三个方向的薪资证据"), research],
    )).toBe(false);
  });

  it("still flags a salary range absent from the tool research evidence", () => {
    const research: PositioningMessage = {
      role: "tool",
      content: "【研究结果】商家服务类 15-30k·15薪（猎聘，2025-12-21）",
      toolName: "delegate_research",
      toolResult: { data: { findings: "阿里国际站平台售后服务（猎聘，2025-12-21）15-30k·15薪。" } },
    };
    expect(hasUnsupportedPositioningClaims("你的第一个 offer 大概率落在 16–20K。", [user("请研究杭州薪资"), research])).toBe(true);
  });

  it("flags an unsourced market supply comparison", () => {
    expect(hasUnsupportedPositioningClaims("宁波岗位密度明显低于杭州。", [user("我在杭州工作。")])).toBe(true);
  });

  it("flags asserting absence of experience the user never provided", () => {
    const messages = [user("我做过周报口径整理。")];
    expect(hasUnsupportedPositioningClaims("你没有 BI 工具。", messages)).toBe(true);
    expect(hasUnsupportedPositioningClaims("你没做过面向商家的策划。", messages)).toBe(true);
  });

  it("allows an absence the user explicitly stated", () => {
    expect(hasUnsupportedPositioningClaims("你没有 BI 工具。", [user("我没有 BI 工具，只用 Excel。")])).toBe(false);
  });
});

describe("ticket 18 E2E-002: session title and status badge are separate nodes", () => {
  it("renders the title without merging the archived badge into its text node", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/components/agent/SessionList.tsx", "utf8");
    expect(source).toContain('data-testid="session-title"');
    expect(source).toContain('data-testid="session-status-badge"');
    const titleBlock = source.slice(source.indexOf('data-testid="session-title"'), source.indexOf('data-testid="session-status-badge"'));
    expect(titleBlock).toContain("{title}");
    expect(titleBlock).not.toContain("（已完结）");
  });
});