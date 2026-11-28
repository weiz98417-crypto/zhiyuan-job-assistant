import { describe, expect, it } from "vitest";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { buildRequiredOfferReportToolCall } from "@/lib/agent/loop/server-runner";

const contract = createAgentTaskContract({ taskType: "offer_evaluation", target: "解释 Offer 报告", operationPlan: { operation: "explain", phase: "respond", writeScope: [] } });

describe("Offer report ID namespace routing", () => {
  it("does not reinterpret a JD report number as an Offer report ID", () => {
    expect(buildRequiredOfferReportToolCall({ contract, userText: "JD 报告 #95594 已保存，请解释风险", successfulTools: new Set(), allowedTools: ["read_offer_report"] })).toBeNull();
  });

  it("reads an explicitly named Offer report", () => {
    const call = buildRequiredOfferReportToolCall({ contract, userText: "请解释 Offer 报告 #17", successfulTools: new Set(), allowedTools: ["read_offer_report"] });
    expect(call?.name).toBe("read_offer_report");
    expect(JSON.parse(call!.arguments)).toEqual({ offerReportId: 17 });
  });

  it("reads an explicit offerReportId parameter", () => {
    const call = buildRequiredOfferReportToolCall({ contract, userText: "读取 offerReportId=23", successfulTools: new Set(), allowedTools: ["read_offer_report"] });
    expect(JSON.parse(call!.arguments)).toEqual({ offerReportId: 23 });
  });
});
