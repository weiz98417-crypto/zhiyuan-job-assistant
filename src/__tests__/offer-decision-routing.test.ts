import { describe, expect, it } from "vitest";
import { deriveIntentConstraints, explicitlyAuthorizedWriteDomains, resolveConversationIntentConstraints } from "@/lib/agent/intent-constraints";
import { routeAgentTask } from "@/lib/agent/task-routing";
import { resolveTaskOperation } from "@/lib/agent/task-operation";
import { createAgentTaskContract, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";

const previewText = "比较A v3和B v1后，我决定选A。公积金、加班补偿和合同仍需书面核实，尚未真实接受Offer。先展示记录范围，等我批准，不要外部发送。";
const recordText = "确认记录选择：record_offer_decision，offerId=2，previewHash=" + "a".repeat(64) + "，confirmed=true。";

describe("Offer decision routing", () => {
  it("routes an explicit decision tool request to Offer evaluation", () => {
    expect(routeAgentTask({ agentId: "offer", content: previewText })).toMatchObject({
      taskType: "offer_evaluation",
      auditSummary: "intent:offer_decision",
    });
    expect(routeAgentTask({ agentId: "offer", content: "确认保存" })).toMatchObject({
      taskType: "offer_evaluation",
    });
  });

  it("keeps the initial decision preview behind application approval scope", () => {
    const constraints = deriveIntentConstraints(previewText);
    expect(resolveTaskOperation("offer_evaluation", previewText, constraints)).toEqual({
      operation: "request",
      phase: "await_approval",
      writeScope: ["application"],
    });
  });

  it("releases only the application decision write after confirmation and accepts its read-back", () => {
    const constraints = deriveIntentConstraints(recordText);
    const plan = resolveTaskOperation("offer_evaluation", recordText, constraints);
    expect(plan).toEqual({ operation: "approve", phase: "execute", writeScope: ["application"] });
    const contract = createAgentTaskContract({ taskType: "offer_evaluation", target: recordText, operationPlan: plan });
    expect(contract.successCriteria).toContain("application write read-back verification passes");
    expect(inferCompletedCriteriaFromToolResult(contract, {
      toolName: "record_offer_decision",
      toolSuccess: true,
      data: { offerId: 2, eventId: 20, readBackVerified: true },
    })).toContain("application write read-back verification passes");
    expect(resolveTaskOperation("offer_evaluation", "确认保存", deriveIntentConstraints("确认保存"))).toEqual({
      operation: "approve",
      phase: "execute",
      writeScope: ["application"],
    });
    const inherited = resolveConversationIntentConstraints(["只读，不要写入任何数据", recordText]);
    expect(explicitlyAuthorizedWriteDomains(recordText).domains).toContain("application");
    expect(inherited.writePolicy).toBe("allowed");
    expect(inherited.forbiddenWriteDomains).not.toContain("application");
    expect(inherited.forbiddenWriteDomains).toContain("report");
  });
});
