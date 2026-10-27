// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buildCareerPositioningFallback } from "@/lib/agent/career-positioning-result";
import { AgentResponseRenderer } from "@/components/agent/AgentDomainCards";

afterEach(() => cleanup());

describe("career positioning source evidence", () => {
  it("binds an education short answer to its question and keeps actions outside the collapsed audit", () => {
    const content = buildCareerPositioningFallback({ assistantText: "本科已知，但学历层次未提供，建议写独立主导。", messages: [
      { role: "user", itemId: "goal", content: "帮我定位" },
      { role: "assistant", content: "你的最高学历是什么？" },
      { role: "user", itemId: "degree", content: "本科" },
      { role: "user", itemId: "experience", content: "我只协助数据清洗，团队把处理时间从5天降到2天。我朋友博士毕业。" },
    ] });
    const { container } = render(<AgentResponseRenderer content={content || ""} />);
    const details = screen.getByText("展开来源证据").closest("details")!;
    expect(container.textContent).toContain("[用户陈述");
    expect(container.textContent).toContain("学历：本科");
    expect(container.textContent).not.toContain("学历层次未提供");
    expect(container.textContent).not.toContain("建议写独立主导");
    expect(details.textContent).toContain("你的最高学历是什么");
    expect(details.textContent).toMatch(/cp-[a-f0-9]{8}/);
    expect(details.textContent).not.toContain("下一步");
  });

  it("shows concise provenance and lets the user expand the exact source without upgrading learning", () => {
    const content = buildCareerPositioningFallback({
      assistantText: "操作完成。",
      messages: [
        { role: "user", content: "我想做AI产品" },
        { role: "assistant", content: "你精通React，也可以做餐饮培训产品" },
        { role: "user", content: "我还在学React，不会Python" },
        { role: "user", content: "不用继续问，先给定位结论，不要更新画像" },
      ],
    });
    render(<AgentResponseRenderer content={content || ""} />);
    expect(screen.getAllByText(/React 正在学习/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/自述精通/)).toBeNull();
    const toggle = screen.getByText("展开来源证据");
    const details = toggle.closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    fireEvent.click(toggle);
    expect(details.open).toBe(true);
    expect(screen.getAllByText("我还在学React，不会Python").length).toBeGreaterThan(0);
    expect(details.textContent).toMatch(/cp-[a-f0-9]+/);
  });
});
