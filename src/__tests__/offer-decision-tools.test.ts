import { beforeEach, describe, expect, it, vi } from "vitest";

const { previewOfferDecisionForUser, recordOfferDecisionForUser } = vi.hoisted(() => ({
  previewOfferDecisionForUser: vi.fn(),
  recordOfferDecisionForUser: vi.fn(),
}));

vi.mock("@/lib/server/offer-decision-service", () => ({
  previewOfferDecisionForUser,
  recordOfferDecisionForUser,
}));

import { previewOfferDecision, recordOfferDecision } from "@/lib/agent/tools/action/offer-decision";
import { getToolGovernance } from "@/lib/agent/tool-governance";
import { getAllTools } from "@/lib/agent/tools";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { GovernedToolAttemptExecutor, InMemoryToolAttemptStore } from "@/lib/agent/runtime/governed-tool-attempt";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";

const preview = {
  decisionKey: "a".repeat(64),
  previewHash: "b".repeat(64),
  offerId: 2,
  applicationId: 2,
  company: "杭州澄川协作科技有限公司（虚构）",
  role: "业务流程产品助理",
  offerVersion: "v3",
  offerReportId: 6,
  sourceLabel: "A-NEGOTIATION-v3",
  sourceHash: "c".repeat(64),
  applicationStatus: "interview",
  choice: "select",
  reason: "优先杭州和业务流程方向。",
  pendingConditions: ["社保基数", "加班补偿"],
  acceptedOffer: false,
  onboarded: false,
  externalContact: false,
  readBackVerified: false,
};

const context = {
  principal: { userId: "user-1" },
  runId: "run-1",
  allowlist: ["preview_offer_decision", "record_offer_decision"],
};

describe("Offer decision tools", () => {
  beforeEach(() => {
    previewOfferDecisionForUser.mockReset();
    recordOfferDecisionForUser.mockReset();
    vi.unstubAllGlobals();
  });

  it("previews through the execution principal without relative HTTP", async () => {
    previewOfferDecisionForUser.mockResolvedValue(preview);
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await previewOfferDecision.handler({
      offerId: 2,
      choice: "select",
      reason: preview.reason,
      pendingConditions: preview.pendingConditions,
    }, context);

    expect(result).toMatchObject({
      success: true,
      errorCategory: "ok",
      uiPayload: { type: "offer_decision_preview", readBackVerified: false, offerVersion: "v3", offerReportId: 6 },
    });
    expect(previewOfferDecisionForUser).toHaveBeenCalledWith(
      context.principal,
      expect.objectContaining({ offerId: 2, choice: "select" }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("records only through the approved tool context and returns read-back evidence", async () => {
    recordOfferDecisionForUser.mockResolvedValue({
      ...preview,
      eventId: 20,
      createdAt: "2026-11-26T06:00:00.000Z",
      replayed: false,
      readBackVerified: true,
    });
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Worker must not call relative HTTP");
    }));

    const result = await recordOfferDecision.handler({
      offerId: 2,
      choice: "select",
      reason: preview.reason,
      pendingConditions: preview.pendingConditions,
      previewHash: preview.previewHash,
      confirmed: true,
    }, context);

    expect(result).toMatchObject({
      success: true,
      errorCategory: "ok",
      uiPayload: { type: "offer_decision_recorded", readBackVerified: true, eventId: 20, replayed: false },
    });
    expect(recordOfferDecisionForUser).toHaveBeenCalledWith(
      context.principal,
      expect.objectContaining({ offerId: 2, previewHash: preview.previewHash, confirmed: true }),
      context,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("opens a persistent Run Gate and dispatches the decision write only after approval", async () => {
    recordOfferDecisionForUser.mockResolvedValue({
      ...preview,
      eventId: 20,
      createdAt: "2026-11-26T06:00:00.000Z",
      replayed: false,
      readBackVerified: true,
    });
    const principal = { userId: "user-gate" };
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    await runtime.createRun(principal, {
      requestId: "offer-decision-gate",
      conversationId: 37,
      taskType: "offer_evaluation",
      agentId: "offer",
      input: { content: "记录 Offer 选择" },
    });
    const firstRun = await runtime.claimNextRun({ workerId: "worker-decision-a" });
    const registry = new ToolRegistry();
    registry.register(recordOfferDecision);
    registry.seal();
    const executor = new GovernedToolAttemptExecutor(registry, new InMemoryToolAttemptStore(), undefined, runtime);
    const args = {
      offerId: 2,
      choice: "select",
      reason: preview.reason,
      pendingConditions: preview.pendingConditions,
      previewHash: preview.previewHash,
      confirmed: true,
    };
    const first = await executor.execute({
      principal,
      runId: firstRun!.id,
      workerId: firstRun!.ownerId!,
      fencingToken: firstRun!.fencingToken,
      toolName: "record_offer_decision",
      args,
      allowlist: ["record_offer_decision"],
    });
    const gateEvent = (await runtime.listEvents(principal, firstRun!.id, 0))
      .find((event) => event.type === "run.gate_opened");
    expect(first).toMatchObject({ runDirective: "wait_user", attempt: { status: "waiting_user", effectState: "not_dispatched" } });
    expect(recordOfferDecisionForUser).not.toHaveBeenCalled();
    expect(gateEvent?.payload).toMatchObject({ toolName: "record_offer_decision", risk: "high" });

    await runtime.respondGate(principal, String(gateEvent?.payload.gateId), "approve-decision", "approved");
    const resumedRun = await runtime.claimNextRun({ workerId: "worker-decision-b" });
    const resumed = await executor.execute({
      principal,
      runId: resumedRun!.id,
      workerId: resumedRun!.ownerId!,
      fencingToken: resumedRun!.fencingToken,
      toolName: "record_offer_decision",
      args,
      allowlist: ["record_offer_decision"],
    });
    expect(resumed).toMatchObject({ runDirective: "continue", attempt: { status: "succeeded", effectState: "verified" } });
    expect(recordOfferDecisionForUser).toHaveBeenCalledTimes(1);
  });

  it("registers both tools with read-only preview and confirmed verified-write governance", () => {
    expect(getToolGovernance("preview_offer_decision")).toMatchObject({
      effect: "read",
      requiresUserConfirmation: false,
      requiresReadBack: false,
    });
    expect(getToolGovernance("record_offer_decision")).toMatchObject({
      effect: "high_risk_write",
      writeDomain: "application",
      requiresUserConfirmation: true,
      requiresReadBack: true,
    });
    const tools = getAllTools();
    expect(tools.find((tool) => tool.name === "preview_offer_decision")?.capability?.workerExecution).toBe("server");
    expect(tools.find((tool) => tool.name === "record_offer_decision")?.capability).toMatchObject({
      risk: "high",
      deadlineClass: "verified_write",
      verification: "read_back",
      workerExecution: "server",
    });
  });
});
