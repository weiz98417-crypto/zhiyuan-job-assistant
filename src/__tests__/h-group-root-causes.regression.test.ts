import { afterEach, describe, expect, it, vi } from "vitest";
import { detectExplicitWriteCommand } from "@/lib/agent/write-command";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { offerAgent } from "@/lib/agent/registry/agents/offer-agent";
import { evaluateOffer } from "@/lib/agent/tools/action/evaluate-offer";
import { readOfferReport } from "@/lib/agent/tools/query/read-offer-report";
import { generateOfferHRQuestionList } from "@/lib/agent/tools/action/generate-offer-hr-question-list";
import { createAgentTaskContract, evaluateTaskContractCompletion, inferCompletedCriteriaFromToolResult } from "@/lib/agent/task-contract";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { compareOffersForAgent, evaluateOfferForAgent } from "@/lib/server/offer-agent-service";
import type { DataRepositories } from "@/lib/data-repositories";

afterEach(() => {
  vi.restoreAllMocks();
});

function createInMemoryOfferAdapters() {
  const offers: Array<Record<string, unknown>> = [];
  const reports: Array<Record<string, unknown>> = [];
  let nextOfferId = 10;
  let nextReportId = 20;

  const repositories: Pick<DataRepositories, "offers" | "offerReports"> = {
    offers: {
      async list(userId) {
        return offers.filter((o) => o.user_id === userId).map((o) => ({ ...o }));
      },
      async get(id, userId) {
        const row = offers.find((o) => Number(o.id) === Number(id) && o.user_id === userId);
        return row ? { ...row } : undefined;
      },
      async upsert(input, userId) {
        const existing = offers.find(
          (o) => o.user_id === userId && o.company === input.company && o.role === input.role,
        );
        if (existing) {
          Object.assign(existing, {
            ...input,
            application_id: input.application_id === undefined ? existing.application_id : input.application_id,
          });
          return { id: Number(existing.id), updated: true };
        }
        const id = nextOfferId++;
        offers.push({
          id,
          user_id: userId,
          ...input,
          benefits_json: input.benefits || input.benefits_json || {},
          latest_report_id: null,
        });
        return { id, created: true };
      },
      async update(id, input, userId) {
        const existing = offers.find((o) => Number(o.id) === Number(id) && o.user_id === userId);
        if (!existing) return undefined;
        Object.assign(existing, input);
        return { ...existing };
      },
      async delete() {
        return null;
      },
    },
    offerReports: {
      async list(userId) {
        return reports.filter((r) => r.user_id === userId).map((r) => ({ ...r }));
      },
      async get(id, userId) {
        const row = reports.find((r) => Number(r.id) === Number(id) && r.user_id === userId);
        return row ? { ...row } : undefined;
      },
      async insert(input, userId) {
        const id = nextReportId++;
        reports.push({
          id,
          user_id: userId,
          ...input,
          created_at: new Date().toISOString(),
        });
        if (input.offer_id) {
          const offer = offers.find((o) => Number(o.id) === Number(input.offer_id) && o.user_id === userId);
          if (offer) offer.latest_report_id = id;
        }
        return id;
      },
      async delete() {
        return null;
      },
      async invalidate() {
        return false;
      },
    },
  };

  return {
    offers,
    reports,
    adapters: {
      repositories,
      inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }),
      getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }),
    },
  };
}

