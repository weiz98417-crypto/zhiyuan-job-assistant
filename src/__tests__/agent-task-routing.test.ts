import { describe, expect, it } from "vitest";
import { inferAgentTaskType, isResumeReadOnlyIntent, routeAgentTask } from "@/lib/agent/task-routing";
import { getGuidedSwitchDecision, inferRequestedTaskFromText, isBaseResumeDraftRequest, isResumeIntakeAnswer, startOrContinueGuidedSession } from "@/lib/agent/guided-session-state";
import { resolveIntentEnvelope } from "@/lib/agent/intent-envelope";
import {
  createAgentTaskContract,
  inferCompletedCriteriaFromToolResult,
  resolveTaskContractRunOutcome,
} from "@/lib/agent/task-contract";
import type { ImageIntakeResult } from "@/lib/agent/image-intake";

describe("agent task routing", () => {
  it.each([
    "没有，我还没有具体在招岗位、心仪公司，也没有简历。请先基于我们已经聊过的经历和限制，给2到3个值得验证的方向，每个分清已有证据、可迁移的贡献、门槛、未知与反证。也请用已有经历检验‘运营支持没优势、快27岁转行太晚’这个担心，给一周8小时内可做的小验证；我现在26岁。不必替我选主方向，未验证的能力不要当成事实，仍只在本对话使用。",
    "我没有简历，先帮我探索方向；我现在26岁。",
    "我现在没有简历，先探索职业方向。",
    "我的简历还没有准备好，我现在26岁。",
    "不要读取我的简历，请继续自我定位。",
    "不用查看当前简历，先继续方向探索。",
  ])("keeps negative resume mentions in positioning: %s", (content) => {
    expect(inferRequestedTaskFromText(content)).not.toBe("resume_query");
    expect(isResumeReadOnlyIntent(content)).toBe(false);
    const decision = routeAgentTask({
      agentId: "profile",
      content,
      activeTask: startOrContinueGuidedSession({ taskType: "career_positioning_guidance" }),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(false);
  });

  it("keeps zero-start intake answers in resume_query during collection", async () => {
    const envelope = await resolveIntentEnvelope({
      content: "学历是本科，学位我没有，不写；在校期间没有奖学金、学生工作、竞赛或课程项目，跳过不硬凑；学校城市不写。",
      messages: [
        { role: "assistant", content: "联系方式收到，我先记在这轮对话里。接着是教育这一块，确认一下就行；答完这三条，我们就进工作经历。" },
      ],
    });
    expect(envelope.kind).toBe("resolved");
    expect(envelope.envelope.primaryTask).toBe("resume_query");
    expect(envelope.envelope.audit.join("|")).toContain("zero_start_intake_continuation");
  });

  it("routes base CV draft generation to resume_edit instead of zero-start intake", () => {
    const content = "请生成第一份通用基础CV草稿，不需要定向JD；包含教育、工作、两个项目和技能。先给可恢复的草稿让我审阅，不直接应用。";
    expect(isBaseResumeDraftRequest(content)).toBe(true);
    expect(inferRequestedTaskFromText(content)).toBe("resume_edit");
  });

  it("recognizes zero-start intake answers without treating them as resume reads", () => {
    expect(isResumeIntakeAnswer("手机号：00000000000；邮箱：lincheng.qa@example.invalid；现居城市：杭州；求职意向城市：杭州优先、宁波备选。")).toBe(true);
    expect(isResumeIntakeAnswer("日常对接就是商家工单整理、Excel 周报、SQL 查询和跨部门需求沟通；Python 和 React 都写，保留「无经验 / 入门学习」的边界。")).toBe(true);
    expect(isResumeIntakeAnswer("读取我的简历")).toBe(false);
    expect(isResumeIntakeAnswer("把技能部分改成精通 SQL")).toBe(false);
  });

  it("routes a zero-start first CV request and requires a switch confirmation", () => {
    const content = "这是我的第一份简历，目前没有旧CV也没有目标JD，请根据已确认经历整理，缺必要字段逐项问我，不要让我先去别页手工建简历。";
    expect(inferRequestedTaskFromText(content)).toBe("resume_query");
    const activeTask = startOrContinueGuidedSession({ taskType: "career_positioning_guidance" });
    const decision = getGuidedSwitchDecision({ content, activeTask, requestedTaskType: "resume_query" });
    expect(decision.requestedTaskType).toBe("resume_query");
    expect(decision.shouldAskConfirmation).toBe(true);
    const confirmed = getGuidedSwitchDecision({
      content: "确认切换到简历查询", activeTask, requestedTaskType: "resume_query",
    });
    expect(confirmed.shouldAskConfirmation).toBe(false);
    expect(confirmed.requestedTaskType).toBe("resume_query");
  });

  it.each([
    "读回刚保存的目标、底线和技能限定。",
    "请用 get_profile 读取求职画像，并读回其中已保存的目标、求职条件和技能字段。",
  ])("routes profile read-back to positioning instead of resume or profile write: %s", (content) => {
    expect(inferRequestedTaskFromText(content)).toBe("career_positioning_guidance");
  });

  it.each([
    "读取我的简历",
    "我现在的简历是什么",
    "我没有简历草稿，但请读取我的履历。",
    "不要读取我的简历草稿；请查询当前履历。",
    "能不能查看我的简历？",
  ])("requires confirmation for a positive resume query: %s", (content) => {
    expect(inferRequestedTaskFromText(content)).toBe("resume_query");
    expect(isResumeReadOnlyIntent(content)).toBe(true);
    const decision = routeAgentTask({
      agentId: "profile",
      content,
      activeTask: startOrContinueGuidedSession({ taskType: "career_positioning_guidance" }),
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("简历查询");
  });

  it("keeps direction comparison in positioning when a candidate role contains the word analysis", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "请基于现有经历给我2到3个值得验证的方向，分别列证据、门槛、未知和反证；我在比较产品协作或数据运营分析岗位，但不要替我选主方向。",
      activeTask: {
        taskId: "positioning-direction-comparison",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "waiting_user",
        startedAt: "2026-11-06T00:00:00.000Z",
        lastUpdatedAt: "2026-11-06T00:01:00.000Z",
      },
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(false);
  });
  it.each([
    ["请给我一份三步求职行动计划", "general_chat"],
    ["帮我做自我定位", "career_positioning_guidance"],
    ["读取我的简历", "resume_query"],
    ["优化我的简历", "resume_edit"],
    ["帮我评估这个 JD：负责 AI 产品规划", "jd_evaluation"],
    ["帮我评估这个 Offer，月薪 30k", "offer_evaluation"],
    ["开始模拟面试", "interview_coaching"],
    ["更新我的求职画像", "profile_update"],
    ["把这份优秀简历保存为参考简历", "reference_resume_save"],
    ["导出这份报告 PDF", "file_export"],
    ["帮我找 3 个杭州 AI 产品经理岗位", "job_search"],
  ] as const)("routes default-agent intent %s to %s", (content, expectedTaskType) => {
    const decision = routeAgentTask({ agentId: "general", content });

    expect(decision.taskType).toBe(expectedTaskType);
  });

  it("routes ordinary chat through the durable read-only runtime", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "请给我一份三步求职行动计划",
    });

    expect(decision.taskType).toBe("general_chat");
    expect(decision.contractPolicy).toBe("read_only");
    expect(decision.memoryTask).toBe("general_chat");
    expect(decision.auditSummary).toBe("general:durable_chat");
  });

  it("preserves reference saving when the user forbids writing their own CV", () => {
    const decision = routeAgentTask({ agentId: "general", content: "保存这份第三方参考简历，不要写入我的简历" });
    expect(decision.taskType).toBe("reference_resume_save");
    expect(decision.allowedTools).toContain("save_reference_resume");
    expect(decision.allowedTools).not.toContain("import_resume");
  });

  it("does not route self-positioning guidance into profile write contracts", () => {
    expect(inferAgentTaskType({
      agentId: "profile",
      content: "帮我做自我定位",
    })).toBe("career_positioning_guidance");
    expect(inferAgentTaskType({
      agentId: "profile",
      content: "我很迷茫，不知道自己适合什么方向",
    })).toBe("career_positioning_guidance");
  });

  it("routes self-positioning from the default agent without contract blocking", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "帮我做自我定位",
    });
    expect(decision.taskType).toBe("career_positioning_guidance");

    const contract = createAgentTaskContract({
      taskType: decision.taskType!,
      target: "帮我做自我定位",
    });
    const completedCriteria = [
      ...inferCompletedCriteriaFromToolResult(contract, {
        toolName: "self_positioning",
        toolSuccess: true,
        data: { stage: 1 },
      }),
      "next question or guidance response generated",
    ];
    const outcome = resolveTaskContractRunOutcome(contract, completedCriteria, {
      hasAssistantResponse: true,
      hasUserVisibleArtifact: false,
    });

    expect(outcome.status).toBe("succeeded");
    expect(outcome.gate.unmetCriteria).not.toContain("answer generated");
  });

  it("keeps explicit profile write intents under verified profile update contracts", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "根据刚才的对话更新我的求职画像",
    });
    expect(decision.taskType).toBe("profile_update");
    expect(decision.contractPolicy).toBe("high_risk_verified_write");
    expect(decision.memoryTask).toBe("profile_growth");
    expect(decision.allowedTools).toContain("mine_profile");
  });

  it("keeps other durable task routing intact", () => {
    expect(inferAgentTaskType({
      agentId: "evaluate",
      content: "帮我评估这个 JD",
    })).toBe("jd_evaluation");
    expect(inferAgentTaskType({
      agentId: "profile",
      content: "把这份简历保存为 AI 产品经理优秀简历",
    })).toBe("reference_resume_save");
  });

  it("routes clear job discovery requests to job_search with governed tools", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "帮我找上海 AI 产品经理岗位，先扫一批 JD",
    });

    expect(decision.taskType).toBe("job_search");
    expect(decision.contractPolicy).toBe("verified_write");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.allowedTools).toContain("scan_portals");
    expect(decision.allowedTools).toContain("search_jobs");
  });

  it("asks one clarification for vague job discovery requests", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "帮我找岗位",
    });

    expect(decision.taskType).toBe("job_search");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("岗位关键词");
    expect(decision.allowedTools).toContain("scan_portals");
  });

  it("does not confuse JD evaluation with job discovery", () => {
    const decision = routeAgentTask({
      agentId: "evaluate",
      content: "帮我评估这个 JD",
    });

    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.allowedTools).toContain("evaluate_jd_full");
  });

  it("routes change-batch requests to job_search without creating a vague new scan route", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "换一批",
    });

    expect(decision.taskType).toBe("job_search");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.auditSummary).toBe("intent:job_search:next_batch");
  });

  it("routes current-resume read questions to a read-only resume query contract", () => {
    const decision = routeAgentTask({
      agentId: "resume",
      content: "我现在的简历是什么",
    });

    expect(decision.taskType).toBe("resume_query");
    expect(decision.contractPolicy).toBe("read_only");
    expect(decision.memoryTask).toBe("general_chat");
    expect(decision.allowedTools).toContain("read_file");
    expect(decision.allowedTools).not.toContain("apply_resume_edit_proposal");
  });

  it("keeps explicit resume edits under verified write contracts", () => {
    const decision = routeAgentTask({
      agentId: "resume",
      content: "帮我优化并修改这份简历",
    });

    expect(decision.taskType).toBe("resume_edit");
    expect(decision.contractPolicy).toBe("high_risk_verified_write");
    expect(decision.allowedTools).toContain("create_resume_edit_proposal");
  });

  it.each([
    "基于这个 JD 生成简历提案，只出草稿、不写入",
    "不要覆盖当前简历，只生成修改提案",
  ])("routes non-writing resume proposals to the draft workflow: %s", (content) => {
    const decision = routeAgentTask({ agentId: "general", content });

    expect(decision.taskType).toBe("resume_edit");
    expect(decision.auditSummary).toBe("intent:resume_edit:proposal_only");
    expect(decision.allowedTools).toContain("create_resume_edit_proposal");
  });

  it("keeps an explicit resume proposal ahead of a conflicting envelope task", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "基于这个 JD 为个人概述生成一份简历修改提案，只出草稿，不写入当前简历",
      envelopeTask: "jd_evaluation",
    });

    expect(decision.taskType).toBe("resume_edit");
    expect(decision.auditSummary).toContain("envelope_override:jd_evaluation");
  });

  it("keeps the production proposal wording out of the JD evaluation contract", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "基于刚才的 JD 和匹配诊断，为“个人概述”生成一份简历修改提案，只出草稿，不写入或覆盖当前简历。",
      envelopeTask: "jd_evaluation",
    });

    expect(decision.taskType).toBe("resume_edit");
    expect(decision.auditSummary).toBe("intent:resume_edit:proposal_only:envelope_override:jd_evaluation");
    expect(decision.allowedTools).toContain("get_recent_jd_context");
    expect(decision.allowedTools).toContain("optimize_resume_section");
    expect(decision.allowedTools).not.toContain("evaluate_jd_full");
  });

  it("routes matching JD image requests into JD evaluation", () => {
    const imageIntake: ImageIntakeResult = {
      documentType: "jd",
      confidence: 0.92,
      quality: "clear",
      extractedText: "数据产品经理岗位职责：负责数据产品规划、需求分析、数据看板、BI 指标体系和跨团队协作。",
    };

    const decision = routeAgentTask({
      agentId: "general",
      content: "帮我评估这个 JD",
      imageIntake,
    });

    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.contractPolicy).toBe("high_risk_verified_write");
    expect(decision.allowedTools).toContain("evaluate_jd_full");
    expect(decision.requiresClarification).toBe(false);
  });

  it("asks clarification when JD text conflicts with an Offer image", () => {
    const imageIntake: ImageIntakeResult = {
      documentType: "offer",
      confidence: 0.91,
      quality: "clear",
      extractedText: "录用 Offer：月薪 30000，年终奖 2 个月，试用期 6 个月，五险一金按实际工资缴纳。",
    };

    const decision = routeAgentTask({
      agentId: "general",
      content: "帮我评估这个 JD",
      imageIntake,
    });

    expect(decision.taskType).toBe("offer_evaluation");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.blockedReason).toContain("不一致");
    expect(decision.allowedTools).toContain("evaluate_offer");
  });

  it("routes matching Offer image requests into Offer evaluation", () => {
    const imageIntake: ImageIntakeResult = {
      documentType: "offer",
      confidence: 0.93,
      quality: "clear",
      extractedText: "正式 Offer：岗位 AI 产品经理，月薪 30000，13 薪，试用期 3 个月，地点深圳。",
    };

    const decision = routeAgentTask({
      agentId: "general",
      content: "帮我评估这个 Offer",
      imageIntake,
    });

    expect(decision.taskType).toBe("offer_evaluation");
    expect(decision.contractPolicy).toBe("high_risk_verified_write");
    expect(decision.allowedTools).toContain("evaluate_offer");
  });

  it("creates a durable read-only Run for saved-report HR question handoff", () => {
    const decision = routeAgentTask({
      agentId: "offer",
      content: "Please use offerReportId=12 and call generate_offer_hr_question_list. Do not re-evaluate the Offer.",
    });

    expect(decision.taskType).toBe("general_chat");
    expect(decision.contractPolicy).toBe("read_only");
    expect(decision.allowedTools).toContain("generate_offer_hr_question_list");
    expect(decision.auditSummary).toBe("agent:offer:saved_report_assist");
  });

  it("creates a durable read-only Run for saved-report negotiation handoff", () => {
    const decision = routeAgentTask({
      agentId: "offer",
      content: "Please use offerReportId=12 and call generate_offer_negotiation_strategy. Do not re-evaluate the Offer.",
    });

    expect(decision.taskType).toBe("general_chat");
    expect(decision.contractPolicy).toBe("read_only");
    expect(decision.allowedTools).toContain("generate_offer_negotiation_strategy");
    expect(decision.auditSummary).toBe("agent:offer:saved_report_assist");
  });

  it("routes resume screenshots to read-only diagnosis instead of JD or Offer evaluation", () => {
    const imageIntake: ImageIntakeResult = {
      documentType: "resume",
      confidence: 0.9,
      quality: "clear",
      extractedText: "个人简历：5 年 C 端产品经验，海外社交和 AI 应用方向，负责用户增长、需求分析和产品迭代。",
    };

    const decision = routeAgentTask({
      agentId: "general",
      content: "这是我的简历截图，帮我看一下",
      imageIntake,
    });

    expect(decision.taskType).toBe("resume_diagnosis");
    expect(decision.contractPolicy).toBe("read_only");
    expect(decision.allowedTools).not.toContain("read_file");
    expect(decision.allowedTools).not.toContain("evaluate_jd_full");
    expect(decision.allowedTools).not.toContain("evaluate_offer");
  });

  it("keeps resume screenshot OCR failure recoverable in the same diagnosis task", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "评估这份简历，不要修改",
      imageIntake: {
        documentType: "resume",
        confidence: 0,
        quality: "unreadable",
        extractedText: "",
        reason: "OCR timeout",
      },
    });

    expect(decision.taskType).toBe("resume_diagnosis");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("当前对话");
    expect(decision.clarificationQuestion).toContain("粘贴简历文字");
  });

  it("keeps image-only follow-up in the active resume diagnosis", () => {
    const decision = routeAgentTask({
      agentId: "resume",
      content: "请看这张清晰截图",
      hasImages: true,
      activeTask: {
        taskId: "resume-diagnosis-run",
        taskType: "resume_diagnosis",
        agentId: "resume",
        status: "waiting_user",
        startedAt: "2026-09-23T00:00:00.000Z",
        lastUpdatedAt: "2026-09-23T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("resume_diagnosis");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.contractPolicy).toBe("read_only");
  });

  it("routes self-positioning to guidance contract with guide/read tools only", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "帮我做自我定位",
    });

    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.contractPolicy).toBe("guidance");
    expect(decision.memoryTask).toBe("profile_growth");
    expect(decision.allowedTools).toContain("self_positioning");
    expect(decision.allowedTools).toContain("get_profile");
  });

  it("keeps short follow-up answers inside active self-positioning", () => {
    const decision = routeAgentTask({
      agentId: "offer",
      content: "1. 可以",
      activeTask: {
        taskId: "guided-1",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "waiting_user",
        phase: "expectation",
        expectedInput: "回答当前自我定位问题",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.auditSummary).toContain("guided:career_positioning_guidance:locked");
    expect(decision.allowedTools).toContain("self_positioning");
    expect(decision.allowedTools).not.toContain("evaluate_offer");
  });

  it("asks clarification for symbol-only input inside an active JD evaluation", () => {
    const decision = routeAgentTask({
      agentId: "evaluate",
      content: "+",
      activeTask: {
        taskId: "jd-eval-1",
        taskType: "jd_evaluation",
        agentId: "evaluate",
        status: "waiting_user",
        phase: "active",
        expectedInput: "继续当前任务",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("我只看到“+”");
    expect(decision.auditSummary).toContain("non_semantic_input");
    expect(decision.allowedTools).toContain("evaluate_jd_full");
  });

  it("asks clarification for symbol-only input in the evaluate agent", () => {
    const decision = routeAgentTask({
      agentId: "evaluate",
      content: "+",
    });

    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("JD 评估");
    expect(decision.auditSummary).toBe("agent:evaluate:non_semantic_input");
  });

  it("asks confirmation before switching away from active self-positioning", () => {
    const decision = routeAgentTask({
      agentId: "offer",
      content: "先评估一下这个 offer",
      activeTask: {
        taskId: "guided-2",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "active",
        phase: "deep_dive",
        expectedInput: "回答当前自我定位问题",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("切换到「Offer 评估」");
    expect(decision.allowedTools).not.toContain("evaluate_offer");
  });

  it("asks confirmation before switching from active guidance to resume query", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "我现在的简历是什么",
      activeTask: {
        taskId: "guided-resume-query",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "active",
        phase: "deep_dive",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.clarificationQuestion).toContain("简历查询");
    expect(decision.allowedTools).not.toContain("apply_resume_edit_proposal");
  });

  it("routes confirmed switches from active guidance to resume query", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "确认切换到简历查询",
      activeTask: {
        taskId: "guided-resume-query-confirmed",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "active",
        phase: "deep_dive",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("resume_query");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.contractPolicy).toBe("read_only");
  });

  it("routes confirmed switches to the requested task", () => {
    const decision = routeAgentTask({
      agentId: "offer",
      content: "确认切换到 offer 评估",
      activeTask: {
        taskId: "guided-3",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "active",
        phase: "deep_dive",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("offer_evaluation");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.allowedTools).toContain("evaluate_offer");
  });

  it("blocks confirmed switches that are absent from the shared journey graph", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "确认切换到岗位发现",
      activeTask: {
        taskId: "offer-1",
        taskType: "offer_evaluation",
        agentId: "offer",
        status: "waiting_user",
        startedAt: "2026-08-26T00:00:00.000Z",
        lastUpdatedAt: "2026-08-26T00:00:00.000Z",
      },
    });
    expect(decision.taskType).toBe("offer_evaluation");
    expect(decision.requiresClarification).toBe(true);
    expect(decision.blockedReason).toContain("illegal task transition");
  });

  it("routes short evaluate replies from JD image clarification into JD evaluation instead of the stale profile lock", () => {
    const decision = routeAgentTask({
      agentId: "profile",
      content: "评估",
      activeTask: {
        taskId: "career-positioning-image-clarification",
        taskType: "career_positioning_guidance",
        agentId: "profile",
        status: "waiting_user",
        phase: "image_intent_clarification",
        expectedInput: "我识别到这像是 JD 截图。你要我先评估，还是先帮你提取关键内容？",
        documentType: "jd",
        imageRoute: "clarify_intent",
        source: "image_clarification",
        sourceText: "数据产品经理岗位职责：负责需求调研、AI解决方案、SQL、BI数据产品。",
        startedAt: "2026-06-16T00:00:00.000Z",
        lastUpdatedAt: "2026-06-16T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("jd_evaluation");
    expect(decision.requiresClarification).toBe(false);
    expect(decision.auditSummary).toContain("guided:image_clarification:confirmed");
    expect(decision.allowedTools).toContain("evaluate_jd_full");
    expect(decision.allowedTools).not.toContain("self_positioning");
  });

  it("keeps interview next-question turns inside active interview coaching", () => {
    const decision = routeAgentTask({
      agentId: "general",
      content: "下一题呗",
      activeTask: {
        taskId: "interview-1",
        taskType: "interview_coaching",
        agentId: "interview",
        status: "waiting_user",
        phase: "one_question_loop",
        expectedInput: "回答当前面试题或要求下一题",
        startedAt: "2026-06-15T00:00:00.000Z",
        lastUpdatedAt: "2026-06-15T00:01:00.000Z",
      },
    });

    expect(decision.taskType).toBe("interview_coaching");
    expect(decision.contractPolicy).toBe("verified_write");
    expect(decision.allowedTools).toContain("generate_interview_questions");
  });
});

describe("EXEC-002/003：定位会话任务锁", () => {
  const activePositioning = {
    taskId: "positioning-694",
    taskType: "career_positioning_guidance" as const,
    agentId: "profile",
    status: "waiting_user" as const,
    phase: "career_direction_discovery",
    expectedInput: "回答当前自我定位问题",
    startedAt: "2026-11-16T09:48:52.005Z",
    lastUpdatedAt: "2026-11-16T09:48:52.006Z",
  };

  it("keeps an experience answer in positioning even when the client hint says interview", () => {
    const decision = routeAgentTask({
      agentId: "interview",
      content: "严格说，过去半年没有特别典型的新项目，主要在处理离职和调整。要说投入，是 2024 年 3 到 6 月做商家服务周报流程改进那段时间：我访谈了 3 位使用者、参与梳理需求，自己用 Excel 和 SQL 核对口径，看到大家说的口径从对不上到能对上，很有成就感。不过正式系统是开发同事上线的，我不是独立主导研发。",
      activeTask: activePositioning,
    });

    expect(decision.taskType).toBe("career_positioning_guidance");
  });

  it("does not treat a bare next-question phrase as an interview switch outside interview", () => {
    expect(inferRequestedTaskFromText("下一题")).not.toBe("interview_coaching");
    const decision = routeAgentTask({
      agentId: "interview",
      content: "下一题",
      activeTask: activePositioning,
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
  });

  it("keeps an explicit cancel with a task mention in the active positioning task", () => {
    const decision = routeAgentTask({
      agentId: "interview",
      content: "取消当前自我定位",
      activeTask: activePositioning,
    });
    expect(decision.taskType).toBe("career_positioning_guidance");
  });
});
