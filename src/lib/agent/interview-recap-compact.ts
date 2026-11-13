import { DIMENSION_LABELS, stateLabel } from "@/lib/agent/knowledge/registry/band-labels";
import type { InterviewSessionState } from "@/types";

export interface InterviewReviewRubric {
  states?: Record<string, string>;
  review?: {
    effectiveEvidence?: string;
    mainGaps?: string;
    stateVerdict?: string;
    betterStructure?: string;
  } | null;
}

export interface CompactInterviewReview {
  /** 三态判定短句（具体程度：没说清 等），无缺口时为空。 */
  stateLines: string[];
  /** 全部主要缺口（已拆分编号，未截断）。 */
  gapItems: string[];
  scoredQuestionCount: number;
  hasFullReview: boolean;
}

const GAP_MARKER = /第[一二三四五六七八九十]+[，,、．.：:]/;

/** 把「第一，…第二，…」形式的主要缺口拆成条目；无编号时按句号兜底。 */
export function splitGapItems(mainGaps?: string): string[] {
  const text = (mainGaps || "").replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  if (GAP_MARKER.test(text)) {
    const parts = text.split(/第[一二三四五六七八九十]+[，,、．.：:]/).map((part) => part.trim()).filter(Boolean);
    if (parts.length > 1) return parts;
  }
  const sentences = text.split(/(?<=。)/).map((part) => part.trim()).filter((part) => part.length > 2);
  return sentences.length > 1 ? sentences : [text];
}

export function threeStateLines(rubrics: InterviewReviewRubric[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const rubric of rubrics) {
    for (const [dimension, state] of Object.entries(rubric?.states || {})) {
      const label = stateLabel(state);
      if (!label) continue;
      const key = `${dimension}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${DIMENSION_LABELS[dimension] || dimension}：${label}`);
    }
  }
  return lines;
}

export function collectGapItems(sources: Array<{ label?: string; mainGaps?: string }>): string[] {
  const items: string[] = [];
  for (const source of sources) {
    for (const part of splitGapItems(source.mainGaps)) {
      items.push(source.label ? `${source.label}：${part}` : part);
    }
  }
  return items;
}

function hasReviewContent(rubric: InterviewReviewRubric): boolean {
  const review = rubric.review;
  return Boolean(review?.effectiveEvidence || review?.mainGaps || review?.stateVerdict || review?.betterStructure);
}

export function compactReviewFromRubrics(rubrics: InterviewReviewRubric[]): CompactInterviewReview {
  const withReview = rubrics.filter(hasReviewContent);
  const labeled = withReview.map((rubric, index) => ({
    label: withReview.length > 1 ? `第 ${index + 1} 题` : undefined,
    mainGaps: rubric.review?.mainGaps,
  }));
  return {
    stateLines: threeStateLines(rubrics),
    gapItems: collectGapItems(labeled),
    scoredQuestionCount: withReview.length,
    hasFullReview: withReview.length > 0,
  };
}

/** 从持久化面试状态提炼紧凑复盘：逐题 rubric 优先，旧会话回落 recap。 */
export function compactReviewFromState(state?: InterviewSessionState): CompactInterviewReview {
  const rubrics = (state?.questionGraph || [])
    .map((node) => node.score)
    .filter((score): score is NonNullable<typeof score> => Boolean(score))
    .map((score) => ({ states: score.states, review: score.review }));
  const compact = compactReviewFromRubrics(rubrics);
  if (compact.gapItems.length || compact.stateLines.length) return compact;
  const recap = state?.recap;
  return {
    ...compact,
    gapItems: collectGapItems([{ mainGaps: (recap?.weakSpots || recap?.weaknesses || []).join("。") }]),
    hasFullReview: compact.hasFullReview || Boolean(recap),
  };
}

/** 截断单条缺口，供紧凑卡片展示；全文走展开。 */
export function clipGapItem(item: string, max = 140): string {
  const text = item.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
