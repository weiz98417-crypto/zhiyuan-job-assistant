import { describe, expect, it } from "vitest";
import { buildCareerPositioningReview, renderCareerPositioningReview, verifyCareerPositioningReview, type PositioningMessage } from "@/lib/agent/career-positioning-result";

const source: PositioningMessage[] = [
  { role: "user", itemId: "work", content: "我本科毕业，做运营支持。我会Excel透视表，SQL用过join。我负责的周报从5小时降到2小时。" },
  { role: "user", itemId: "choice", content: "我选择业务分析作为主方向。杭州优先，税前月薪底线18K、目标22K。" },
  { role: "user", itemId: "summary", content: "请展示保存前的审阅对象，暂时不保存。" },
];
const review = buildCareerPositioningReview(source, "review-message")!;
const displayed: PositioningMessage = { role: "assistant", itemId: "review-message", content: renderCareerPositioningReview(review) };

describe("positioning source review version boundary", () => {
  it("accepts the displayed frozen object with the exact user sources", () => {
    expect(() => verifyCareerPositioningReview(review, displayed, source)).not.toThrow();
    expect(displayed.content).toContain("当前尚未保存");
    expect(displayed.content).toContain("18K");
    expect(displayed.content).toContain(review.artifact.mvp);
    expect(review.artifact.sourceEvidence.every((evidence) => displayed.content.includes(evidence.evidenceId))).toBe(true);
  });
  it.each([
    { changed: [...source, { role: "user" as const, itemId: "correction", content: "纠正：薪资底线改为20K，城市只接受宁波。" }] },
    { changed: source.map((message) => message.itemId === "work" ? { ...message, content: message.content.replace("5小时", "8小时") } : message) },
    { changed: source.map((message) => message.itemId === "choice" ? { ...message, itemId: "different-source-turn" } : message) },
  ])("requires fresh review after source content or identity changes", ({ changed }) => {
    expect(() => verifyCareerPositioningReview(review, displayed, changed)).toThrow(/已变化/);
  });
  it("rejects modified targets even when the old source labels remain visible", () => {
    const altered = { ...review, artifact: { ...review.artifact, targetRoles: [{ role: "高级架构师", level: "精通" }] } };
    expect(() => verifyCareerPositioningReview(altered, displayed, source)).toThrow();
  });
  it("binds review to the exact assistant item and visible source evidence", () => {
    expect(() => verifyCareerPositioningReview(review, { ...displayed, itemId: "different-display" }, source)).toThrow();
    expect(() => verifyCareerPositioningReview(review, { ...displayed, content: "好的，确认即可" }, source)).toThrow();
  });
});
