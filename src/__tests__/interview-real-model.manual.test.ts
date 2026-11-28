import { describe, expect, it } from "vitest";
import { getDataRepositories } from "@/lib/data-repositories";
import { handleInterviewSessionTurnForAgent, startInterviewSessionForAgent } from "@/lib/server/interview-analysis-service";

const enabled = process.env.RUN_REAL_INTERVIEW === "1";
const answers = [
  "我叫张小明，5年互联网产品经验，其中3年AI应用产品经验。最相关的经历是在星海科技负责企业知识库和智能客服，主导知识库MVP，服务120家企业试点，把知识命中率从68%提升到86%，并设计引用与权限方案。我的优势是把业务问题转成可落地产品方案，并用试点数据验证效果。",
  "我选择AI产品经理，是因为我既做过数据产品，也做过企业知识库和智能客服，能把用户研究、产品设计、跨团队协作和数据评测串起来。我不想走算法或前端开发路线，Python完全不会也没在学，React只是入门；我更擅长定义AI能力边界、验收口径和用户体验。",
  "企业知识库项目的背景是内部员工查制度和项目资料耗时，答案经常不准确或无法追溯。我作为产品负责人，目标是做出一个敢用的知识库问答产品。我和算法、研发、交付团队一起，把问题定义、检索引用权限和效果验收做成一个10周MVP。",
  "我先梳理了300多条真实问题，按意图和知识类型分类，再定义检索结果页、引用溯源和权限交互。算法团队负责召回与重排实现，我负责产品策略、评测口径和验收标准。我们通过需求评审、灰度发布和效果复盘机制对齐三方目标。",
  "试点范围是120家企业客户，知识命中率从68%到86%，人工转接率下降24%，平均处理时长从6.5分钟降到4.1分钟。这些数字来自试点团队周报，未经第三方审计，不能外推成全公司收益。项目试点部门周均查询4200次，问题解决率82%。",
  "做得不足的是没有验证跨行业泛化，也没有把SQL/BI分析的具体使用场景写进简历。如果重做，我会更早建立跨行业样本和评测集，并保留每次策略调整前后的数据，让效果变化更容易归因。",
  "一次典型冲突是算法团队想继续优化指标，交付团队希望按时上线。我没有二选一，而是先统一验收标准：哪些指标是上线门槛，哪些可以进入灰度后优化，并明确回滚条件。最终MVP按期上线，后续迭代按同一套口径推进。",
  "我会用SQL做join和group by级别的取数与口径核对，但目前没有复杂窗口函数或调优经验。简历里缺少一次具体的SQL分析案例，我不会编造。如果需要，我会提前准备一个真实发生过的数据排查过程，说明取了什么数据、发现什么问题、推动什么改动。",
  "我会从问题集、标注口径、引用正确性、权限越权、未命中类型和人工抽检几个维度评估RAG。产品侧负责定义指标和验收样本，算法侧负责实现召回重排。命中率不是唯一指标，还要看问题解决率、用户是否采纳引用答案，以及错误答案的成本。",
  "我想了解这个岗位的汇报关系、团队规模、未来6到12个月最重要的业务目标，以及AI能力建设中产品与算法的分工。另外我会确认社保公积金基数、用工主体、合同期限、加班补偿和奖金兑现规则，再决定是否接受Offer。",
];

describe.runIf(enabled)("real-model interview lifecycle", () => {
  it("records ten scored main answers with rubric feedback and a recap", async () => {
    const userId = process.env.QA_USER_ID;
    if (!userId) throw new Error("QA_USER_ID is required");
    const principal = { userId };
    let result: any = await startInterviewSessionForAgent(principal, {
      company: "真实模型面试", role: "AI 产品经理", requestKey: crypto.randomUUID(),
      jdText: "负责AI产品规划、需求分析、数据产品设计与跨团队落地。要求五年以上产品经验，熟悉大模型应用。",
      cvText: "张小明，5年产品经验，负责企业知识库和智能客服，知识命中率从68%提升到86%。",
    });
    const sessionId = result.sessionId;
    let mainIndex = 0;
    for (let turn = 0; turn < 30 && mainIndex < 10; turn += 1) {
      result = await handleInterviewSessionTurnForAgent(principal, {
        sessionId, requestKey: crypto.randomUUID(),
        answer: result.action === "followup" ? `补充具体行动：我负责梳理问题、制定验收口径并协调算法与研发，本人固定周报从5小时降到2小时，结果已用同一批问题复核。` : answers[mainIndex++],
      });
      expect(result.readBackVerified).toBe(true);
    }
    if (mainIndex < 10) result = await handleInterviewSessionTurnForAgent(principal, { sessionId, requestKey: crypto.randomUUID(), answer: "结束面试" });
    const row = await getDataRepositories().sessions.get(Number(sessionId), userId);
    const state = typeof row?.interview_state_json === "string" ? JSON.parse(row.interview_state_json) : row?.interview_state_json;
    expect(state.answers).toHaveLength(10);
    expect(state.answers.every((answer: any) => typeof answer.score === "number" && answer.rubric && answer.feedback)).toBe(true);
    expect(state.status).toBe("completed");
    expect(result.summary || state.recap).toBeTruthy();
  }, 900_000);
});
