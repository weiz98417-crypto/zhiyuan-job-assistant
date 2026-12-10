/**
 * G-01：主问题与追问的边界守卫。
 *
 * 现象：缺口判定 LLM 说“不需要追问”后，下一道主问题生成器带着上一答继续发问，
 * 生成的内容实际上是追问，却占用了一个主问题槽位。这里只做确定性的边界检查，
 * 语义是否切题仍由生成器负责。
 */

export const INTRO_QUESTION =
  "请用 1-2 分钟做一个自我介绍，重点说明你与这个岗位最相关的一段经历，以及你在这段经历里具体负责的部分。";

const FOLLOW_UP_MARKERS = /(?:你刚才|刚才提到|刚才说|你上一|上一题|上一个回答|接着上|继续刚才|沿着你|这个回答|你的回答|顺着你|再展开|补充一下|详细说说)/;

function normalize(text: string): string {
  return String(text || "").toLowerCase().replace(/[\s，。！？；：、,.!?;:（）()“”"'‘’]/g, "");
}

function bigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let index = 0; index + 1 < text.length; index += 1) set.add(text.slice(index, index + 2));
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

/** 这句话是否明显是在追问上一题（而不是一个新主问题）。 */
export function isFollowUpLikeQuestion(question: string, previousQuestion?: string): boolean {
  const text = String(question || "").trim();
  if (!text) return true;
  if (FOLLOW_UP_MARKERS.test(text)) return true;
  if (!previousQuestion) return false;
  const current = normalize(text);
  const previous = normalize(previousQuestion);
  if (current.length >= 12 && previous.length >= 12 && (current.includes(previous) || previous.includes(current))) return true;
  return jaccard(bigrams(current), bigrams(previous)) >= 0.5;
}

/** 是否为已经问过的同一道题（规范化后完全相同或近乎相同）。 */
export function isDuplicateQuestion(question: string, previousQuestions: string[]): boolean {
  const current = normalize(question);
  if (!current) return true;
  const currentBigrams = bigrams(current);
  return previousQuestions.some((previous) => {
    const normalized = normalize(previous);
    if (!normalized) return false;
    if (normalized === current) return true;
    return jaccard(currentBigrams, bigrams(normalized)) >= 0.85;
  });
}
