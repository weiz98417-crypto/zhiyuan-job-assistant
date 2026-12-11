import type { ToolDefinition, ToolExecutionContext, ToolResult } from "./types";
import { bandLabel } from "@/lib/agent/knowledge/registry/band-labels";
import type { InterviewQuestion, AnswerScore, CoachMode } from "@/types";
import { COACH_MODES } from "@/types";
import { fetchAgentMemoryContext } from "./memory-helpers";
import {
  generateInterviewQuestionsForAgent,
  readDurableInterviewQuestionForAgent,
  scoreInterviewAnswerForAgent,
} from "@/lib/server/interview-analysis-service";

function categoryForDurablePhase(phase: string): InterviewQuestion["category"] {
  if (phase === "intro" || phase === "behavioral" || phase === "reverse") return "behavioral";
  if (phase === "tech") return "technical";
  return "case-study";
}

async function generateHandler(
  params: Record<string, unknown>,
  executionContext?: ToolExecutionContext,
): Promise<ToolResult> {
  const jdText = String(params.jdText || "");
  const cvText = String(params.cvText || "");
  const company = String(params.company || "");
  const role = String(params.role || "");
  const mode = (params.mode || "behavioral") as CoachMode;
  const requestedCount = Number(params.count) || 1;
  const count = Math.max(1, Math.min(requestedCount, 1));

  if (executionContext) {
    // G-07：已有进行中的 durable 面试时只返回该会话的当前题，避免出现两套题目源。
    const durable = executionContext.conversationId == null
      ? undefined
      : await readDurableInterviewQuestionForAgent(executionContext.principal, executionContext.conversationId)
        .catch(() => undefined);
    if (durable) {
      const resolvedCompany = company || durable.company;
      const resolvedRole = role || durable.role;
      const question: InterviewQuestion = {
        category: categoryForDurablePhase(durable.phase),
        question: durable.question,
        context: "本场模拟面试已开始，这是当前唯一的待回答题目。",
        storyHint: "按 STAR 结构直接回答本题；答完后系统会给出四维度反馈并推进到下一题。",
        source: "general",
      };
      return {
        success: true,
        data: {
          questions: [question],
          company: resolvedCompany,
          role: resolvedRole,
          mode,
          count: 1,
          durable: true,
          sessionId: durable.sessionId,
        },
        llmSummary: `本会话已有进行中的模拟面试（会话 ${durable.sessionId}），当前题已由面试会话确定：「${durable.question}」。直接展示这一题并等待用户回答，不要重新出题，也不要再调用 start_interview_session。`,
        uiPayload: { type: "interview_questions", questions: [question], company: resolvedCompany, role: resolvedRole },
        rawData: { questions: [question], durable: true, sessionId: durable.sessionId },
      };
    }
    try {
      const result = await generateInterviewQuestionsForAgent(executionContext.principal, {
        jdText,
        cvText,
        company,
        role,
        mode,
        count,
      }, { signal: executionContext.signal });
      return {
        success: true,
        data: {
          ...result,
          count: result.questions.length,
          planSnapshotSeed: { jdText, cvText, company, role, mode },
        },
        llmSummary: `已生成 ${result.questions.length} 道面试题，面向 ${company || "目标公司"} ${role || "目标岗位"}。真实模拟模式每轮只展示 1 道题，并等待用户回答。`,
        uiPayload: { type: "interview_questions", ...result },
        rawData: result,
      };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: `出题失败: ${error instanceof Error ? error.message : "未知错误"}`,
        errorCategory: "transient",
        recoverable: true,
      };
    }
  }

  try {
    const memoryContext = await fetchAgentMemoryContext({
      task: "interview_coaching",
      agentId: "interview",
      query: `${company} ${role}\n${jdText.slice(0, 900)}\n${cvText.slice(0, 900)}`,
      budgetChars: 1100,
      semanticTopK: 5,
    });
    const cvTextWithMemory = [
      cvText,
      memoryContext?.llmSummary ? `Long-term memory context:\n${memoryContext.llmSummary}` : "",
    ].filter(Boolean).join("\n\n");

    const res = await fetch("/api/agent/coach/generate-questions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jdText,
        cvText: cvTextWithMemory,
        company,
        role,
        mode,
        count,
      }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { success: false, data: null, error: err.error || `出题失败 (${res.status})` };
    }

    const json = await res.json();
    if (!json.success || !json.data) {
      return { success: false, data: null, error: json.error || "出题返回为空" };
    }

    const generatedQuestions = json.data.questions as InterviewQuestion[];
    const questions = generatedQuestions.slice(0, 1);
    return {
      success: true,
      data: {
        questions,
        company,
        role,
        mode,
        count: questions.length,
        memoryContext,
        planSnapshotSeed: { jdText, cvText, company, role, mode },
      },
      llmSummary: `已生成 ${questions.length} 道面试题，面向 ${company || "目标公司"} ${role || "目标岗位"}。真实模拟模式每轮只展示 1 道题，并等待用户回答。`,
      uiPayload: { type: "interview_questions", questions, company, role, mode, memoryContext },
    };
  } catch (err) {
    return { success: false, data: null, error: `出题失败: ${err instanceof Error ? err.message : "未知错误"}` };
  }
}

