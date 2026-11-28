// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfferDecisionCard } from "@/components/agent/AgentDomainCards";

afterEach(() => cleanup());

describe("OfferDecisionCard", () => {
  it("renders the exact Offer version, pending conditions, and intent-only semantics", () => {
    render(<OfferDecisionCard payload={{
      type: "offer_decision_recorded",
      company: "杭州澄川协作科技有限公司（虚构）",
      role: "业务流程产品助理",
      offerVersion: "v3",
      offerReportId: 6,
      applicationStatus: "interview",
      reason: "优先杭州和业务流程方向。",
      pendingConditions: ["社保基数", "加班补偿", "合同主体"],
      eventId: 20,
      readBackVerified: true,
      acceptedOffer: false,
      onboarded: false,
      externalContact: false,
    }} success />);

    expect(screen.getByText("Offer 决策已记录")).toBeTruthy();
    expect(screen.getByText("杭州澄川协作科技有限公司（虚构）")).toBeTruthy();
    expect(screen.getByText(/v3/)).toBeTruthy();
    expect(screen.getByText(/报告 #6/)).toBeTruthy();
    expect(screen.getByText(/社保基数/)).toBeTruthy();
    expect(screen.getByText(/加班补偿/)).toBeTruthy();
    expect(screen.getByText(/优先杭州和业务流程方向/)).toBeTruthy();
    expect(screen.getByText(/仅记录选择意向/)).toBeTruthy();
    expect(screen.getByText(/未接受 Offer/)).toBeTruthy();
    expect(screen.getByText(/申请状态仍为 interview/)).toBeTruthy();
    expect(screen.getByText(/事件 #20/)).toBeTruthy();
    expect(screen.getByText(/已读回校验/)).toBeTruthy();
  });

  it("sends the exact preview scope when the user confirms the preview card", async () => {
    const onSend = vi.fn(async (content: string) => { void content; });
    render(<OfferDecisionCard payload={{
      type: "offer_decision_preview",
      decisionKey: "a".repeat(64),
      previewHash: "b".repeat(64),
      offerId: 2,
      company: "杭州澄川协作科技有限公司（虚构）",
      role: "业务流程产品助理",
      offerVersion: "v3",
      offerReportId: 6,
      applicationStatus: "interview",
      reason: "优先杭州和业务流程方向。",
      pendingConditions: ["社保基数"],
      readBackVerified: false,
    }} success onSend={onSend} />);

    fireEvent.click(screen.getByRole("button", { name: "确认记录此选择" }));
    expect(onSend).toHaveBeenCalledTimes(1);
    const message = String(onSend.mock.calls[0][0]);
    expect(message).toContain("record_offer_decision");
    expect(message).toContain("offerId=2");
    expect(message).toContain("previewHash=" + "b".repeat(64));
    expect(message).toContain("confirmed=true");
  });
});
