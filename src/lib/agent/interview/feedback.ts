/**
 * G-04：单题反馈不能只依赖 rubric 的可选 review 文本。
 * 有 review 就用 review（并在自然句边界收尾）；没有就用必填的 bands/evidence 生成
 * 确定性反馈，避免退回“回答已记录，请继续保持结构化表达”这种空泛话术。
 */
export interface RubricFeedbackInput {
  bands?: Record<string, number>;
  evidence?: Record<string, string>;
  review?: {
    stateVerdict?: string;
    mainGaps?: string;
    betterStructure?: string;
  };
  suggestions?: string[];
}

const DIMENSION_LABELS: Record<string, string> = {
  structure: "结构",
  specificity: "具体性",
  highlight: "亮点",
  timing: "时间控制",
};

/** 丢掉被截断的尾句，避免“→ 点出‘先发后补’的”这类残句。 */
function trimDangling(text: string): string {
  const value = text.replace(/\s+/g, " ").trim();
  if (!value) return "";
  if (/[。！？；…”]$/.test(value)) return value;
  const parts = value.split(/[；。]/).map((part) => part.trim()).filter(Boolean);
  if (parts.length > 1) return `${parts.slice(0, -1).join("；")}。`;
  if (value.length > 30) return `${value.replace(/[，、：；→]+$/, "").trim()}。`;
  return value;
}

function shortenAtBoundary(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const boundary = Math.max(cut.lastIndexOf("；"), cut.lastIndexOf("。"), cut.lastIndexOf("，"));
  return `${(boundary > maxLength * 0.4 ? cut.slice(0, boundary) : cut).trim()}…`;
}

function humanizeRubricText(text: string): string {
  return text
    .replace(/\bdid_not_articulate\b/gi, "有内容但没讲透")
    .replace(/\bnot_on_resume\b/gi, "简历未体现")
    .replace(/\bdoes_not_know\b/gi, "没答上来")
    .replace(/\bnone\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function buildAnswerFeedback(input: RubricFeedbackInput): string {
  const reviewParts = [
    input.review?.stateVerdict,
    input.review?.mainGaps,
    input.review?.betterStructure,
  ].map((part) => trimDangling(humanizeRubricText(String(part || "")))).filter(Boolean);
  if (reviewParts.length > 0) {
    return shortenAtBoundary(reviewParts.join("；"), 600);
  }

  const bandParts = Object.entries(DIMENSION_LABELS)
    .flatMap(([key, label]) => Number.isFinite(input.bands?.[key]) ? [`${label} ${input.bands![key]}/4`] : []);
  const evidence = Object.values(input.evidence || {}).map((value) => String(value || "").trim()).find(Boolean);
  const suggestions = (input.suggestions || []).map((value) => String(value || "").trim()).filter(Boolean).slice(0, 2);
  const parts = [
    bandParts.length ? `本题评分：${bandParts.join("、")}。` : "",
    evidence ? `关键证据：“${shortenAtBoundary(evidence, 60)}”。` : "",
    suggestions.length ? `改进建议：${suggestions.join("；")}。` : "",
  ].filter(Boolean);
  return parts.length
    ? shortenAtBoundary(parts.join(""), 600)
    : "回答已记录，评分器未返回可引用证据；本题按未评分保留，可继续下一题。";
}
