/**
 * Interview Simulation Engine — session state machine.
 *
 * Phase flow: intro → tech(4题) → behavioral(3题) → reverse(2题) → summary
 *
 * Each question: ask → (followup?) → score → next
 */

export type InterviewPhase = "intro" | "tech" | "behavioral" | "reverse" | "summary" | "done";
export type InterviewControl = "pause" | "resume" | "skip" | "finish" | "cancel" | "help" | "format" | "meta" | "text_mode";

export function classifyInterviewControl(content: string): InterviewControl | undefined {
  const text = content.trim().toLowerCase().replace(/[\s，,。.!！?？：:]+/g, "");
  if (/^(?:请|帮我|先)?(?:暂停|暂停一下|暂停面试|暂停模拟面试|停止出题|pause)(?:先到这里|稍后继续|不要继续出题)?$/.test(text)) return "pause";
  if (/^(?:请|帮我)?(?:恢复|恢复面试|继续|继续面试|继续模拟面试|开始面试|开始模拟面试|resume|continue)$/.test(text)) return "resume";
  // N-37：结束/复盘请求常带后续要求（“先结束这场面试，给我复盘和练习计划”）。
  // 旧规则只认整句精确匹配，导致这类消息被当成回答，走完整评分链路后超时。
  if (/^(?:请|帮我|先|现在|那|就)?(?:结束|收尾|终止|结束掉|停掉)(?:一下)?(?:这场|这轮|本场|现在这场)?(?:模拟)?面试(?:吧|了|好吗|可以吗)?(?=.*(?:复盘|总结|回顾|计划|建议|反馈|练习)|$)/.test(text)) return "finish";
  if (/^(?:请|帮我|给我|麻烦|先|那)?(?:给我|做个?|写个?|出个?|来)?(?:面试|本场)?(?:复盘|总结|回顾)(?:一下)?(?:和|与|并)?(?:练习|改进|提升|行动)?(?:计划)?$/.test(text)) return "finish";
  if (/^(?:这|本|这次|本场|这一)?(?:场|轮)?(?:模拟)?面试(?:就)?(?:到(?:这|此)|结束|停|收)(?:儿|里|为止|吧|了)?(?=.*(?:复盘|总结|回顾|计划|建议)|$)/.test(text)) return "finish";
  if (/^(?:请|帮我)?(?:跳过|跳过这题|跳过这一题|下一题|下一个|换一题|skip|next)$/.test(text)) return "skip";
  if (/^(?:请|帮我)?(?:结束|结束面试|结束模拟面试|结束模拟|复盘|总结|做个复盘|面试复盘|finish|recap|summary)$/.test(text)) return "finish";
  if (/^(?:请|帮我)?(?:取消|取消面试|取消模拟面试|放弃面试|cancel)$/.test(text)) return "cancel";
  if (/^(?:请|帮我)?(?:提示|给个提示|给我提示|示范|给个示范|给我示范|给个示例|给我示例|给个示范答案|换个问法|换问法|那你给|你给|hint|help)$/.test(text)) return "help";
  if (/^(?:(?:这题|这道题|这个问题)(?:我)?(?:不会(?:回答|答)?|没思路|不知道怎么答)(?:可以|能不能|能否)?)?(?:请|麻烦|能不能|能否|可以|你能|能|帮我|请你)?(?:给(?:我)?(?:一|个|一个)?(?:提示|示例|示范|示范答案|参考答案)|解释(?:一下)?(?:这道题|这题|题目|这个问题)(?:的意思)?|换(?:个|一个)问法)(?:吗|么|吧|一下)?$/.test(text)) return "help";
  if (/(?:确认一下题意|先问一下题意|确认一下考察重点|这句不是(?:我的)?正式回答|不是(?:我的)?正式回答|这道(?:题|追问)(?:是)?更想听)/.test(text)) return "help";
  if (/^(?:你是|现在是|本场是|这场是)?(?:根据|基于|用的|用)(?:哪份|哪个|什么)(?:jd|简历|材料)(?:(?:和|与)(?:jd|简历))?(?:出题|进行面试)?(?:的|吗)?$/.test(text)
    || /^(?:这场|本场|现在|当前)?(?:面试)?(?:一共|总共)?(?:有)?(?:几|多少)(?:道)?题(?:了|吗)?$/.test(text)) return "meta";
  if (/^(?:(?:麦克风|语音)(?:权限)?(?:被拒绝了?|拒绝|不可用|用不了|不能用|没权限)(?:了)?(?:我想|请|帮我)?)?(?:改用|切换到|换成|用|使用)(?:文字|文本|打字)(?:回答|作答|输入|模式)?(?:吧|可以吗)?$/.test(text)) return "text_mode";
  if (/^(?:请)?(?:以后|接下来|后面)?(?:只问问题|只问一题|只出一道题|格式短一点|格式简短一点|不要解释|不要这些格式|问题简短一点)(?:不要解释|不要点评|不要示范|不要这些格式)?$/.test(text)) return "format";
  if (/^(?:请)?(?:以后|接下来|后面)?(?:每次|每轮)?只(?:问|出)(?:一|1)道?题(?:不用|不要|别)(?:给)?(?:解释|点评|示范答案|示例|格式)$/.test(text)) return "format";
  return undefined;
}

export interface InterviewQuestion {
  id: string;
  phase: InterviewPhase;
  text: string;
  type: "tech" | "behavioral" | "reverse";
  /** G-01：问题类型是状态的一等字段；追问不能占用主问题槽位。 */
  kind?: "main" | "followup";
  createdAt?: string;
  reviewedSource?: { legacyQuestionId: string; legacyTurnIds: string[]; confirmationId: string };
}

