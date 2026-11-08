import { DIMENSION_LABELS } from "@/lib/agent/knowledge/registry/band-labels";

interface InterviewFeedbackSource {
  review?: unknown;
  states?: unknown;
  evidence?: unknown;
}

interface InterviewReview {
  effectiveEvidence: string;
  mainGaps: string;
  stateVerdict: string;
  betterStructure: string;
}

const INTERNAL_STATE = /\b(?:does_not_know|did_not_articulate|not_on_resume|none)\b/;
const STATE_EXPLANATIONS: Record<string, string> = {
  does_not_know: "回答显示此项知识或经验尚需补足",
  did_not_articulate: "没说清，已有相关内容但细节不足，不能据此判断不会",
  not_on_resume: "简历未呈现，不能据此判断不会",
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function projectInterviewReview(source: InterviewFeedbackSource): InterviewReview {
  const review = record(source.review);
  let stateVerdict = text(review.stateVerdict);
  if (INTERNAL_STATE.test(stateVerdict)) {
    const states = record(source.states);
    const evidence = record(source.evidence);
    const statements = Object.entries(DIMENSION_LABELS).flatMap(([dimension, label]) => {
      const explanation = STATE_EXPLANATIONS[text(states[dimension])];
      if (!explanation) return [];
      const quote = text(evidence[dimension]);
      return [`${label}：${explanation}${quote ? `；回答依据：「${quote}」` : ""}。`];
    });
    stateVerdict = statements.join("\n") || (Object.values(states).some((state) => state === "none")
      ? "本轮未标记知识或经验缺口、表达未清或简历信息缺失。"
      : "本轮未记录可核验的分项判定，请结合回答证据与主要缺口复盘。");
  }
  return {
    effectiveEvidence: text(review.effectiveEvidence),
    mainGaps: text(review.mainGaps),
    stateVerdict,
    betterStructure: text(review.betterStructure),
  };
}

export function buildInterviewFeedback(source: InterviewFeedbackSource): string {
  const review = projectInterviewReview(source);
  return [
    ["有效证据", review.effectiveEvidence],
    ["主要缺口", review.mainGaps],
    ["表现判定", review.stateVerdict],
    ["更好的回答结构", review.betterStructure],
  ].filter(([, content]) => content).map(([label, content]) => `${label}：${content}`).join("\n\n");
}