function generateFormat(result: ToolResult): string {
  if (!result.success) return `出题失败: ${result.error}`;
  const d = result.data as { questions?: InterviewQuestion[]; company?: string; role?: string; count?: number } | null;
  if (!d?.questions?.length) return "未生成题目";

  const catLabel: Record<string, string> = {
    behavioral: "行为面试",
    technical: "技术/专业",
    "case-study": "案例分析",
    culture: "文化匹配",
  };
  const items = d.questions.map((q, i) => {
    const cat = catLabel[q.category] || q.category;
    return `  ${i + 1}. [${cat}] ${q.question}\n     出题依据: ${q.context.slice(0, 80)}\n     准备方向: ${q.storyHint.slice(0, 80)}${q.weaknessNote ? "\n     注意: " + q.weaknessNote : ""}`;
  });

  return `${d.company || ""} ${d.role || ""}（${d.count || items.length} 道）\n\n${items.join("\n\n")}`;
}

async function scoreHandler(
  params: Record<string, unknown>,
  executionContext?: ToolExecutionContext,
): Promise<ToolResult> {
  const question = String(params.question || "");
  const answer = String(params.answer || "");
  const mode = (params.mode || "behavioral") as CoachMode;
  const context = String(params.context || "");

  if (!question || !answer) {
    return { success: false, data: null, error: "请提供题目 question 和回答 answer" };
  }

  if (executionContext) {
    try {
      const result = await scoreInterviewAnswerForAgent(executionContext.principal, {
        question,
        answer,
        mode,
        context,
        family: String(params.family || "") || undefined,
      }, { signal: executionContext.signal });
      return {
        success: true,
        data: {
          ...result.score,
          memoryContext: result.memoryContext,
          memoryWriteback: result.memoryWriteback,
          readBackVerified: result.memoryWriteback.readBackVerified,
        },
        uiPayload: {
          type: "interview_score",
          ...result.score,
          memoryWriteback: result.memoryWriteback,
          readBackVerified: result.memoryWriteback.readBackVerified,
        },
        rawData: result,
      };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: `评分失败: ${error instanceof Error ? error.message : "未知错误"}`,
        errorCategory: "transient",
        recoverable: true,
      };
    }
  }

  try {
    const memoryContext = await fetchAgentMemoryContext({
      task: "interview_coaching",
      agentId: "interview",
      query: `${question}\n${answer}\n${context}`,
      budgetChars: 800,
      semanticTopK: 4,
    });
    const contextWithMemory = [
      context,
      memoryContext?.llmSummary ? `Long-term memory context:\n${memoryContext.llmSummary}` : "",
    ].filter(Boolean).join("\n\n");

    const res = await fetch("/api/agent/coach/score-answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        answer,
        mode,
        context: contextWithMemory,
      }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { success: false, data: null, error: err.error || `评分失败 (${res.status})` };
    }

    const json = await res.json();
    if (!json.success || !json.data) {
      return { success: false, data: null, error: json.error || "评分返回为空" };
    }

    const score = json.data as AnswerScore;
    // Spec 26（ADR-0042）：单场分数不再直写记忆（原 writeCandidateAgentMemory 路径已删）；
    // 弱项跨 ≥3 场趋势由服务端 interview-trend 提炼候选事实，用户确认后才激活。
    const memoryWriteback = {
      status: "skipped" as const,
      success: false,
      readBackVerified: false,
      note: "Spec 26：单场分数不入账本；趋势事实跨 ≥3 场后经确认入账。",
    };

    return {
      success: true,
      data: {
        ...score,
        memoryContext,
        memoryWriteback,
        readBackVerified: false,
      },
      uiPayload: {
        type: "interview_score",
        ...score,
        memoryWriteback,
        readBackVerified: false,
      },
      rawData: { score, memoryContext, memoryWriteback },
    };
  } catch (err) {
    return { success: false, data: null, error: `评分失败: ${err instanceof Error ? err.message : "未知错误"}` };
  }
}

