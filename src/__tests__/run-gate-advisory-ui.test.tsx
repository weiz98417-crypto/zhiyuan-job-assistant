// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunGateCard } from "@/components/agent/AgentDomainCards";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("RunGateCard advisory list", () => {
  it("lists flagged items in the pending approval gate", () => {
    render(<RunGateCard payload={{
      status: "pending",
      request: {
        userVisibleName: "应用简历修改",
        toolName: "apply_resume_edit_proposal",
        advisory: {
          advisoryReason: "编造判定：unsupported_claim",
          flaggedCount: 2,
          flagged: [
            { item: "提升 30%", reason: "原始简历无此数字" },
            { item: "主导项目", reason: "原文为参与" },
          ],
        },
      },
    }} />);
    expect(screen.getByText(/2 处内容缺少材料依据/)).toBeTruthy();
    expect(screen.getByText("提升 30%")).toBeTruthy();
    expect(screen.getByText(/原文为参与/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /批准并应用/ })).toBeTruthy();
  });

  it("shows the advisory reason when no individual items were captured", () => {
    render(<RunGateCard payload={{
      status: "pending",
      request: {
        userVisibleName: "应用简历修改",
        toolName: "apply_resume_edit_proposal",
        advisory: { advisoryReason: "判官评分配额外，未评分——按仅供参考处理", flaggedCount: 0, flagged: [] },
      },
    }} />);
    expect(screen.getByText(/被判「仅供参考」/)).toBeTruthy();
    expect(screen.getByText(/未评分/)).toBeTruthy();
  });

  it("does not render the advisory block without advisory data", () => {
    render(<RunGateCard payload={{
      status: "pending",
      request: { userVisibleName: "应用简历修改", toolName: "apply_resume_edit_proposal" },
    }} />);
    expect(screen.queryByText(/缺少材料依据/)).toBeNull();
    expect(screen.queryByText(/仅供参考/)).toBeNull();
  });
});
