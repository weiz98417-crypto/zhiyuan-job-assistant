import { afterEach, describe, expect, it, vi } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import type { ExecutionConversationMessage } from "@/lib/agent/runtime/execution-session-service";
import * as intentEnvelope from "@/lib/agent/intent-envelope";
import { compareOffersDeep } from "@/lib/agent/tools/action/compare-offers-deep";
import { fixtureToolReceipt } from "./fixtures/tool-receipt";
import { compareOffersForAgent, offerComparisonSnapshot } from "@/lib/server/offer-agent-service";
import * as dataRepositories from "@/lib/data-repositories";
import { calculateOfferCash } from "@/lib/offer-evaluation";
import { agentLoopServer } from "@/lib/agent/loop/server-runner";
import * as governedRuntime from "@/lib/agent/runtime/governed-tool-runtime";
import type { ToolResult } from "@/lib/agent/tools/types";

const source = "我已经收到两份合成测试 Offer，想先比较，不要保存、提交或替我做决定。A：杭州，税前月薪 22000 元，保证发 12 个月；年终奖 0 到 2 个月不保证，试用期工资 80%，五险一金比例未知。B：宁波，税前月薪 24000 元，保证发 12 个月；没有年终奖信息，试用期工资 100%，五险一金比例未知。A 是业务流程产品助理，B 是商家数据运营分析。我的底线是税前月薪 18000 元，杭州优先，不能接受固定 996。工作制和加班频率目前均未确认。请按确定年现金、非保证部分和未知风险分别比较，说明需要向 HR 核实什么；不要把未知福利编成已知，也不要把不保证奖金算进确定收入。";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("lifecycle supplied Offer comparison", () => {
  it("parses the string entries returned by the real model instead of succeeding with zero-salary unknown reports", async () => {
    const repositories = { offers: { get: vi.fn(), upsert: vi.fn() }, offerReports: { get: vi.fn(), insert: vi.fn() } };
    vi.spyOn(dataRepositories, "getDataRepositories").mockReturnValue(repositories as unknown as ReturnType<typeof dataRepositories.getDataRepositories>);
    const comparison = await compareOffersDeep.handler({ offers: [
      "Offer A（合成测试）：城市杭州；岗位 业务流程产品助理；税前月薪 22000 元；保证发放 12 个月；年终奖 0-2 个月且不保证；试用期工资为 80%；五险一金比例未知；工作制与加班频率未确认。",
      "Offer B（合成测试）：城市宁波；岗位 商家数据运营分析；税前月薪 24000 元；保证发放 12 个月；无年终奖信息（未知，不应当作 0 也不应当作有）；试用期工资 100%；五险一金比例未知；工作制与加班频率未确认。",
    ] }, { principal: { userId: "offer-source-owner" }, runId: "real-string-shape", allowlist: ["compare_offers_deep"],
      taskContract: { target: source, taskType: "offer_evaluation", operation: "query", writeScope: [] } });
    expect(comparison.success).toBe(true);
    const reports = (comparison.data as { reports: Array<{ offerSnapshot: Record<string, unknown> }> }).reports;
    expect(reports.map(report => report.offerSnapshot)).toEqual([
      expect.objectContaining({ monthlySalary: 22, role: "业务流程产品助理", location: "杭州", probationMonths: null }),
      expect.objectContaining({ monthlySalary: 24, role: "商家数据运营分析", location: "宁波", probationMonths: null }),
    ]);
    const finalResponse = compareOffersDeep.outcome?.terminalResponse?.(comparison);
    expect(compareOffersDeep.outcome?.terminal).toBe(true);
    expect(finalResponse).toContain("264000 − 4400 × 试用期月数");
    expect(finalResponse).toContain("0–44000 元");
    expect(finalResponse).toContain("首年保证收入");
    expect(finalResponse).toContain("税后到手差额未计算");
    expect(finalResponse).not.toContain("年现金反超");
    expect(repositories.offers.upsert).not.toHaveBeenCalled();
    expect(repositories.offerReports.insert).not.toHaveBeenCalled();
  });

  it("rejects unsupported entries instead of reporting a successful empty comparison", async () => {
    const result = await compareOffersDeep.handler({ offers: [null, "这不是Offer条款"] });
    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input" });
  });

  it("ends the real server loop on the calculated financial response before a model can rewrite it", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key"); vi.stubEnv("ZHIPU_API_KEY", "");
    const response = "A名义全年264000元；首年基本工资=264000 − 4400 × 试用期月数，时长未知，不能当首年保证收入。";
    const result: ToolResult = { success: true, data: { response }, llmSummary: "财务结果已计算" };
    vi.spyOn(governedRuntime, "executeGovernedRuntimeTool").mockResolvedValue({ runDirective: "continue", attempt: { result } } as never);
    const model = vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "offer-calculation", function: { name: "compare_offers_deep", arguments: JSON.stringify({ offers: ["A月薪22K", "B月薪24K"] }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", model);
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "比较Offer", messages: [{ role: "user", content: source }],
      tools: [{ type: "function", function: { name: "compare_offers_deep" } }],
      taskContract: admitAgentRun({ conversationId: 716, input: { content: source } }).contract,
      executionContext: { principal: { userId: "offer-loop-owner" }, runId: "offer-loop-run", workerId: "offer-loop-worker", fencingToken: 1,
        allowlist: ["compare_offers_deep"] } })) events.push(event);
    expect(model).toHaveBeenCalledOnce();
    expect(events.filter(event => event.type === "text").map(event => event.content).join("")).toBe(response);
    expect(events.some(event => event.type === "done")).toBe(true);
  });

  it.each([
    ["月薪 23,500 元，13薪", 23.5, 13],
    ["月薪 21K×14", 21, 14],
    ["月薪 2.4 万，保证发12个月", 24, 12],
  ])("uses sourced salary units rather than conflicting model values: %s", (offerText, monthlySalary, monthsPerYear) => {
    const snapshot = offerComparisonSnapshot({ offerText, monthlySalary: 999, monthsPerYear: 16,
      probationMonths: 6, annualBonus: 9, annualBonusUnit: "months", bonusGuarantee: "guaranteed" }, 0);
    expect(snapshot).toMatchObject({ monthlySalary, monthsPerYear, annualBonus: null,
      bonusGuarantee: "unknown", probationMonths: null });
  });

  it("retains explicit zero terms while distinguishing missing bonus information from an absent bonus", () => {
    const snapshot = offerComparisonSnapshot({ offerText: "月薪20K，12薪；没有年终奖信息；公积金0%，试用期0个月，明确无社保。" }, 0);
    expect(snapshot).toMatchObject({ annualBonus: null, annualBonusUnit: "unknown", bonusGuarantee: "unknown",
      hasSocialInsurance: false, housingFundRate: 0, probationMonths: 0 });
  });

  it.each(["没有年终奖信息", "没有年终奖的相关信息", "奖金信息未知"])("does not turn unavailable bonus information into zero: %s", terms => {
    expect(offerComparisonSnapshot({ offerText: `月薪20K，12薪；${terms}。` }, 0))
      .toMatchObject({ annualBonus: null, annualBonusUnit: "unknown", bonusGuarantee: "unknown" });
  });

  it("keeps unconfirmed work hours unknown instead of treating a refusal of 996 as a confirmed work schedule", () => {
    expect(offerComparisonSnapshot({ offerText: "月薪20K，12薪；不能接受固定996，工作制和加班频率目前均未确认。", overtimePolicy: "intense" }, 0).overtimePolicy)
      .toBe("unknown");
  });

  it("delivers the non-guaranteed bonus range and probation limitation from source in the tool summary", async () => {
    const comparison = await compareOffersDeep.handler({ offers: [
      { company: "A", role: "PM", offerText: "公司：A，岗位：PM，月薪22000元，保证发12个月；年终奖0到2个月不保证，试用期工资80%，试用期时长未知。" },
      { company: "B", role: "PM", offerText: "公司：B，岗位：PM，月薪24000元，保证发12个月；没有年终奖信息，试用期工资100%。" },
    ] });
    expect(comparison.success).toBe(true);
    expect(comparison.llmSummary).toContain("0–44000 元");
    expect(comparison.llmSummary).toContain("首年保证收入");
    expect(comparison.llmSummary).toContain("年终奖未明确");
  });

  it("keeps an explicitly requested saved comparison on the write path", () => {
    expect(admitAgentRun({ conversationId: 715, input: { content: "比较两份 Offer，完成后保存比较报告。A月薪20K，B月薪22K。" } }).contract)
      .toMatchObject({ operation: "execute", phase: "execute", writeScope: ["report"] });
  });

  it("preserves unprovided probation and employment terms instead of accepting model-filled values", async () => {
    const repositories = { offers: { get: vi.fn(), upsert: vi.fn() }, offerReports: { get: vi.fn(), insert: vi.fn() } };
    vi.spyOn(dataRepositories, "getDataRepositories").mockReturnValue(repositories as unknown as ReturnType<typeof dataRepositories.getDataRepositories>);
    const result = await compareOffersForAgent({ userId: "offer-source-owner" }, { offers: [
      { company: "合成测试公司A（名称未提供）", label: "Offer A", role: "业务流程产品助理", location: "杭州",
        offerText: "A：杭州，税前月薪 22000 元，保证发 12 个月；年终奖 0 到 2 个月不保证，试用期工资 80%，五险一金比例未知。岗位：业务流程产品助理。",
        monthlySalary: 22, monthsPerYear: 12, probationMonths: 6, probationSalaryRate: 0.8,
        hasSocialInsurance: true, housingFundRate: 7, employmentForm: "direct_hire" },
      { company: "合成测试公司B（名称未提供）", label: "Offer B", role: "商家数据运营分析", location: "宁波",
        offerText: "B：宁波，税前月薪 24000 元，保证发 12 个月；没有年终奖信息，试用期工资 100%，五险一金比例未知。岗位：商家数据运营分析。",
        monthlySalary: 24, monthsPerYear: 12, probationMonths: 6,
        hasSocialInsurance: true, housingFundRate: 7, employmentForm: "direct_hire" },
    ] });
    expect(result.reports.map(report => report.offerSnapshot)).toEqual([
      expect.objectContaining({ monthlySalary: 22, monthsPerYear: 12, probationMonths: null,
        housingFundRate: null, hasSocialInsurance: null, employmentForm: "unknown" }),
      expect.objectContaining({ monthlySalary: 24, monthsPerYear: 12, probationMonths: null,
        housingFundRate: null, hasSocialInsurance: null, employmentForm: "unknown" }),
    ]);
    expect(result.reports.map(report => calculateOfferCash(report.offerSnapshot).guaranteedAnnualK)).toEqual([264, 288]);
    expect(repositories.offers.upsert).not.toHaveBeenCalled();
    expect(repositories.offerReports.insert).not.toHaveBeenCalled();
  });

  it("parses 18-month pay and an explicit extra two-month bonus without falling back to defaults", () => {
    const snapshot = offerComparisonSnapshot({ offerText: "月薪20K，18薪；额外2个月奖金。" }, 0);
    expect(snapshot).toMatchObject({ monthlySalary: 20, monthsPerYear: 18, annualBonus: 2, annualBonusUnit: "months" });
  });

  it("delivers the successful read-only comparison instead of asking for already supplied Offer text", async () => {
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "lifecycle-offer-owner" };
    const admission = admitAgentRun({ conversationId: 714, input: { content: source } });
    const created = await runtime.createRun(principal, {
      requestId: "lifecycle-offer-comparison", conversationId: 714, input: { content: source },
      taskType: admission.taskType!, agentId: admission.agentId!, contract: admission.contract!,
    });
    vi.spyOn(intentEnvelope, "resolveIntentEnvelope").mockResolvedValue({ kind: "resolved", source: "llm",
      envelope: { primaryTask: "offer_evaluation", confidence: "high", referencedMaterials: [], audit: [],
        constraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false } } });
    const comparison = await compareOffersDeep.handler({ offers: [
      { company: "Offer A", role: "业务流程产品助理", monthlySalary: 22, monthsPerYear: 12, annualBonus: 2,
        annualBonusUnit: "months", bonusGuarantee: "uncertain", location: "杭州" },
      { company: "Offer B", role: "商家数据运营分析", monthlySalary: 24, monthsPerYear: 12, location: "宁波" },
    ] });
    let transcript: ExecutionConversationMessage[] = [];
    const answer = "A名义12个月基本工资264000元，B为288000元，B高24000元。A非保证奖金为0到44000元，不计确定收入；A试用期时长未知，不能把264000元当首年保证收入。请向HR核实试用期时长、社保公积金基数比例、工作制和加班补偿。杭州优先，底线税前月薪18000元；选择仍由你决定。本轮没有保存或提交。";
    const worker = new AgentWorker({ runtime, workerId: "lifecycle-offer-worker",
      engine: new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => transcript,
        saveConversation: async (_owner, _conversation, messages) => { transcript = messages; },
        orchestrate: async function* (input) {
          yield* fixtureToolReceipt(input, { type: "tool_result", name: "compare_offers_deep", success: comparison.success,
            result: comparison.llmSummary || "", data: comparison.data, uiPayload: comparison.uiPayload });
          yield { type: "text", content: answer };
        } }) });
    expect(await worker.runOnce()).toMatchObject({ id: created.run.id, status: "succeeded" });
    expect(transcript.findLast(message => message.role === "assistant")?.content).toBe(answer);
    expect(admission.contract).toMatchObject({ operation: "query", phase: "respond", writeScope: [], requiresUserApproval: false });
    expect(admission.contract?.successCriteria).toEqual(["operation source bound", "operation response generated"]);
  });
});