export interface InterviewAnswer {
  questionId: string;
  question: string;
  answer: string;
  score?: number;
  feedback?: string;
  followups: { question: string; answer: string }[];
  answerTurnId?: string;
  primaryAnswer?: string;
  createdAt?: string;
  /** Spec 30 / WP1：rubric 细节（来自 scoreSessionAnswer 的 rubric 透传）——复盘页档位/证据/三态渲染源。 */
  rubric?: {
    bands: Record<string, number>;
    overallBand: number;
    evidence: Record<string, string>;
    states: Record<string, string>;
    review: { effectiveEvidence: string; mainGaps: string; stateVerdict: string; betterStructure: string };
  };
}

export interface InterviewSupportingMaterial {
  sourceId: string;
  sourceType: "jd" | "reference_resume";
  title: string;
  body: string;
  contentHash: string;
  addedAt: string;
  sourceRequestId: string;
  company?: string;
  role?: string;
}

export interface ArchivedInterview {
  engineSessionId: string;
  archivedAt: string;
  reason: "material_rebind" | "legacy_review";
  state: Record<string, unknown>;
}

export interface InterviewRebindRecord {
  from?: { jdId?: number; resumeId?: string };
  to?: { jdId?: number; resumeId?: string };
  reason: string;
  createdAt: string;
  fromEngineSessionId: string;
  toEngineSessionId: string;
  confirmationId: string;
}

export interface InterviewSession {
  id: string;
  company: string;
  role: string;
  sourceBinding?: {
    jdId?: number;
    reportNum?: number;
    resumeId?: number | string;
    resumeTitle?: string;
    resumeVersion?: string;
    resumeContentHash?: string;
    jdText?: string;
    cvText?: string;
    memoryContext?: string;
  };
  phase: InterviewPhase;
  questionIndex: number;
  questions: InterviewQuestion[];
  answers: InterviewAnswer[];
  currentQuestion?: InterviewQuestion;
  currentFollowups: string[];
  status?: "active" | "paused" | "completed" | "abandoned";
  createdAt?: string;
  snapshotId?: string;
  mode?: string;
  difficulty?: "normal" | "hard" | "pressure" | "junior" | "mid" | "senior" | "staff";
  focus?: string;
  focusAreas?: string[];
  allowFollowUps?: boolean;
  responseStyle?: "coached" | "question_only";
  supportingMaterials?: InterviewSupportingMaterial[];
  archivedInterviews?: ArchivedInterview[];
  rebindHistory?: InterviewRebindRecord[];
}

const PHASE_ORDER: InterviewPhase[] = ["intro", "tech", "behavioral", "reverse"];
const PHASE_QUESTION_COUNTS: Record<string, number> = { intro: 1, tech: 4, behavioral: 3, reverse: 2, summary: 0 };

/** Create a new interview session */
export function createSession(company: string, role: string, sourceBinding?: InterviewSession["sourceBinding"]): InterviewSession {
  return {
    id: `iv_${globalThis.crypto.randomUUID()}`,
    company,
    role,
    sourceBinding,
    phase: "intro",
    questionIndex: 0,
    questions: [],
    answers: [],
    currentFollowups: [],
    status: "active",
    createdAt: new Date().toISOString(),
  };
}

/** Determine next action based on current state */
export function nextAction(
  session: InterviewSession,
  lastAnswer?: string,
): "ask" | "followup" | "score" | "next" | "done" {
  if (session.phase === "done") return "done";

  if (!session.currentQuestion) return "ask";

  // If user just answered and answer is short, suggest followup
  if (lastAnswer) {
    const trimmed = lastAnswer.trim();
    if (trimmed.length < 50) return "followup";
    // If we haven't done a followup yet for this question
    if (session.currentFollowups.length === 0 && session.phase !== "reverse") {
      return "followup";
    }
    return "score";
  }

  return "ask";
}

/** Advance to next phase/question */
export function advance(session: InterviewSession): InterviewSession {
  if (session.phase === "done") return session;
  const currentPhaseIdx = PHASE_ORDER.indexOf(session.phase);

  // Check if more questions in current phase
  const phaseCount = PHASE_QUESTION_COUNTS[session.phase] || 1;
  session.currentFollowups = [];
  session.currentQuestion = undefined;
  if (session.questionIndex + 1 < phaseCount) {
    session.questionIndex++;
    return session;
  }

  // Move to next phase
  const nextPhaseIdx = currentPhaseIdx + 1;
  if (nextPhaseIdx >= PHASE_ORDER.length) {
    session.phase = "done";
    session.status = "completed";
  } else {
    session.phase = PHASE_ORDER[nextPhaseIdx];
    session.questionIndex = 0;
  }

  session.currentFollowups = [];
  session.currentQuestion = undefined;
  return session;
}

/** Check if answer needs a follow-up question (LLM-driven) */
export function shouldFollowUp(answer: string): boolean {
  return answer.trim().length < 50;
}

/** Get phase description for prompt context */
export function getPhasePrompt(session: InterviewSession): string {
  switch (session.phase) {
    case "intro": return "自我介绍环节——让候选人用1-2分钟介绍自己";
    case "tech": return `技术面第${session.questionIndex + 1}题——考察${session.role}的专业能力`;
    case "behavioral": return `行为面第${session.questionIndex + 1}题——考察沟通、协作、解决问题能力`;
    case "reverse": return "反问环节——候选人可以问面试官关于公司/团队/岗位的问题";
    case "summary": return "面试总结——综合评估候选人的表现，给出分数和建议";
    default: return "";
  }
}
