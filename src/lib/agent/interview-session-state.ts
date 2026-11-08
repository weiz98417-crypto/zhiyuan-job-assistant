import type {
  AgentMessage,
  ChatSession,
  InterviewPlanSnapshot,
  InterviewQuestion,
  InterviewQuestionKind,
  InterviewQuestionNode,
  InterviewRecap,
  InterviewRebindEvent,
  InterviewScore,
  InterviewScoreArtifact,
  InterviewSessionState,
  InterviewTurn,
  JDRecord,
} from "@/types";
import { bandLabel, DIMENSION_LABELS, bandFromFiveScale } from "@/lib/agent/knowledge/registry/band-labels";
import { buildInterviewFeedback, projectInterviewReview } from "@/lib/agent/interview-feedback";

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function buildInterviewPlanSnapshot(input: {
  jd?: JDRecord | null;
  resumeText?: string;
  resumeTitle?: string;
  mode?: string;
  difficulty?: "normal" | "hard" | "pressure";
  focusAreas?: string[];
  allowFollowUps?: boolean;
}): InterviewPlanSnapshot {
  return {
    snapshotId: makeId("plan"),
    source: {
      jdId: input.jd?.id,
      resumeId: input.resumeTitle || "active-resume",
    },
    jdSnapshot: input.jd
      ? {
          company: input.jd.company,
          role: input.jd.role,
          body: input.jd.body,
        }
      : undefined,
    resumeSnapshot: input.resumeText
      ? {
          title: input.resumeTitle || "当前简历",
          body: input.resumeText,
        }
      : undefined,
    mode: input.mode || "realistic",
    difficulty: input.difficulty || "normal",
    focusAreas: input.focusAreas || [],
    allowFollowUps: input.allowFollowUps ?? true,
    createdAt: new Date().toISOString(),
  };
}

export function createInterviewState(planSnapshot: InterviewPlanSnapshot): InterviewSessionState {
  return {
    planSnapshot,
    status: "active",
    questionGraph: [],
    transcript: [],
    scoreArtifacts: [],
    rebindHistory: [],
  };
}

interface GeneratedInterviewSeed {
  jdText?: string;
  cvText?: string;
  company?: string;
  role?: string;
  mode?: string;
}