describe("H-group root cause regressions (LF-64 to LF-72)", () => {
  it("RC-H1: Offer intake referencing '投递记录 #N' is NOT hijacked into track_application / general_chat", () => {
    const lf64 =
      "我刚拿到机会 A（杭州星河消费品有限公司，电商业务分析师，就是投递记录 #6 那家）的 Offer 通知：base 杭州，月薪 18K，发 13 薪，双休。请帮我录入这份 Offer 并关联到投递记录 #6，先指出哪些待遇目前未知。";
    const lf68 =
      "我现在又拿到了机会 B（杭州青禾品牌管理有限公司，商业数据分析师，投递记录 #5）的 Offer 通知：base 杭州，月薪 16K 税前，12 薪。请录入这份 Offer 并关联到投递记录 #5，然后独立完整评估这份 Offer。";

    expect(detectExplicitWriteCommand(lf64)).toBeNull();
    expect(detectExplicitWriteCommand(lf68)).toBeNull();

    const admission64 = admitAgentRun({ conversationId: 292, input: { content: lf64 } });
    const admission68 = admitAgentRun({ conversationId: 292, input: { content: lf68 } });
    expect(admission64.taskType).toBe("offer_evaluation");
    expect(admission64.agentId).toBe("offer");
    expect(admission68.taskType).toBe("offer_evaluation");
    expect(admission68.agentId).toBe("offer");

    // Normal application registration without Offer evaluation still maps to track_application
    const normalApp = detectExplicitWriteCommand("帮我登记一条外部投递：杭州某科技有限公司的数据分析师，状态已投递");
    expect(normalApp?.kind).toBe("track_application");
  });

  it("RC-H2: evaluate_offer exposes applicationId/contractMonths, parses 双休 & 合同N年, and merges partial re-evaluations", async () => {
    expect(evaluateOffer.parameters.applicationId).toBeDefined();
    expect(evaluateOffer.parameters.contractMonths).toBeDefined();
    expect(evaluateOffer.parameters.employerName).toBeDefined();

    const harness = createInMemoryOfferAdapters();
    const principal = { userId: "user-h2" };

    // First evaluation: explicit applicationId=6, 双休, 12% housing fund
    const first = await evaluateOfferForAgent(
      principal,
      {
        company: "杭州星河消费品有限公司",
        role: "电商业务分析师",
        location: "杭州",
        monthlySalary: 18,
        monthsPerYear: 13,
        housingFundRate: 12,
        probationMonths: 3,
        hasSocialInsurance: true,
        socialInsuranceBaseType: "full_salary",
        employmentForm: "direct_hire",
        overtimePolicy: "none",
        applicationId: 6,
      },
      { adapters: harness.adapters },
    );
    expect(harness.offers[0].application_id).toBe(6);
    expect(harness.offers[0].overtime_policy).toBe("none");

    // Second evaluation WITHOUT offerId & WITHOUT passing overtimePolicy/applicationId,
    // using offerText containing 双休 and 合同签 3 年, plus updated probationMonths=6
    const second = await evaluateOfferForAgent(
      principal,
      {
        company: "杭州星河消费品有限公司",
        role: "电商业务分析师",
        offerText: "公司：杭州星河消费品有限公司\n岗位：电商业务分析师\n月薪 18K 13 薪，双休，公积金 12%，合同签 3 年，试用期 6 个月。",
        probationMonths: 6,
      },
      { adapters: harness.adapters },
    );

    expect(second.offerId).toBe(first.offerId);
    expect(harness.offers).toHaveLength(1);
    expect(harness.offers[0].application_id).toBe(6);
    expect(harness.offers[0].overtime_policy).toBe("none");
    expect(harness.offers[0].contract_months).toBe(36);
    expect(harness.offers[0].probation_months).toBe(6);
    expect(second.missingInfo).not.toContain("合同期限");
    expect(second.missingInfo).not.toContain("加班与补偿方式");

    // Third evaluation WITH offerId and explicit override should update the row in DB
    const third = await evaluateOfferForAgent(
      principal,
      {
        offerId: first.offerId,
        monthlySalary: 20,
      },
      { adapters: harness.adapters },
    );
    expect(harness.offers[0].monthly_salary).toBe(20);
    expect(harness.offers[0].application_id).toBe(6);
    expect(harness.offers[0].contract_months).toBe(36);
    expect(third.offerSnapshot?.monthlySalary).toBe(20);
  });

  it("RC-H3: Offer Agent exposes read-only context tools and read_offer_report lists saved offers when offerReportId is omitted", async () => {
    expect(offerAgent.toolNames).toEqual(
      expect.arrayContaining(["search_applications", "get_application_context", "get_profile"]),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/offers")) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              data: [
                { id: 3, company: "杭州星河消费品有限公司", role: "电商业务分析师", application_id: 6, latest_report_id: 5 },
                { id: 4, company: "杭州青禾品牌管理有限公司", role: "商业数据分析师", application_id: 5, latest_report_id: 6 },
              ],
            }),
          };
        }
        return { ok: false, json: async () => ({ success: false }) };
      }) as unknown as typeof fetch,
    );

    const listed = await readOfferReport.handler({});
    expect(listed.success).toBe(true);
    expect(listed.llmSummary).toContain("Offer #3");
    expect(listed.llmSummary).toContain("Offer #4");
  });

  it("RC-H4: compareOffersForAgent persists linked offers into comparison members idempotently unless saveToComparison is false", async () => {
    const mutateApplicationEntity = vi.fn(async (_userId: string, body: Record<string, unknown>) => ({
      success: true,
      entity: { id: Number(body.id) * 10, application_id: Number(body.id), offer_id: Number(body.id) + 10 },
    }));
    const harness = createInMemoryOfferAdapters();
    const principal = { userId: "user-h4" };
    const offerA = await evaluateOfferForAgent(
      principal,
      { company: "星河", role: "业务分析", monthlySalary: 18, monthsPerYear: 13, applicationId: 6 },
      { adapters: harness.adapters },
    );
    const offerB = await evaluateOfferForAgent(
      principal,
      { company: "青禾", role: "数据分析", monthlySalary: 16, monthsPerYear: 12, applicationId: 5 },
      { adapters: harness.adapters },
    );

    const compared = await compareOffersForAgent(
      principal,
      { offerIds: [offerA.offerId, offerB.offerId], saveToComparison: true },
      { repositories: harness.adapters.repositories, mutateApplicationEntity: mutateApplicationEntity as unknown as typeof import("@/lib/server/application-entity-service").mutateApplicationEntity },
    );
    expect(compared.reports).toHaveLength(2);
    expect(compared.comparisonSavedApplicationIds).toEqual([6, 5]);
    expect(mutateApplicationEntity).toHaveBeenCalledTimes(2);
    expect(mutateApplicationEntity).toHaveBeenCalledWith("user-h4", expect.objectContaining({ id: 6, action: "add_comparison" }));
    expect(mutateApplicationEntity).toHaveBeenCalledWith("user-h4", expect.objectContaining({ id: 5, action: "add_comparison" }));
  });

  it("RC-H4b: reports an Offer that cannot be linked instead of silently skipping it", async () => {
    const mutateApplicationEntity = vi.fn(async (_userId: string, body: Record<string, unknown>) => ({
      success: true,
      entity: { id: Number(body.id), application_id: Number(body.id), offer_id: body.offerId ?? null },
    }));
    const harness = createInMemoryOfferAdapters();
    const principal = { userId: "user-h4b" };
    const linked = await evaluateOfferForAgent(
      principal,
      { company: "星河", role: "业务分析", monthlySalary: 18, monthsPerYear: 13, applicationId: 6 },
      { adapters: harness.adapters },
    );
    const unlinked = await evaluateOfferForAgent(
      principal,
      { company: "无投递公司", role: "数据分析", monthlySalary: 16, monthsPerYear: 12 },
      { adapters: harness.adapters },
    );

    const compared = await compareOffersForAgent(
      principal,
      { offerIds: [linked.offerId, unlinked.offerId], saveToComparison: true },
      { repositories: harness.adapters.repositories, mutateApplicationEntity: mutateApplicationEntity as unknown as typeof import("@/lib/server/application-entity-service").mutateApplicationEntity },
    );
    expect(compared.comparisonSavedApplicationIds).toEqual([6]);
    expect(compared.comparisonSkippedOffers).toHaveLength(1);
    expect(compared.comparisonSkippedOffers[0]).toMatchObject({ company: "无投递公司", role: "数据分析" });
  });

  it("RC-H5: offer_evaluation contract accepts compare_offers_deep / generate_offer_hr_question_list, and HR checklist does not repeat known fields", async () => {
    const compareContract = createAgentTaskContract({
      taskType: "offer_evaluation",
      target: "先把星河消费品和青禾品牌管理这两份 Offer 都加入对比列表，再深度对比一下",
    });
    expect(
      evaluateToolGovernance({
        toolName: "compare_offers_deep",
        params: { offerIds: [3, 4], saveToComparison: true },
        taskContract: compareContract,
      }).allowed,
    ).toBe(true);
    const readOnlyCompareContract = createAgentTaskContract({
      taskType: "offer_evaluation",
      target: "只比较不保存这两份 Offer",
      operationPlan: { operation: "query", phase: "respond", writeScope: [] },
      routing: {
        intentConstraints: {
          writePolicy: "forbidden",
          noProfileWrite: false,
          noResumeWrite: false,
          noReferenceResumeWrite: false,
        },
      },
    });
    expect(
      evaluateToolGovernance({
        toolName: "compare_offers_deep",
        params: { offerIds: [3, 4], saveToComparison: true },
        taskContract: readOnlyCompareContract,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateToolGovernance({
        toolName: "compare_offers_deep",
        params: { offerIds: [3, 4], saveToComparison: false },
        taskContract: readOnlyCompareContract,
      }).allowed,
    ).toBe(true);
    const completed = inferCompletedCriteriaFromToolResult(compareContract, {
      toolName: "compare_offers_deep",
      toolSuccess: true,
      data: {
        reports: [{ offerId: 3 }, { offerId: 4 }],
        ranking: [{ offerId: 3 }, { offerId: 4 }],
        comparisonSavedApplicationIds: [6, 5],
      },
      uiPayload: { type: "offer_comparison" },
    });
    const gate = evaluateTaskContractCompletion(compareContract, completed);
    expect(gate.canClaimSuccess).toBe(true);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            id: 5,
            offer_id: 3,
            summary: "星河评估",
            red_flags_json: JSON.stringify([]),
            missing_info_json: JSON.stringify(["用工主体名称", "奖金兑现规则"]),
            hr_questions_json: JSON.stringify(["年终奖/绩效奖金的发放规则和历史兑现情况是什么？"]),
            offer_snapshot_json: JSON.stringify({
              offerId: 3,
              company: "杭州星河消费品有限公司",
              role: "电商业务分析师",
              hasSocialInsurance: true,
              socialInsuranceBaseType: "full_salary",
              housingFundRate: 12,
              probationMonths: 6,
              contractMonths: 36,
              overtimePolicy: "none",
              employmentForm: "direct_hire",
            }),
          },
        }),
      })) as unknown as typeof fetch,
    );

    const hrResult = await generateOfferHRQuestionList.handler({ offerReportId: 5 });
    expect(hrResult.success).toBe(true);
    const checklist = (hrResult.rawData as { fullChecklist: string[] }).fullChecklist;
    expect(checklist.some((q) => /公积金比例是多少/.test(q))).toBe(false);
    expect(checklist.some((q) => /工作时间、加班补偿/.test(q))).toBe(false);
    expect(checklist.some((q) => /年终奖/.test(q))).toBe(true);
    expect(checklist.some((q) => /用工主体/.test(q))).toBe(true);
  });

  it("RC-LX1: explicit Offer accept/decline decision recording routes to manage_application_lifecycle instead of offer_evaluation", () => {
    const lx04 =
      "我已经作出最终决定：接受星河消费品电商业务分析师 Offer，同时我自己主动放弃不接受青禾品牌管理商业数据分析师 Offer，请帮我把这两个决定真实记录下来并回读确认";
    const cmd = detectExplicitWriteCommand(lx04);
    expect(cmd).toMatchObject({
      kind: "manage_application_lifecycle",
      taskType: "general_chat",
      writeScope: ["application"],
    });
    const admission = admitAgentRun({ conversationId: 292, input: { content: lx04 } });
    expect(admission.taskType).toBe("general_chat");
    expect(admission.agentId).toBe("general");
    expect(admission.contract?.writeScope).toContain("application");

    // Evaluation, comparison, and negotiation prompts still stay on offer_evaluation
    expect(detectExplicitWriteCommand("请根据谈薪后的新条件重新评估星河消费品的 Offer 并对比青禾")).toBeNull();
    expect(detectExplicitWriteCommand("比较后我该接受哪个 Offer，能给我建议吗？")).toBeNull();
    expect(detectExplicitWriteCommand("如果我接受星河 Offer 会有什么风险？先不用记录")).toBeNull();
  });
});
