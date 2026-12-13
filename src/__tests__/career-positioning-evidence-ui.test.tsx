// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentResponseRenderer } from "@/components/agent/AgentDomainCards";

afterEach(() => cleanup());

// 6a04531 起，定位兜底只负责“模型空回复时补开场/收尾语”，不再用代码模板拼来源证据；
// 证据块由回复正文里的 `**来源证据**` 标记承载，界面负责把它折叠展示。这里保留界面不变量：
// 结论在折叠区外，证据（含来源问题、cp 编号、原话）只在折叠区内，默认收起、点击展开。
const CONTENT = [
  "定位结论：主方向是业务向数据分析师（电商/增长）。",
  "",
  "下一步：确认主方向后，我再整理备选方向。",
  "",
  "**来源证据**",
  "",
  "- 学历：本科（[用户陈述 cp-1a2b3c4d] 本科；来源问题：你的最高学历是什么？）",
  "- 经历边界：[用户陈述 cp-5e6f7a8b] 我只协助数据清洗，团队把处理时间从5天降到2天。",
].join("\n");

describe("career positioning source evidence", () => {
  it("keeps the conclusion and next step outside the collapsed audit, and the exact source inside it", () => {
    const { container } = render(<AgentResponseRenderer content={CONTENT} />);

    const details = screen.getByText("展开来源证据").closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(container.textContent).toContain("主方向是业务向数据分析师");
    expect(container.textContent).toContain("下一步");
    expect(details.textContent).not.toContain("下一步");
    expect(details.textContent).toContain("[用户陈述");
    expect(details.textContent).toContain("学历：本科");
    expect(details.textContent).toContain("你的最高学历是什么");
    expect(details.textContent).toMatch(/cp-[a-f0-9]{8}/);
  });

  it("expands to the exact user words without upgrading a learning state", () => {
    const content = [
      "定位结论：主方向 AI 产品。",
      "",
      "**来源证据**",
      "",
      "- React：[用户陈述 cp-9c8d7e6f] 我还在学React，不会Python（来源问题：你目前的技术栈掌握到什么程度？）",
    ].join("\n");
    render(<AgentResponseRenderer content={content} />);

    const toggle = screen.getByText("展开来源证据");
    const details = toggle.closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    fireEvent.click(toggle);
    expect(details.open).toBe(true);
    expect(screen.getAllByText(/我还在学React，不会Python/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/自述精通/)).toBeNull();
    expect(details.textContent).toMatch(/cp-[a-f0-9]{8}/);
  });
});