interface GeneratedInterviewQuestionPayload {
  questions?: Partial<InterviewQuestion>[];
  company?: string;
  role?: string;
  mode?: string;
  planSnapshotSeed?: GeneratedInterviewSeed;
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function generatedInterviewPayload(toolMsg: AgentMessage): GeneratedInterviewQuestionPayload | undefined {
  if (toolMsg.toolName !== "generate_interview_questions") return undefined;
  const result = objectRecord(toolMsg.toolResult);
  const data = objectRecord(result?.data) || objectRecord(toolMsg.toolResult);
  const uiPayload = objectRecord(result?.uiPayload);
  const questions = Array.isArray(data?.questions)
    ? data.questions
    : Array.isArray(uiPayload?.questions)
      ? uiPayload.questions
      : undefined;
  if (!questions?.length) return undefined;
  return {
    ...(data || {}),
    questions: questions as Partial<InterviewQuestion>[],
    company: String(data?.company || uiPayload?.company || ""),
    role: String(data?.role || uiPayload?.role || ""),
    mode: String(data?.mode || uiPayload?.mode || ""),
    planSnapshotSeed: objectRecord(data?.planSnapshotSeed) as GeneratedInterviewSeed | undefined,
  };
}

function buildPlanSnapshotFromGeneratedPayload(payload: GeneratedInterviewQuestionPayload): InterviewPlanSnapshot | undefined {
  const seed = payload.planSnapshotSeed || {};
  const company = (seed.company || payload.company || "").trim();
  const role = (seed.role || payload.role || "").trim();
  const jdText = (seed.jdText || "").trim();
  const cvText = (seed.cvText || "").trim();
  if (!company && !role && !jdText && !cvText) return undefined;

  return {
    snapshotId: makeId("plan"),
    source: {
      resumeId: cvText ? "agent-chat-resume" : undefined,
    },
    jdSnapshot: company || role || jdText
      ? {
          company,
          role,
          body: jdText,
        }
      : undefined,
    resumeSnapshot: cvText
      ? {
          title: "agent-chat-resume",
          body: cvText,
        }
      : undefined,
    mode: seed.mode || payload.mode || "realistic",
    difficulty: "normal",
    focusAreas: [],
    allowFollowUps: true,
    createdAt: new Date().toISOString(),
  };
}

function normalizeQuestionText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function isDuplicateQuestion(state: InterviewSessionState, question: string): InterviewQuestionNode | undefined {
  const normalized = normalizeQuestionText(question);
  if (!normalized) return undefined;
  return [...state.questionGraph].reverse().find((node) => normalizeQuestionText(node.question) === normalized);
}

function appendGeneratedQuestionFromTool(
  state: InterviewSessionState | undefined,
  toolMsg: AgentMessage,
): InterviewSessionState | undefined {
  const payload = generatedInterviewPayload(toolMsg);
  const first = payload?.questions?.[0];
  const question = String(first?.question || "").trim();
  if (!payload || !question) return state;

  const generatedPlan = state?.planSnapshot ? undefined : buildPlanSnapshotFromGeneratedPayload(payload);
  const baseState = state?.planSnapshot ? state : generatedPlan ? createInterviewState(generatedPlan) : undefined;
  if (!baseState?.planSnapshot) return state;

  const duplicate = isDuplicateQuestion(baseState, question);
  if (duplicate) {
    return {
      ...baseState,
      currentQuestionId: duplicate.id,
    };
  }

  const node: InterviewQuestionNode = {
    id: makeId("q"),
    kind: "main",
    reason: String(first?.context || "Generated from the active interview plan."),
    question,
    answerTurnIds: [],
    createdAt: toolMsg.timestamp || new Date().toISOString(),
  };

  return {
    ...baseState,
    currentQuestionId: node.id,
    questionGraph: [...baseState.questionGraph, node],
    transcript: [
      ...baseState.transcript,
      {
        id: makeId("turn_assistant"),
        role: "assistant",
        content: question,
        questionNodeId: node.id,
        createdAt: toolMsg.timestamp || new Date().toISOString(),
      },
    ],
    scoreArtifacts: [...(baseState.scoreArtifacts || [])],
  };
}

export function interviewTitleFromPlan(plan: InterviewPlanSnapshot): string {
  const company = plan.jdSnapshot?.company?.trim() || "模拟面试";
  const role = plan.jdSnapshot?.role?.trim() || "目标岗位";
  return `${company} ${role} 面试模拟`;
}

export function isInterviewSession(session: ChatSession): boolean {
  if (session.interviewState?.planSnapshot) return true;
  const messages = session.messages || [];
  return messages.some((m) => m.agent_id === "interview" || m.mode === "interview-coach");
}

function looksLikeInterviewQuestion(content: string): boolean {
  const text = content.trim();
  return !!text && (/[?？]/.test(text) || /第\s*\d+\s*题|追问|请你|能否|可以|怎么|为什么|举例|展开|介绍/.test(text));
}

function inferQuestionKind(content: string, state: InterviewSessionState): InterviewQuestionKind {
  const text = content.trim();
  const hasQuestion = looksLikeInterviewQuestion(text);
  if (!hasQuestion) return "probe";
  if (!state.currentQuestionId || state.questionGraph.length === 0) return "main";
  if (/追问|展开|具体|细节|刚才|你提到|为什么|举例/.test(text)) return "follow_up";
  if (/你有什么问题|反问|想问我/.test(text)) return "reverse_question";
  return "main";
}

function extractQuestion(content: string): string {
  const lines = content
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const questionLine = [...lines].reverse().find((line) => /[?？]/.test(line));
  return questionLine || lines[0] || content.trim().slice(0, 120);
}

function appendAssistantTurn(
  state: InterviewSessionState,
  assistantMsg: AgentMessage,
): InterviewSessionState {
  const next: InterviewSessionState = {
    ...state,
    transcript: [...state.transcript],
    questionGraph: [...state.questionGraph],
    scoreArtifacts: [...(state.scoreArtifacts || [])],
  };

  const assistantText = assistantMsg.content.trim();
  let nodeId = next.currentQuestionId;

  if (looksLikeInterviewQuestion(assistantText)) {
    const question = extractQuestion(assistantText);
    const duplicate = isDuplicateQuestion(next, question);
    if (duplicate) {
      next.currentQuestionId = duplicate.id;
      nodeId = duplicate.id;
    } else {
      const kind = inferQuestionKind(assistantText, next);
      const parentId = kind === "follow_up" || kind === "probe" || kind === "clarification"
        ? next.currentQuestionId
        : undefined;
      const node: InterviewQuestionNode = {
        id: makeId("q"),
        kind,
        parentId,
        reason: parentId ? "基于上一轮回答的自然追问" : "面试主线推进",
        question,
        answerTurnIds: [],
        createdAt: assistantMsg.timestamp || new Date().toISOString(),
      };
      next.questionGraph.push(node);
      next.currentQuestionId = node.id;
      nodeId = node.id;
    }
  }

  next.transcript.push({
    id: makeId("turn_assistant"),
    role: "assistant",
    content: assistantMsg.content,
    questionNodeId: nodeId,
    createdAt: assistantMsg.timestamp || new Date().toISOString(),
  });

  return next;
}

function isInterviewControlTurn(content: string): boolean {
  const text = content.replace(/\s+/g, "").trim().toLowerCase();
  if (!text) return false;
  return /^(下一题|下一个|继续|跳过|过|换一题|那你给|你给|给我|给个示范|示范|不会|不知道|我不知道|没思路|不会答|开始(?:模拟)?面试|启动面试|模拟面试|准备面试|请?只?(?:问|出).{0,6}(?:一|1)道?题|next|skip|continue)/i.test(text);
}

export function countAnsweredInterviewRounds(state?: InterviewSessionState): number {
  if (!state) return 0;
  return state.questionGraph.filter((node) => node.answerTurnIds.length > 0).length;
}

export function updateInterviewStateWithExchange(
  state: InterviewSessionState | undefined,
  userMsg: AgentMessage,
  assistantMsg: AgentMessage,
): InterviewSessionState | undefined {
  if (!state?.planSnapshot) return state;

  const next: InterviewSessionState = {
    ...state,
    transcript: [...state.transcript],
    questionGraph: [...state.questionGraph],
    scoreArtifacts: [...(state.scoreArtifacts || [])],
  };

  const userTurn: InterviewTurn = {
    id: makeId("turn_user"),
    role: "user",
    content: userMsg.content,
    questionNodeId: next.currentQuestionId,
    createdAt: userMsg.timestamp || new Date().toISOString(),
  };
  next.transcript.push(userTurn);

  if (next.currentQuestionId && !isInterviewControlTurn(userMsg.content)) {
    next.questionGraph = next.questionGraph.map((node) =>
      node.id === next.currentQuestionId
        ? { ...node, answerTurnIds: [...node.answerTurnIds, userTurn.id] }
        : node,
    );
  }

  return appendAssistantTurn(next, assistantMsg);
}

export function updateInterviewStateWithAssistantMessage(
  state: InterviewSessionState | undefined,
  assistantMsg: AgentMessage,
): InterviewSessionState | undefined {
  if (!state?.planSnapshot) return state;
  return appendAssistantTurn(state, assistantMsg);
}

function normalizeInterviewScore(value: unknown): InterviewScore | null {
  const raw = value as (Partial<InterviewScore> & { suggestions?: unknown }) | undefined;
  if (!raw || typeof raw !== "object" || typeof raw.overall !== "number") return null;
  return {
    overall: raw.overall,
    dimensions: raw.dimensions && typeof raw.dimensions === "object" ? raw.dimensions : undefined,
    feedback: typeof raw.feedback === "string"
      ? raw.feedback
      : Array.isArray(raw.suggestions)
        ? raw.suggestions.filter((item): item is string => typeof item === "string").join("\n")
        : undefined,
  };
}

export function updateInterviewStateWithToolResult(
  state: InterviewSessionState | undefined,
  toolMsg: AgentMessage,
): InterviewSessionState | undefined {
  if (toolMsg.toolName === "generate_interview_questions") {
    return appendGeneratedQuestionFromTool(state, toolMsg);
  }

  if (!state?.planSnapshot || toolMsg.toolName !== "score_interview_answer") return state;

  const toolResult = toolMsg.toolResult as { data?: unknown } | undefined;
  const score = normalizeInterviewScore(toolResult?.data || toolMsg.toolResult);
  if (!score) return state;

  const questionNodeId = state.currentQuestionId || state.questionGraph.at(-1)?.id;
  const node = questionNodeId ? state.questionGraph.find((item) => item.id === questionNodeId) : undefined;
  const answerTurnIds = node?.answerTurnIds?.length
    ? node.answerTurnIds
    : state.transcript.filter((turn) => turn.role === "user").slice(-1).map((turn) => turn.id);
  const artifact: InterviewScoreArtifact = {
    id: makeId("score"),
    questionNodeId,
    answerTurnIds,
    score,
    sourceTool: toolMsg.toolName,
    createdAt: toolMsg.timestamp || new Date().toISOString(),
  };

  return {
    ...state,
    scoreArtifacts: [...(state.scoreArtifacts || []), artifact],
    questionGraph: state.questionGraph.map((item) =>
      item.id === questionNodeId ? { ...item, score } : item,
    ),
  };
}

/**
 * Spec 27 / ADR-0044：durable 面试引擎状态的纯投影。
 *
 * durable 引擎（interview/engine.ts 的阶段机）是面试状态唯一写者；
 * 本函数把它的持久化形状（company/role/phase/questions/answers/currentFollowups）
 * 确定性投影为 chat 侧 InterviewSessionState——不再从消息文本正则推断题型。
 * 返回 undefined 表示输入不是 durable 引擎形状（旧投影会话照走原路径）。
 */
export function projectDurableInterviewEngineState(value: unknown): InterviewSessionState | undefined {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return undefined; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const durable = value as Record<string, unknown>;
  const company = typeof durable.company === "string" ? durable.company : "";
  const role = typeof durable.role === "string" ? durable.role : "";
  const phase = typeof durable.phase === "string" ? durable.phase : "";
  if (!company || !role || !["intro", "tech", "behavioral", "reverse", "summary", "done"].includes(phase)) {
    return undefined;
  }
  const source = objectRecord(durable.sourceBinding) || {};
  const sessionKey = String(durable.id || `${company}:${role}`);
  const createdAt = String(durable.createdAt || "1970-01-01T00:00:00.000Z");
  const planSnapshot: InterviewPlanSnapshot = {
    snapshotId: String(durable.snapshotId || `plan_${sessionKey}`),
    source: {
      jdId: typeof source.jdId === "number" ? source.jdId : undefined,
      resumeId: source.resumeId !== undefined ? String(source.resumeId) : "durable-engine",
    },
    jdSnapshot: { company, role, body: String(source.jdText || "") },
    resumeSnapshot: source.cvText ? { title: String(source.resumeTitle || "本场简历快照"), body: String(source.cvText) } : undefined,
    mode: String(durable.mode || "realistic"),
    difficulty: ["normal", "hard", "pressure"].includes(String(durable.difficulty))
      ? durable.difficulty as InterviewPlanSnapshot["difficulty"]
      : ["senior", "staff"].includes(String(durable.difficulty)) ? "hard" : "normal",
    focusAreas: Array.isArray(durable.focusAreas) ? durable.focusAreas.map(String) : [],
    allowFollowUps: durable.allowFollowUps !== false,
    createdAt,
  };
  const answers = Array.isArray(durable.answers) ? durable.answers.map(objectRecord).filter((answer): answer is Record<string, unknown> => !!answer) : [];
  const questions = Array.isArray(durable.questions) ? durable.questions.map(objectRecord).filter((question): question is Record<string, unknown> => !!question) : [];
  for (const answer of answers) {
    if (!questions.some((question) => question.id === answer.questionId || question.text === answer.question)) {
      questions.push({ id: answer.questionId, text: answer.question, createdAt: answer.createdAt });
    }
  }
  const current = objectRecord(durable.currentQuestion);
  if (current?.text && !questions.some((question) => question.id === current.id)) questions.push(current);
  const transcript: InterviewTurn[] = [];
  const questionGraph: InterviewQuestionNode[] = [];
  const scoreArtifacts: InterviewScoreArtifact[] = [];
  let currentQuestionId: string | undefined;
  for (const [index, question] of questions.entries()) {
    const questionText = String(question.text || "");
    if (!questionText) continue;
    const nodeId = String(question.id || `q_${sessionKey}_${index}`);
    const node: InterviewQuestionNode = {
      id: nodeId,
      sourceTurnId: `turn_assistant_${nodeId}`,
      kind: question.phase === "reverse" || question.type === "reverse" ? "reverse_question" : "main",
      reason: `durable 引擎阶段：${String(question.phase || "tech")}`,
      question: questionText, answerTurnIds: [], createdAt: String(question.createdAt || createdAt),
    };
    questionGraph.push(node);
    transcript.push({ id: `turn_assistant_${nodeId}`, role: "assistant", content: questionText, questionNodeId: nodeId, createdAt: node.createdAt });
    const answer = answers.find((item) => item.questionId === nodeId)
      || answers.find((item) => !item.questionId && item.question === questionText);
    const isCurrent = !!current && (current.id === question.id || (!current.id && current.text === questionText));
    const answerText = answer ? String(answer.primaryAnswer || answer.answer || "") : isCurrent ? String(durable.pendingAnswer || "") : "";
    if (answerText) {
      const turnId = String(answer?.answerTurnId || `turn_user_${nodeId}`);
      node.answerTurnIds.push(turnId);
      transcript.push({ id: turnId, role: "user", content: answerText, questionNodeId: nodeId, createdAt: String(answer?.createdAt || node.createdAt) });
    }
    const followups = answer && Array.isArray(answer.followups)
      ? answer.followups.map(objectRecord)
      : isCurrent && Array.isArray(durable.currentFollowups)
        ? durable.currentFollowups.map((text, followupIndex) => ({
          question: text,
          answer: Array.isArray(durable.pendingFollowupAnswers) ? durable.pendingFollowupAnswers[followupIndex] : undefined,
        }))
        : [];
    if (isCurrent) currentQuestionId = nodeId;
    const scoreAnswerTurnIds = [...node.answerTurnIds];
    for (const [followupIndex, followup] of followups.entries()) {
      if (!followup?.question) continue;
      const followupNodeId = `${nodeId}_followup_${followupIndex + 1}`;
      const followupNode: InterviewQuestionNode = {
        id: followupNodeId, kind: "follow_up", parentId: nodeId, reason: "durable 引擎追问记录",
        sourceTurnId: `turn_assistant_${followupNodeId}`,
        question: String(followup.question), answerTurnIds: [], createdAt: node.createdAt,
      };
      questionGraph.push(followupNode);
      transcript.push({ id: `turn_assistant_${followupNodeId}`, role: "assistant", content: followupNode.question, questionNodeId: followupNodeId, createdAt: node.createdAt });
      if (typeof followup.answer === "string" && followup.answer) {
        const followupTurnId = `turn_user_${followupNodeId}`;
        followupNode.answerTurnIds.push(followupTurnId);
        scoreAnswerTurnIds.push(followupTurnId);
        transcript.push({ id: followupTurnId, role: "user", content: followup.answer, questionNodeId: followupNodeId, createdAt: node.createdAt });
      }
      if (isCurrent) currentQuestionId = followupNodeId;
    }
    if (answer?.score !== undefined && answer.score !== null && Number.isFinite(Number(answer.score)) && scoreAnswerTurnIds.length) {
      const rubric = objectRecord(answer.rubric);
      const score: InterviewScore = {
        overall: Number(answer.score) / 2,
        feedback: rubric ? buildInterviewFeedback(rubric) || String(answer.feedback || "") : String(answer.feedback || ""),
        ...(rubric ? {
          bands: rubric.bands as InterviewScore["bands"], overallBand: Number(rubric.overallBand),
          evidence: rubric.evidence as InterviewScore["evidence"], states: rubric.states as InterviewScore["states"],
          review: projectInterviewReview(rubric), scoringVersion: typeof rubric.scoringVersion === "string" ? rubric.scoringVersion : undefined,
        } : {}),
      };
      node.score = score;
      scoreArtifacts.push({ id: `score_${nodeId}`, questionNodeId: nodeId, answerTurnIds: scoreAnswerTurnIds, score, sourceTool: "durable_interview_engine", createdAt: node.createdAt });
    }
  }
  const status = ["active", "paused", "completed", "abandoned"].includes(String(durable.status))
    ? durable.status as InterviewSessionState["status"] : phase === "done" ? "completed" : "active";
  const projected: InterviewSessionState = {
    planSnapshot, status, rebindHistory: Array.isArray(durable.rebindHistory) ? durable.rebindHistory as InterviewSessionState["rebindHistory"] : [],
    currentQuestionId, questionGraph, transcript, scoreArtifacts,
  };
  if (status === "completed") projected.recap = { ...buildInterviewRecapFromState(projected), generatedAt: String(durable.updatedAt || createdAt) };
  return projected;
}

export function rebuildInterviewStateFromMessages(
  state: InterviewSessionState | undefined,
  messages: AgentMessage[],
): InterviewSessionState | undefined {
  let next: InterviewSessionState | undefined = state?.planSnapshot
    ? {
        ...state,
        currentQuestionId: undefined,
        questionGraph: [],
        transcript: [],
        scoreArtifacts: [],
      }
    : undefined;
  let pendingUser: AgentMessage | undefined;

  for (const message of messages) {
    if (message.role === "tool") {
      next = updateInterviewStateWithToolResult(next, message);
      continue;
    }
    if (message.role === "user") {
      pendingUser = message;
      continue;
    }
    if (message.role !== "assistant" || !message.content.trim()) continue;
    next = pendingUser
      ? updateInterviewStateWithExchange(next, pendingUser, message)
      : updateInterviewStateWithAssistantMessage(next, message);
    pendingUser = undefined;
  }

  if (pendingUser && next?.planSnapshot) {
    const turn: InterviewTurn = {
      id: makeId("turn_user"),
      role: "user",
      content: pendingUser.content,
      questionNodeId: next.currentQuestionId,
      createdAt: pendingUser.timestamp || new Date().toISOString(),
    };
    next = {
      ...next,
      transcript: [...next.transcript, turn],
      questionGraph: next.questionGraph.map((node) =>
        node.id === next?.currentQuestionId && !isInterviewControlTurn(pendingUser.content)
          ? { ...node, answerTurnIds: [...node.answerTurnIds, turn.id] }
          : node,
      ),
    };
  }

  return next;
}

export function shouldPersistInterviewRecap(userContent: string): boolean {
  return /复盘|总结|回顾|结束面试|结束模拟|recap|summary/i.test(userContent);
}

const SCORE_DIMENSION_LABELS = DIMENSION_LABELS;

function compactText(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

function answerTurnsForNode(state: InterviewSessionState, node: InterviewQuestionNode): InterviewTurn[] {
  const ids = new Set(node.answerTurnIds);
  return state.transcript.filter((turn) => turn.role === "user" && ids.has(turn.id));
}

function scoreForNode(state: InterviewSessionState, node: InterviewQuestionNode): InterviewScore | undefined {
  if (node.score) return node.score;
  return [...(state.scoreArtifacts || [])].reverse().find((artifact) => artifact.questionNodeId === node.id)?.score;
}

function summarizeScore(score?: InterviewScore): string | undefined {
  if (!score) return undefined;
  const dimensions = score.dimensions || {};
  const lows = Object.entries(dimensions)
    .filter(([, value]) => typeof value === "number" && value < 3.5)
    .map(([key]) => SCORE_DIMENSION_LABELS[key] || key);
  if (score.feedback) return score.feedback;
  if (lows.length) return `需要提升：${lows.join("、")}。`;
  return `本题结构化评分 ${score.overall}/5。`;
}

function average(values: number[]): number | undefined {
  const valid = values.filter((value) => Number.isFinite(value));
  if (!valid.length) return undefined;
  return Math.round((valid.reduce((sum, value) => sum + value, 0) / valid.length) * 10) / 10;
}

function dimensionAverages(scores: InterviewScore[]): Record<string, number> {
  const buckets = new Map<string, number[]>();
  for (const score of scores) {
    for (const [key, value] of Object.entries(score.dimensions || {})) {
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      buckets.set(key, [...(buckets.get(key) || []), value]);
    }
  }
  return Object.fromEntries([...buckets.entries()].map(([key, values]) => [key, average(values) || 0]));
}

export function buildInterviewRecapFromState(
  state: InterviewSessionState,
  rawText?: string,
): InterviewRecap {
  const answeredQuestions = state.questionGraph.filter((node) => node.answerTurnIds.length > 0);
  const questionScores = state.questionGraph
    .map((node) => scoreForNode(state, node))
    .filter((score): score is InterviewScore => Boolean(score));
  const averageScore = average(questionScores.map((score) => score.overall));
  const dimensionScores = dimensionAverages(questionScores);
  const highDimensions = Object.entries(dimensionScores)
    .filter(([, value]) => value >= 4)
    .map(([key]) => SCORE_DIMENSION_LABELS[key] || key);
  const lowDimensions = Object.entries(dimensionScores)
    .filter(([, value]) => value > 0 && value < 3.5)
    .map(([key]) => SCORE_DIMENSION_LABELS[key] || key);
  const mainAnswered = answeredQuestions.filter((node) => node.kind === "main").length;
  const followUpAnswered = answeredQuestions.filter((node) => node.kind === "follow_up" || node.kind === "probe").length;
  const company = state.planSnapshot.jdSnapshot?.company || "目标公司";
  const role = state.planSnapshot.jdSnapshot?.role || "目标岗位";
  const scoredWeakQuestions = state.questionGraph
    .map((node, index) => ({ node, index, score: scoreForNode(state, node) }))
    .filter((item): item is { node: InterviewQuestionNode; index: number; score: InterviewScore } => Boolean(item.score))
    .filter((item) => item.score.overall < 3.5);
  const scoredStrongQuestions = state.questionGraph
    .map((node, index) => ({ node, index, score: scoreForNode(state, node) }))
    .filter((item): item is { node: InterviewQuestionNode; index: number; score: InterviewScore } => Boolean(item.score))
    .filter((item) => item.score.overall >= 4);

  const strengths = [
    highDimensions.length ? `高分维度：${highDimensions.join("、")}。` : "",
    ...scoredStrongQuestions.slice(0, 2).map((item) =>
      `第 ${item.index + 1} 题表现较强（${item.score.overall}/5）：${compactText(item.node.question, 48)}`
    ),
    !questionScores.length && answeredQuestions.length
      ? `已完成 ${answeredQuestions.length} 轮回答，可继续补充结构化评分来沉淀强项。`
      : "",
  ].filter(Boolean);

  const weaknesses = [
    lowDimensions.length ? `待提升维度：${lowDimensions.join("、")}。` : "",
    ...scoredWeakQuestions.slice(0, 2).map((item) =>
      `第 ${item.index + 1} 题得分偏低（${item.score.overall}/5）：${compactText(item.node.question, 48)}`
    ),
    !questionScores.length && answeredQuestions.length
      ? "本轮已有回答但缺少结构化评分，复盘深度会受限。"
      : "",
    answeredQuestions.length === 0 ? "尚未沉淀可复盘的用户回答。" : "",
  ].filter(Boolean);
  const weakSpots = weaknesses.length
    ? weaknesses
    : ["暂未发现明显薄弱项；建议继续用更高难度追问验证稳定性。"];
  const followUpPerformance = [
    followUpAnswered > 0
      ? `已回答 ${followUpAnswered} 个追问/探针，能看到面试进入细节深挖。`
      : "本轮尚未形成已回答的追问/探针，后续需要增加细节深挖。",
    ...answeredQuestions
      .filter((node) => node.kind === "follow_up" || node.kind === "probe")
      .slice(0, 2)
      .map((node) => {
        const parent = node.parentId ? state.questionGraph.find((item) => item.id === node.parentId) : undefined;
        return `追问「${compactText(node.question, 42)}」关联主问题「${compactText(parent?.question || "未记录", 42)}」。`;
      }),
  ];

  const derivedNextPracticePlan = [
    lowDimensions.includes("具体程度") ? "下一轮回答每题至少补 1 个量化结果或业务影响。" : "",
    lowDimensions.includes("结构完整度") ? "用 STAR/项目复盘结构重答得分最低的一题。" : "",
    lowDimensions.includes("亮点突出") ? "提前准备 2 个能体现个人贡献的高光案例。" : "",
    lowDimensions.includes("时间控制") ? "把核心回答压缩到 90-120 秒，再保留 1 个可展开细节。" : "",
    !questionScores.length && answeredQuestions.length ? "先对最近 1-2 个回答做结构化评分，再生成更精确的提升计划。" : "",
    answeredQuestions.length === 0 ? "先完成至少 1 道主问题回答，再生成复盘。" : "",
  ].filter(Boolean).slice(0, 4);
  const nextPracticePlan = derivedNextPracticePlan.length
    ? derivedNextPracticePlan
    : ["选择最贴近 JD 的一道题做二次回答，并补充业务结果、个人贡献和可量化指标。"];
  const questionFeedback = state.questionGraph.map((node) => {
    const answers = answerTurnsForNode(state, node);
    const score = scoreForNode(state, node);
    const parent = node.parentId ? state.questionGraph.find((item) => item.id === node.parentId) : undefined;
    return {
      questionNodeId: node.id,
      question: node.question,
      kind: node.kind,
      parentQuestion: parent?.question,
      answerExcerpt: compactText(answers.map((turn) => turn.content).join("\n"), 160),
      sourceTurnIds: answers.map((turn) => turn.id),
      score: score?.overall,
      rubricOverallBand: score?.overallBand,
      feedback: summarizeScore(score),
    };
  });
  const evidenceFromAnswers = questionFeedback
    .filter((item) => item.answerExcerpt)
    .slice(0, 4)
    .map((item, index) => `证据 ${index + 1}：${item.answerExcerpt}`);

  return {
    generatedAt: new Date().toISOString(),
    overallVerdict: averageScore
      ? `${company} ${role} 模拟面试已完成 ${answeredQuestions.length} 道已回答问题（主问题 ${mainAnswered}，追问/探针 ${followUpAnswered}），平均档位 ${bandLabel(bandFromFiveScale(averageScore))} · ${Math.round(averageScore)}/5（五分刻度）。`
      : `${company} ${role} 模拟面试已记录 ${answeredQuestions.length} 道已回答问题，尚未生成结构化评分。`,
    strengths,
    weaknesses,
    followUpPerformance,
    evidenceFromAnswers,
    weakSpots,
    nextPracticePlan,
    questionFeedback,
    sourceTurnIds: state.transcript.map((turn) => turn.id),
    rawText,
  };
}

export function persistInterviewRecap(
  state: InterviewSessionState | undefined,
  rawText?: string,
): InterviewSessionState | undefined {
  if (!state?.planSnapshot) return state;
  return {
    ...state,
    recap: buildInterviewRecapFromState(state, rawText),
  };
}

export function recordInterviewRebind(
  state: InterviewSessionState | undefined,
  input: {
    to: { jdId?: number; resumeId?: string };
    reason: string;
    createdAt?: string;
  },
): InterviewSessionState | undefined {
  if (!state?.planSnapshot) return state;
  const event: InterviewRebindEvent = {
    from: {
      jdId: state.planSnapshot.source.jdId,
      resumeId: state.planSnapshot.source.resumeId,
    },
    to: input.to,
    reason: input.reason,
    createdAt: input.createdAt || new Date().toISOString(),
  };
  return {
    ...state,
    rebindHistory: [...(state.rebindHistory || []), event],
  };
}