function scoreFormat(result: ToolResult): string {
  if (!result.success) return `评分失败: ${result.error}`;
  const d = result.data as AnswerScore | null;
  if (!d) return "评分完成（无数据）";
  if (d.scoringStatus === "unscored") return ["未评分：本题回答已保留，可继续面试。", ...(d.suggestions || [])].join("\n");

  const dims = d.dimensions;
  const dimLabels: Record<string, string> = {
    structure: "结构完整度",
    specificity: "具体程度",
    highlight: "亮点突出",
    timing: "时间控制",
  };

  // Spec 30：rubric 档位为主显口径（模型可见文本与信任卡一致）；legacy /5 数据回退旧口径
  if (d.bands && d.overallBand !== undefined) {
    let bandOut = `综合评分: ${bandLabel(d.overallBand)} · ${d.overallBand}/4\n\n`;
    bandOut += Object.entries(d.bands).map(([k, band]) => `  ${dimLabels[k] || k}: ${bandLabel(band)} ${band}/4`).join("\n");
    if (d.states) {
      const stateLabels: Record<string, string> = { does_not_know: "不会", did_not_articulate: "没说清", not_on_resume: "简历没写" };
      const stateRows = Object.entries(d.states)
        .filter(([, s]) => s && s !== "none")
        .map(([k, s]) => `  ${dimLabels[k] || k}: ${stateLabels[s] || s}`);
      if (stateRows.length) bandOut += `\n三态判定:\n${stateRows.join("\n")}`;
    }
    return bandOut;
  }

  let out = `综合评分: ${d.overall?.toFixed(2) || "N/A"}/5\n\n`;
  out += Object.entries(dims).map(([k, v]) => `  ${dimLabels[k] || k}: ${v}/5`).join("\n");

  if (d.suggestions?.length) {
    out += `\n\n改进建议:\n${d.suggestions.map((s) => `  - ${s}`).join("\n")}`;
  }
  if (d.segmentFeedback?.length) {
    out += `\n\n逐段反馈:\n${d.segmentFeedback.map((seg) => `  ${seg.rating}: ${seg.text}`).join("\n")}`;
  }
  return out;
}

export const generateInterviewQuestions: ToolDefinition = {
  name: "generate_interview_questions",
  outcome: {
    waitsForUser: (result) => {
      const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {};
      return Array.isArray(data.questions) && data.questions.length > 0;
    },
    followup: "【面试题已由 UI 卡片展示。你只允许输出一句话：请开始回答这一题。不要复述题目，不要输出题型/考察点/JD关联/简历关联，不要说已读取文件。】",
  },
  description: "根据 JD、简历和面试模式生成下一道面试题。真实模拟必须一次只生成/展示 1 道题，等待用户回答后再继续。",
  parameters: {
    jdText: { type: "string", required: false, description: "JD 正文，有则基于 JD 出题。" },
    cvText: { type: "string", required: false, description: "简历正文，用于个性化出题。" },
    company: { type: "string", required: false, description: "目标公司名称。" },
    role: { type: "string", required: false, description: "目标职位。" },
    mode: { type: "string", required: false, description: `面试模式: ${Object.keys(COACH_MODES).join("|")}` },
    count: { type: "number", required: false, description: "题目数量；真实模拟固定为 1。" },
    difficulty: { type: "string", required: false, description: "难度: easy/medium/hard，默认 medium。" },
    focus_sections: { type: "array", required: false, description: "聚焦板块: behavioral/technical/case/culture，默认全部。" },
  },
  category: "action",
  handler: generateHandler,
  formatResult: generateFormat,
};

export const scoreInterviewAnswer: ToolDefinition = {
  name: "score_interview_answer",
  description: "对用户的面试回答进行四维度评分，并将观察结果作为候选长期记忆写回。",
  parameters: {
    question: { type: "string", required: false, description: "原面试题目。有 active interview session 时可留空，由已持久化的 questionGraph 补全。" },
    answer: { type: "string", required: false, description: "用户的回答文本。有 active interview session 时可留空，由已持久化的 transcript 补全。" },
    mode: { type: "string", required: false, description: "面试模式，影响评分权重。" },
    context: { type: "string", required: false, description: "JD/CV 上下文，可帮助评分更精准。" },
    family: { type: "string", required: false, description: "岗位族（如 ai_product/ai_algorithm/tech_general/ai_business），用于弱项趋势入账的维度归组。" },
  },
  category: "action",
  handler: scoreHandler,
  formatResult: scoreFormat,
};

export const INTERVIEW_TOOLS: ToolDefinition[] = [
  generateInterviewQuestions,
  scoreInterviewAnswer,
];
