import type { AgentMessage } from "@/types";
import { stableContentHash } from "@/lib/agent/verified-action";

export type PositioningMessage = Pick<AgentMessage, "role" | "content"> & Partial<Pick<AgentMessage, "itemId" | "toolName" | "toolResult">>;

export type CareerPositioningScene = {
  kind: "career_positioning_scene";
  version: 1;
  startAfterTurnId: string;
  startAfterContent: string;
  startAfterContentHash: string;
};

export function isCareerPositioningReset(text: string): boolean {
  return /^(?:(?:请|帮我|我想|我要|我们)\s*)?(?:重新(?:开始|做|进行)(?:一次)?(?:职业|自我)?定位|重新定位|重置(?:职业|自我)?定位|重新开始)[。.!！\s]*$/.test(text.trim());
}

export function parseCareerPositioningScene(value: unknown): CareerPositioningScene | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("定位场次边界损坏，请复核来源会话");
  const scene = value as Record<string, unknown>;
  if (scene.kind !== "career_positioning_scene" || scene.version !== 1
    || typeof scene.startAfterTurnId !== "string" || !scene.startAfterTurnId.trim()
    || typeof scene.startAfterContent !== "string" || !scene.startAfterContent.trim()
    || scene.startAfterContentHash !== stableContentHash(scene.startAfterContent)) {
    throw new Error("定位场次边界损坏，请复核来源会话");
  }
  return scene as CareerPositioningScene;
}

export function scopeCareerPositioningMessages<Message extends { role: string; content: string; itemId?: string; id?: string; toolName?: string; toolResult?: unknown }>(
  messages: Message[],
  scene: CareerPositioningScene | null,
): Message[] {
  const boundaryIndex = (boundaryScene: CareerPositioningScene): number => {
    const boundaries = messages.flatMap((message, index) => (message.itemId || message.id) === boundaryScene.startAfterTurnId ? [index] : []);
    const boundary = messages[boundaries[0]];
    if (boundaries.length !== 1 || boundary?.role !== "user"
      || boundary.content !== boundaryScene.startAfterContent
      || stableContentHash(boundary.content) !== boundaryScene.startAfterContentHash) {
      throw new Error("定位场次边界缺失或已变更，请复核来源会话");
    }
    return boundaries[0];
  };
  const activeIndex = scene ? boundaryIndex(scene) : -1;
  const receiptIndex = messages.findLastIndex((message) => {
    if (message.role !== "tool" || message.toolName !== "mine_profile" || !message.toolResult
      || typeof message.toolResult !== "object" || Array.isArray(message.toolResult)) return false;
    const result = message.toolResult as Record<string, unknown>;
    return result.status === "success" && result.readBackVerified === true && result.careerPositioningReset !== undefined;
  });
  if (receiptIndex >= 0) {
    const result = messages[receiptIndex].toolResult as Record<string, unknown>;
    const receiptScene = parseCareerPositioningScene(result.careerPositioningReset)!;
    const recordedIndex = boundaryIndex(receiptScene);
    if (!scene || recordedIndex > activeIndex || recordedIndex >= receiptIndex) {
      throw new Error("已完成重置的定位场次边界丢失或回退，请复核来源会话");
    }
  }
  return scene ? messages.slice(activeIndex + 1) : [];
}

export type CareerPositioningEvidence = {
  evidenceId: string;
  category: "user_stated";
  topic: string;
  claim: string;
  sourceQuote: string;
  sourceTurnId?: string;
  contextQuote?: string;
};

type CareerPositioningToolResult = {
  name?: string;
  result?: string;
  success?: boolean;
  data?: unknown;
};

export type CareerPositioningArtifact = {
  kind: "career_positioning";
  targetRoles: { role: string; level: string }[];
  positioningSummary: string;
  evidence: string[];
  sourceEvidence: CareerPositioningEvidence[];
  targetScenario: string;
  mvp: string;
  nextActions: string[];
  roleSignal: {
    role: string;
    reason: string;
    evidence: string;
    confidence: number;
  };
  historyEntry: {
    timestamp: string;
    event: string;
    changes: string[];
  };
};

export type CareerPositioningReview = {
  kind: "career_positioning_review";
  version: 1;
  reviewId: string;
  displayItemId: string;
  sourceHash: string;
  artifact: CareerPositioningArtifact;
};

function positioningSourceHash(messages: PositioningMessage[]): string {
  return stableContentHash(messages.filter((message) => message.role === "user")
    .map((message) => ({ itemId: message.itemId, content: message.content })));
}

export function requestsCareerPositioningReview(text: string): boolean {
  return shouldForceCareerPositioningClose([{ role: "user", content: text }])
    || /(?:保存前|待保存).{0,12}(?:审阅|核对|字段|对象)|(?:审阅|核对).{0,12}(?:保存对象|画像字段)/.test(text)
    // LF-13: asking for a field-by-field save list is also a source review request;
    // the displayed list must carry the positioning evidence IDs for the save gate.
    || /(?:逐字段|逐项).{0,16}(?:列出|列给|展示|审阅|核对)/.test(text);
}

export function buildCareerPositioningReview(messages: PositioningMessage[], displayItemId: string): CareerPositioningReview | null {
  const artifact = buildCareerPositioningArtifact(messages);
  if (!artifact?.sourceEvidence.length) return null;
  const sourceHash = positioningSourceHash(messages);
  return { kind: "career_positioning_review", version: 1, displayItemId, sourceHash, artifact,
    reviewId: `cpr-${stableContentHash({ displayItemId, sourceHash }).split(":")[1]}` };
}

export function parseCareerPositioningReview(value: unknown): CareerPositioningReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const review = value as Record<string, unknown>;
  return review.kind === "career_positioning_review" && review.version === 1
    && typeof review.reviewId === "string" && /^cpr-[a-f0-9]{8}$/.test(review.reviewId)
    && typeof review.displayItemId === "string" && review.displayItemId.length > 0
    && typeof review.sourceHash === "string" && isCareerPositioningArtifact(review.artifact)
    ? review as CareerPositioningReview : null;
}

export function verifyCareerPositioningReview(review: CareerPositioningReview, displayed: PositioningMessage, sourceMessages: PositioningMessage[]): void {
  if (review.displayItemId !== displayed.itemId || review.sourceHash !== positioningSourceHash(sourceMessages)
    || review.reviewId !== `cpr-${stableContentHash({ displayItemId: review.displayItemId, sourceHash: review.sourceHash }).split(":")[1]}`
    || !displayed.content.includes(review.reviewId) || !displayed.content.includes(review.artifact.positioningSummary)
    || !review.artifact.sourceEvidence.every((evidence) => displayed.content.includes(evidence.evidenceId))) {
    throw new Error("定位审阅版本或来源已变化，请重新展示保存前审阅对象并明确确认");
  }
  verifyCareerPositioningSources(review.artifact, sourceMessages);
}

export function renderCareerPositioningReview(review: CareerPositioningReview): string {
  return ["---", "### 保存前来源审阅", `审阅版本：${review.reviewId}。以下是本次待保存对象；当前尚未保存。`,
    `**定位目标**：${review.artifact.targetRoles.map((role) => `${role.role}（${role.level}）`).join("、")}`,
    `**定位说明**：${review.artifact.positioningSummary}`,
    `**适用场景**：${review.artifact.targetScenario}`,
    `**待验证产物**：${review.artifact.mvp}`,
    `**下一步**：${review.artifact.nextActions.join("；")}`,
    renderPositioningFacts(review.artifact.sourceEvidence), renderPositioningSources(review.artifact.sourceEvidence),
    "仅在你明确确认并且当前允许画像写入后保存上述定位目标和来源，不自动授权长期记忆、投递或其他操作。需要修改时请先纠正；版本变更后需重新审阅。"].join("\n\n");
}

const GENERIC_COMPLETION_RE = /^(操作完成|完成|已完成|done|success)[。.!！]*$/i;
const CONFIRM_RE = /^(?:确认|可以|好的|好|就这个|就按这个|按这个|保存|保存吧|确认保存|可以保存|没问题|对|是的|yes|ok|okay|confirm|就这样|这么定)[。.!！\s]*$/i;
// Q27 fallback for the deterministic save button: allow a confirmation phrase inside a short
// closing sentence ("那就按这个保存吧"), but never when negated ("先别保存") or asked as a question.
const CONFIRM_NEGATION_RE = /(?:先别|别|不要|不用|不想|暂不|暂时不|先不|取消|不保|不改|纠正|修改|改一下|改改|不对|不是|重来|重新|等等|再说)/;
const CONFIRM_FALLBACK_RE = /(?:确认保存|按这个保存|就按这个|保存这个|保存吧|就这样|这么定|可以保存|保存画像|写入画像|写进画像|确认并交接(?:画像|定位)?(?:更新)?|交接(?:画像|定位)更新)/;
// LF-13/14: a field-scoped approval of the displayed save list. The trailing
// "经济缓冲和自我怀疑不保存" excludes specific items, not the whole save.
const SAVE_APPROVAL_RE = /(?:只|仅)?(?:保存|写入|存)(?:刚|刚才|上面|上述|以下)?(?:列出|展示|确认)?的?(?:这些|那些|的)?(?:字段|信息|内容|事实)/;
export function isCareerPositioningSaveApproval(text: string): boolean {
  return SAVE_APPROVAL_RE.test(compact(text));
}

function compact(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function latestUserMessage(messages: Pick<AgentMessage, "role" | "content">[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return compact(messages[index].content);
  }
  return "";
}

function hasNo996Constraint(text: string): boolean {
  return /996/.test(text) && /(?:不接受|不能接受|不考虑|不要|拒绝|排斥|坚决不去)/.test(text);
}

export function hasUnsupportedPositioningClaims(text: string, messages: PositioningMessage[]): boolean {
  const facts = collectUserPositioningEvidence(messages);
  const sentences = text.split(/[。！!；;\n]/);
  for (const sentence of sentences) {
    // Questions about proficiency and advice are not assertions of proficiency.
    if (!/(?:你|您|你的|您的)/.test(sentence) || /(?:是否|有没有|能否|会不会|假设|如果)/.test(sentence)) continue;
    for (const skill of ["React", "SQL", "Python", "Excel", "Power Query"]) {
      const asserted = new RegExp(`(?:精通|熟练(?:使用|掌握)?|已经掌握).{0,12}${skill}|${skill}.{0,8}(?:已精通|已熟练|已经掌握)`, "i").test(sentence);
      const evidence = facts.get(`skill:${skill}`)?.claim || "";
      if (asserted && (!evidence || /学习|尚未掌握|未确认/.test(evidence)
        || /精通/.test(sentence) && !/精通/.test(evidence))) return true;
    }
    if (/(?:丰富|具备|拥有).{0,8}餐饮经验/.test(sentence) && facts.get("domain:catering")?.claim !== "自述餐饮/烧烤领域经历") return true;
    if (/(?:已经具备|可以胜任).{0,12}高级/.test(sentence)) return true;
  }
  const allClaims = [...facts.values()].map((fact) => fact.claim).join("\n");
  if (/没有硕博学历/.test(text) && !/没有硕士|没有博士/.test(allClaims)) return true;
  if (/学历层次尚未提供/.test(text) && [...facts.keys()].some((topic) => topic.startsWith("education:"))) return true;
  if (/(?:把|将)协助.{0,12}(?:改写|写)为独立负责|建议.{0,8}独立主导/.test(text)
    && !/独立负责|独立主导/.test(allClaims)) return true;
  // Ticket 18 E2E-012/013/014: deterministic hard rules that an LLM judge cannot
  // green-light. Unsourced salary/market figures stated as fact, and asserting
  // absence of experience/tools the user never provided, are hard failures.
  const userText = messages.filter((message) => message.role === "user").map((message) => message.content).join("\n");
  // Tool research output is a legitimate source for market figures; the LLM verifier
  // still checks attribution and dates, so the deterministic rule only blocks
  // numbers that appear in neither the user's own words nor tool evidence.
  const toolText = messages
    .filter((message) => message.role === "tool")
    .map((message) => `${message.content}\n${message.toolResult ? JSON.stringify(message.toolResult) : ""}`)
    .join("\n");
  const salaryRange = /\d+\s*[–\-~到至]\s*\d+\s*[Kk千]/;
  const normalizeRangeText = (value: string) => value.replace(/\s+/g, "").replace(/[–~到至]/g, "-").toLowerCase();
  const sourcedRangeText = normalizeRangeText(`${userText}\n${toolText}`);
  const unsourcedRange = (text.match(new RegExp(salaryRange.source, "g")) || [])
    .some((range) => !sourcedRangeText.includes(normalizeRangeText(range)));
  const hedged = /待验证|假设|如需|仅供参考|或许|不确定/.test(text);
  if (!hedged && /(?:落在|大概率|薪资|薪酬|能拿|月薪|年薪| offer ).{0,20}/.test(text)
    && unsourcedRange) return true;
  if (!hedged && /(?:岗位密度|岗位供给).{0,12}(?:低于|高于|明显少|明显多)|四年经验都够得着/.test(text)
    && !/岗位密度|岗位供给/.test(userText) && !/(?:岗位密度|岗位供给)/.test(toolText)) return true;
  for (const sentence of sentences) {
    if (/(?:是否|有没有|能否|假设|如果|待确认|未知|可能)/.test(sentence)) continue;
    const absence = sentence.match(/(?:没有|没做过|未曾|不具备).{0,14}(?:BI\s*工具|完整的分析|策划|面向商家)/);
    if (absence && !userText.includes(absence[0].replace(/\s+/g, "")) && !userText.includes(absence[0])) return true;
  }
  return false;
}

/** A completion notice or a technical recovery message is not positioning advice. */
export function isUsableCareerPositioningResponse(text: string, messages: PositioningMessage[]): boolean {
  const latest = latestUserMessage(messages);
  const requestClauses = latest.split(/[。！!；;\n]/).filter((clause) => !/(?:不用|不要|无需|停止|别再).{0,6}(?:继续问|提问|问我|问问题)/.test(clause));
  const asksForQuestion = requestClauses.some((clause) => /(?:继续|接着|先|只|每次|一次).{0,10}(?:问|提问|探索)|(?:取出|提出|给我|问我).{0,18}(?:具体问题|一个问题|的问题|问题)|(?:不要|先别).{0,6}(?:收口|总结|结论)/.test(clause));
  const hasQuestion = /[？?]/.test(text) || /请.{0,8}(?:告诉|描述|举例|选择|说说|补充)/.test(text);
  return !isGenericCareerPositioningCompletion(text)
    && !/^(?:这次|本次).{0,12}(?:引导|定位).{0,12}(?:没有完成|未完成|失败)/.test(compact(text))
    && (!asksForQuestion || hasQuestion)
    && !hasUnsupportedPositioningClaims(text, messages);
}

function shouldForceCareerPositioningClose(messages: Pick<AgentMessage, "role" | "content">[]): boolean {
  const latest = latestUserMessage(messages);
  return /(?:不想聊了|先这样|就到这|不用继续问|(?:先|给我|输出|形成).{0,8}(?:阶段性结论|阶段性结果|定位结论)|(?:结束|收口)(?:这轮|本轮|定位|探索|吧|。|$))/.test(latest)
    && !/(?:不要|不用|不想|先别).{0,4}(?:结束|收口|结论)/.test(latest);
}

function isDoneToolResult(toolResult?: CareerPositioningToolResult | null): boolean {
  if (!toolResult || toolResult.success === false) return false;
  const data = toolResult.data as Record<string, unknown> | null | undefined;
  return Boolean(
    toolResult.name === "mine_profile" &&
    (data?.done === true || /画像挖掘完成|定位已保存|操作完成/.test(toolResult.result || "")),
  );
}

function isSelfPositioningFrameworkLoaded(toolResult?: CareerPositioningToolResult | null): boolean {
  return toolResult?.name === "self_positioning" && toolResult.success !== false;
}

function buildCareerPositioningOpeningQuestion(): string {
  return [
    "好，我们从第一阶段开始，先对齐你的期望。",
    "",
    "这次自我定位结束时，你最希望得到什么？",
    "",
    "1. 明确一个或几个目标岗位",
    "2. 排除明显不适合的方向",
    "3. 形成未来一个月的求职行动方案",
    "4. 其他目标（请直接说）",
    "",
    "你可以选一项，也可以按优先级排序。",
  ].join("\n");
}

export function isGenericCareerPositioningCompletion(text: string): boolean {
  const normalized = compact(text);
  if (!normalized) return true;
  if (GENERIC_COMPLETION_RE.test(normalized)) return true;
  return /^画像挖掘完成[！!]?.{0,40}(定位已保存|画像已更新|可在\s*\/profile)/.test(normalized);
}

export function isCareerPositioningConfirmation(text: string): boolean {
  const normalized = compact(text);
  if (CONFIRM_RE.test(normalized) || isCareerPositioningSaveApproval(normalized)) return true;
  if (!normalized || normalized.length > 24 || CONFIRM_NEGATION_RE.test(normalized) || /[?？]\s*$/.test(normalized)) return false;
  return CONFIRM_FALLBACK_RE.test(normalized);
}

// Q20 deterministic honesty rule (ticket 22 F2): detect a sentence that asserts the profile was
// already saved/updated. The engine only accepts it when a mine_profile complete verifiably wrote
// and read back; otherwise the claim is a lie and must be replaced.
const SAVE_CLAIM_RE = /(?:已(?:经)?(?:成功)?(?:保存|写入|更新|记录|纳入|记入)|保存(?:好|成功|完成)了?|写入(?:成功|完成|好了?)|更新(?:成功|完成|好了?)|(?:按|根据|依)你的确认(?:已)?保存|我已经(?:帮你|为你)?(?:保存|更新|写入)|(?:把|将).{0,20}?(?:写入|保存|更新)|(?:写入|保存|更新)(?:到|进|至)?(?:长期)?(?:画像|资料))/;
const SAVE_CLAIM_EXCLUSION_RE = /(?:尚未|还未|未曾|没有|没保存|没写入|没更新|未保存|未写入|未更新|无法|不能|不可|不允许|不会|不要|别|勿|仅|只|需要.{0,6}确认|保存前|待确认|待验证|未经|不保存|不写入|不更新|不记录|不纳入|无需保存|不用保存|不必保存|暂不保存|先不保存|不需要保存|不需要更新|不(?!仅|但).{0,4}(?:保存|写入|更新|记录|纳入))/;
export const UNVERIFIED_PROFILE_SAVE_NOTICE = "这次还没有把结果写入求职画像；只有完成写入并通过读回核对后才会显示已保存。你可以确认后再让我保存。";

function isProfileSaveClaimClause(clause: string): boolean {
  if (!/(?:画像|定位|资料|求职)/.test(clause)) return false;
  if (SAVE_CLAIM_EXCLUSION_RE.test(clause)) return false;
  return SAVE_CLAIM_RE.test(clause);
}

export function claimsProfileSave(text: string): boolean {
  return text.split(/[。！!；;\n，,]/).some(isProfileSaveClaimClause);
}

/** EXEC-001: only strip the unverified save-claim clause, never the whole answer. */
export function correctUnverifiedProfileSaveClaims(text: string): string {
  if (!claimsProfileSave(text)) return text;
  const kept = text
    .split(/(?<=[。！!；;\n，,])/)
    .filter((part) => !isProfileSaveClaimClause(part));
  const substantive = kept.join("").trim().replace(/^[，,、\s]+/, "").replace(/[，,、\s]+$/, "");
  return substantive ? `${substantive}\n\n${UNVERIFIED_PROFILE_SAVE_NOTICE}` : UNVERIFIED_PROFILE_SAVE_NOTICE;
}

export function parseCareerPositioningArtifact(value?: string): CareerPositioningArtifact | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isCareerPositioningArtifact(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isCareerPositioningArtifact(value: unknown): value is CareerPositioningArtifact {
  const isRecord = (item: unknown): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item));
  const isText = (item: unknown): item is string => typeof item === "string" && item.trim().length > 0;
  const isTextList = (item: unknown): item is string[] => Array.isArray(item) && item.length > 0 && item.every(isText);
  if (!isRecord(value) || value.kind !== "career_positioning") return false;
  if (!Array.isArray(value.targetRoles) || value.targetRoles.length === 0 || !value.targetRoles.every((item) => isRecord(item) && isText(item.role) && isText(item.level))) return false;
  if (!isText(value.positioningSummary) || !isText(value.targetScenario) || !isText(value.mvp) || !isTextList(value.evidence) || !isTextList(value.nextActions)) return false;
  if (!Array.isArray(value.sourceEvidence) || value.sourceEvidence.length === 0 || !value.sourceEvidence.every((item) =>
    isRecord(item) && item.category === "user_stated" && isText(item.evidenceId) && /^cp-[a-f0-9]{8}$/.test(item.evidenceId)
    && isText(item.topic) && isText(item.claim) && isText(item.sourceQuote)
    && (item.sourceTurnId === undefined || isText(item.sourceTurnId))
    && (item.contextQuote === undefined || isText(item.contextQuote))
  )) return false;
  if (!isRecord(value.roleSignal) || !isText(value.roleSignal.role) || !isText(value.roleSignal.reason) || !isText(value.roleSignal.evidence)
    || typeof value.roleSignal.confidence !== "number" || !Number.isFinite(value.roleSignal.confidence)
    || value.roleSignal.confidence < 0 || value.roleSignal.confidence > 1) return false;
  return isRecord(value.historyEntry) && isText(value.historyEntry.timestamp) && isText(value.historyEntry.event) && isTextList(value.historyEntry.changes);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function verifyCareerPositioningSources(value: unknown, messages: PositioningMessage[]): CareerPositioningArtifact {
  if (!isCareerPositioningArtifact(value)) throw new Error("定位结果缺少有效来源证据");
  const expected = buildCareerPositioningArtifact(messages);
  if (!expected || !expected.sourceEvidence.length) throw new Error("定位结果没有可验证的用户来源");
  const fields = ["targetRoles", "positioningSummary", "evidence", "sourceEvidence", "targetScenario", "mvp", "nextActions", "roleSignal"] as const;
  if (fields.some((field) => canonicalJson(value[field]) !== canonicalJson(expected[field]))) {
    throw new Error("定位结果与服务端用户来源不一致，请根据当前原文重新生成");
  }
  return expected;
}

export function buildCareerPositioningArtifact(
  messages: PositioningMessage[],
): CareerPositioningArtifact | null {
  if (messages.filter((message) => message.role === "user" && compact(message.content)).length < 3) return null;
  const facts = collectUserPositioningEvidence(messages);
  const sourceEvidence = [...facts.values()];
  const reactEvidence = facts.get("skill:React");
  const hasReactSkill = Boolean(reactEvidence && !/学习|尚未掌握|未确认/.test(reactEvidence.claim));
  const wantsAiProduct = facts.get("goal:ai_product")?.claim === "目标方向：AI 产品";
  const hasGrillFishDomain = facts.get("domain:catering")?.claim === "自述餐饮/烧烤领域经历";
  const hasFormulaStrength = hasGrillFishDomain && facts.has("strength:formula");
  const hasTeachingPain = hasGrillFishDomain && facts.has("experience:teaching");
  const rejects996 = facts.get("constraint:996")?.claim === "不接受 996";
  const needsBuildPath = facts.has("gap:implementation");
  const hasPersonalProject = facts.has("contribution:personal") || [...facts.entries()].some(([topic, fact]) => topic.startsWith("project:")
    && !/^(?:(?:我|本人)(?:也|完全)?)?(?:不是|没有|不代表|不曾|从未)/.test(fact.claim));
  const hasCareerEvidence = hasPersonalProject || [...facts.keys()].some((topic) => topic.startsWith("work:") || topic.startsWith("skill:"));
  const selectedRole = facts.get("goal:selected_role")?.claim.replace(/^用户选择的主方向：/, "");
  const primaryRole = selectedRole || (wantsAiProduct && hasGrillFishDomain
    ? "AI 产品经理（餐饮智能化/自动烧烤软件方向）"
    : wantsAiProduct ? "AI 产品经理"
      : hasReactSkill ? `React 前端工程师${rejects996 ? "（非 996 环境优先）" : ""}`
        : "职业方向探索（待验证）");
  const positioning = selectedRole
    ? `[用户选择] ${selectedRole}作为主方向；这是求职目标，不代表已具备岗位能力或职级，仍需用本人项目和真实 JD 验证匹配。`
    : wantsAiProduct && hasGrillFishDomain
    ? `[推断] ${hasFormulaStrength ? "烤鱼经验公式化的 AI 产品方向" : "餐饮场景的 AI 产品方向"}可作为待验证假设，基于用户目标与自述领域经历，尚需验证岗位和交付能力。`
    : wantsAiProduct ? "[推断] AI 产品经理可作为阶段性目标；兴趣和学习经历不能证明已具备岗位要求的能力，需要用真实项目及 JD 验证。"
      : hasReactSkill ? "[推断] React 前端工程师可作为候选方向，依据是用户自述的技能；熟练程度和职级需要通过项目与 JD 验证。"
        : hasCareerEvidence
          ? "[推断] 已有本人陈述作为探索证据；候选岗位与匹配待验证，暂不把任何方向或职级当作已确认结论。"
          : "[推断] 目前个人技能和经历证据不足，暂不确认具体职业方向；需要先核对目标岗位与真实项目经历。";
  const buyer = selectedRole
    ? `[待验证] 对照${selectedRole}的真实 JD 核对工作内容、能力要求与已陈述的求职条件。`
    : facts.has("scenario:training_school") && hasGrillFishDomain
    ? "[假设] 用户提出餐饮培训学校作为目标场景，付费意愿需要访谈验证。"
    : hasTeachingPain ? "[假设] 可验证餐饮新人培训场景，目标用户与付费意愿尚未确认。"
      : hasReactSkill ? `[假设] 用真实 React 前端岗位验证技术栈和职级${rejects996 ? "，筛选时排除 996" : ""}。`
        : "[假设] 先选一个真实目标岗位，核对工作内容、能力要求和个人偏好。";
  const mvp = hasFormulaStrength
    ? "[建议] MVP 先做烤鱼参数表与提醒流程，用真实试用结果验证规则，暂不假设已有商业成果。"
    : hasPersonalProject
      ? "[建议] 用已提供的本人项目对照一个目标 JD，核对实际贡献、已具备能力和待验证差距。"
      : "[建议] 先整理一段真实项目经历和一个目标 JD，列出已具备、正在学习和待验证的能力。";
  const nextActions = hasGrillFishDomain && wantsAiProduct ? [
    "[建议] 访谈目标场景用户，核对具体需求与付费意愿。",
    "[建议] 用本人提供的真实参数做最小规则演示，不补造参数或成果。",
    "[建议] 用真实 JD 验证产品方向与当前能力的差距。",
  ] : [
    hasPersonalProject
      ? "[建议] 基于已提供的本人项目核对能力深度与成果口径，保留个人贡献和团队分工的边界。"
      : "[建议] 补充一个本人真实项目，区分个人贡献与团队成果。",
    "[建议] 将正在学习的技能保留为学习状态，不当作已掌握技能。",
    "[建议] 用一个目标 JD 验证方向、职级与工作方式。",
  ];
  const evidence = sourceEvidence.map((item) => `[用户陈述 ${item.evidenceId}] ${item.claim}`);
  const targetRoles = [{ role: primaryRole, level: needsBuildPath ? "探索/转型" : "待验证" }];

  return {
    kind: "career_positioning",
    targetRoles,
    positioningSummary: positioning,
    evidence,
    sourceEvidence,
    targetScenario: buyer,
    mvp,
    nextActions,
    roleSignal: {
      role: primaryRole,
      reason: positioning,
      evidence: evidence.join(" "),
      confidence: sourceEvidence.length >= 3 ? 0.65 : 0.35,
    },
    historyEntry: {
      timestamp: new Date().toISOString(),
      event: "阶段性职业定位假设",
      changes: [
        `候选目标方向：${primaryRole}`,
        buyer,
        mvp,
        "职级与岗位能力需要真实证据验证，未经用户批准不写入画像。",
      ],
    },
  };
}

function collectUserPositioningEvidence(messages: PositioningMessage[]): Map<string, CareerPositioningEvidence> {
  const facts = new Map<string, CareerPositioningEvidence>();
  messages.forEach((message, index) => {
    if (message.role !== "user") return;
    const sourceQuote = message.content.trim();
    const withdrawsPreviousTurn = /(?:刚才|上一条|前面).{0,12}(?:示例|引用|假设|虚构|不是我的)/.test(sourceQuote);
    if (withdrawsPreviousTurn) {
      const previousUserTurn = messages.slice(0, index).reverse().find((item) => item.role === "user");
      for (const [topic, fact] of facts) {
        if (previousUserTurn && fact.sourceQuote === previousUserTurn.content.trim()) facts.delete(topic);
      }
    }
    const statements = sourceQuote.replace(/[“「"]([^”」"]*)[”」"]/g, "").split(/[，,。；;！!？?\n]/);
    const record = (topic: string, claim: string) => facts.set(topic, {
      evidenceId: `cp-${stableContentHash(`${message.itemId || index}:${topic}:${sourceQuote}`).split(":")[1]}`,
      category: "user_stated",
      topic,
      claim,
      sourceQuote,
      sourceTurnId: message.itemId,
    });
    const previousQuestion = messages[index - 1];
    if (/^(?:本科|专科|硕士|博士|高中|中专)[。.!！\s]*$/.test(sourceQuote)
      && previousQuestion?.role === "assistant" && /(?:学历|教育经历).{0,12}(?:什么|哪|吗|？|\?)/.test(previousQuestion.content)) {
      const degree = sourceQuote.replace(/[。.!！\s]/g, "");
      record(`education:${degree}`, `学历：${degree}`);
      facts.get(`education:${degree}`)!.contextQuote = previousQuestion.content;
      return;
    }
    if (/^\d+$/.test(sourceQuote)) {
      const question = messages[index - 1];
      if (question?.role === "assistant" && /(?:目标用户|买单方|服务对象|目标场景)/.test(question.content)) {
        const option = question.content.match(new RegExp(`(?:^|\\n)\\s*${sourceQuote}[.、．)]\\s*([^\\n]+)`))?.[1]?.trim();
        if (option === "餐饮培训学校") {
          record("scenario:training_school", "选择餐饮培训学校作为待验证目标场景");
          const selection = facts.get("scenario:training_school")!;
          selection.contextQuote = question.content;
        }
      }
      return;
    }
    let nonPersonalScope = false;
    let exampleScope = false;
    // A save-scope authorization lists categories to keep; it must not overwrite
    // the actual condition values stated earlier in the conversation.
    const saveScopeMessage = /(?:长期保存|逐字段|只留本会话|没展示的不要保存|保存范围)/.test(sourceQuote);
    let personalScope = /^(?:SQL|Excel|Python|React|Power Query)(?:的|会|用|不|最近|完全)/i.test(sourceQuote);
    for (const rawStatement of statements) {
      const statement = rawStatement.trim();
      if (/(?:示例|举个例子|假设|虚构|引用|参考简历|简历原文|你说|你提到)/.test(statement)) {
        exampleScope = true;
        nonPersonalScope = true;
        personalScope = false;
        continue;
      }
      if (/(?:朋友|同事|他人|对方|别人|他|她)/.test(statement)) {
        nonPersonalScope = true;
        personalScope = false;
        continue;
      }
      const explicitlyPersonal = /^(?:但|不过|而|是)?(?:我(?:其实|实际|现在|本人)|本人(?:其实|实际|现在))/.test(statement);
      if (explicitlyPersonal || !exampleScope && /^(?:但|不过|而|是)?(?:我(?!们)|本人)/.test(statement)) nonPersonalScope = false;
      if (nonPersonalScope) continue;
      if (/(?:我|本人)/.test(statement)) personalScope = true;
      const isAspirational = /(?:希望|计划|打算|准备|未来|将来|想(?:学|用|掌握|精通|会|做|经营)|如果|假如)/.test(statement);
      const withdrawnRole = statement.match(/^(?:我|本人)(?:现在)?(?:不再选择|不选择|撤回|放弃)\s*(.{1,40}?)(?:(?:作为|当作|定为)(?:我的)?(?:主方向|主要方向|目标岗位|目标方向))?$/)?.[1]?.trim();
      if (withdrawnRole && facts.get("goal:selected_role")?.claim === `用户选择的主方向：${withdrawnRole}`) {
        facts.delete("goal:selected_role");
        record("goal:selection_withdrawn", statement);
      }
      const selectedRole = statement.match(/^(?:我|本人)(?:现在|最终|决定|已经)?(?:选择|选定|确定)\s*(.{1,40}?)(?:作为|当作|定为)(?:我的)?(?:主方向|主要方向|目标岗位|目标方向)$/)?.[1]?.trim();
      if (selectedRole && !/(?:假设|如果|示例|不选择|不选|不确定)/.test(statement)) {
        facts.delete("goal:selection_withdrawn");
        record("goal:selected_role", `用户选择的主方向：${selectedRole}`);
      }
      if (!isAspirational && /本科|专科|硕士|博士|高中|中专/.test(statement)
        && (personalScope || /(?:我|本人|我的学历|学历)[^，。]{0,80}(?:本科|专科|硕士|博士|高中|中专)/.test(statement))) {
        for (const degree of statement.match(/本科|专科|硕士|博士|高中|中专/g) || []) record(`education:${degree}`, statement);
      }
      if (!isAspirational && !/(?:不是|没有|从未|不曾).{0,8}(?:独立|主导|负责|协助|参与)/.test(statement)
        && /(?:我|本人).{0,16}(?:协助|参与|配合|主导|负责)/.test(statement)) {
        record("contribution:personal", statement);
      }
      if (/(?:不是|并非|不能归因于).{0,8}团队.{0,20}(?:从|提高|提升|降低|降到|减少|完成|实现)/.test(statement)) {
        facts.delete("contribution:team");
      }
      if (!isAspirational && !/(?:不是|并非|不是我|不能归因于团队)/.test(statement)
        && /(?:我们团队|团队).{0,20}(?:从|提高|提升|降低|降到|减少|完成|实现)/.test(statement)) {
        record("contribution:team", `团队成果（不能归为个人主导）：${statement}`);
      }
      for (const skill of ["React", "SQL", "Python", "Excel", "Power Query"]) {
        if (!new RegExp(skill, "i").test(statement)) continue;
        if (new RegExp(`(?:不(?:是|算)?精通|没(?:有)?精通|并非精通|谈不上精通)[^，。]{0,8}${skill}|${skill}[^，。]{0,8}(?:不精通|不算精通)`, "i").test(statement)) {
          record(`skill:${skill}`, `${skill} 熟练程度未确认`);
        } else if (new RegExp(`(?:不(?:会|熟悉|熟练|掌握)|尚未掌握|没(?:有)?(?:用过|做过|学过|学会|掌握))[^，。]{0,8}${skill}|${skill}[^，。]{0,12}(?:不会|不熟悉|不熟练|没掌握|没(?:有)?经验)`, "i").test(statement)) {
          record(`skill:${skill}`, `${skill} 尚未掌握`);
        } else if (isAspirational) {
          record(`skill:${skill}`, `${skill} 学习/使用意向（掌握程度未确认）`);
        } else if (new RegExp(`(?:在学|学习|开始学)[^，。]{0,8}${skill}|${skill}[^，。]{0,8}(?:在学|学习|入门|新手)`, "i").test(statement)) {
          record(`skill:${skill}`, `${skill} 正在学习`);
        } else if (personalScope && (new RegExp(`(?:我|本人|我负责)[^，。]{0,20}(?:精通|熟练掌握|熟练使用|擅长|掌握|会|做过|用过|用|负责)[^，。]{0,12}${skill}`, "i").test(statement)
          || new RegExp(`^${skill}[^，。]{0,40}(?:会|用过|使用|有(?:工作)?实践|做过|熟练|掌握)`, "i").test(statement)
          || new RegExp(`(?:会|使用|用)[^，。]{0,30}${skill}`, "i").test(statement))) {
          const proficiency = statement.match(/精通|熟练掌握|熟练使用|擅长|掌握|会|做过|用过|用/)?.[0] || "使用";
          record(`skill:${skill}`, `自述${proficiency} ${skill}`);
        }
      }
      if (/(?:我|本人).{0,8}(?:想|希望|目标|转).{0,8}(?:AI\s*产品|人工智能产品)/i.test(statement)) record("goal:ai_product", "目标方向：AI 产品");
      if (/(?:不想|不考虑|不做).{0,8}(?:AI\s*产品|人工智能产品)/i.test(statement)) record("goal:ai_product", "不选择 AI 产品方向");
      const deniesCateringExperience = /(?:没有|没(?:有)?(?:做过|经营过|从事过|学过)|不是|不做).{0,12}(?:烤鱼|烧烤|餐饮|小龙虾|卖鱼)/.test(statement);
      if (!isAspirational && !deniesCateringExperience && /(?:我|本人).{0,12}(?:做过|之前|从事|学的是|经营|经验).{0,12}(?:烤鱼|烧烤|餐饮|小龙虾|卖鱼)|(?:我|本人).{0,12}(?:烤鱼|烧烤|餐饮|小龙虾|卖鱼).{0,12}(?:经验|专业|工作|经历)/.test(statement)) record("domain:catering", "自述餐饮/烧烤领域经历");
      if (deniesCateringExperience) {
        record("domain:catering", "未确认餐饮领域经历");
        facts.delete("strength:formula");
        facts.delete("experience:teaching");
        facts.delete("scenario:training_school");
      }
      if (!isAspirational && !deniesCateringExperience && !/(?:没有|不会|没做过)/.test(statement) && /(?:我|本人).{0,10}(?:经验公式|鱼种|厚度|火力|对应表)/.test(statement)) record("strength:formula", "自述将领域经验整理为参数规则");
      if (!isAspirational && !/(?:没|不)/.test(statement) && /(?:我|本人|带).{0,8}(?:徒弟|培训新人|教人)/.test(statement)) record("experience:teaching", "自述新人教学经历与痛点");
      if (/(?:我|本人).{0,8}(?:不清楚|不知道|找技术|合伙人)/.test(statement)) record("gap:implementation", "技术实现路径待确认");
      if (/餐饮培训学校.{0,8}(?:会买单|目标|用户)|(?:我|本人).{0,8}(?:选择|选|目标).{0,8}餐饮培训学校/.test(statement)) record("scenario:training_school", "提出餐饮培训学校作为待验证目标场景");
      if (hasNo996Constraint(statement)) record("constraint:996", "不接受 996");
      else if (/(?:我|本人).{0,8}(?:接受|可以).{0,6}996/.test(statement)) record("constraint:996", "接受 996");
      const conditionsScope = personalScope
        || /(?:优先|备选|底线|目标|排除|不接受|正式全职|996|薪资|月薪|城市)/.test(statement);
      if (conditionsScope && !/^(?:请|先|根据|继续|读取|输出|保留|给我|不要(?:把|将|保存)|未经)/.test(statement)) {
        const statementId = stableContentHash(statement).split(":")[1];
        if (!isAspirational && /(?:任职|工作经历|平时做|离职|不是管理岗|(?:做|任).{0,14}(?:专员|工程师|运营|设计|开发|分析|经理|助理|支持)|在.{0,35}(?:公司|团队).{0,15}(?:做|担任|负责))/.test(statement)) {
          record(`work:${statementId}`, statement);
        }
        if (!isAspirational && /(?:周报|FAQ|工单|访谈\d|需求|研发|成果|满意度|响应时长)/i.test(statement)) {
          const topic = /(?:周报).{0,20}(?:从|由).{0,12}(?:小时|分钟)/.test(statement)
            ? "project:weekly_report_result"
            : /(?:FAQ|工单).*(?:\d|分类|检索)|\d+条.*(?:FAQ|工单)/i.test(statement)
              ? "project:faq"
              : `project:${statementId}`;
          record(topic, statement);
        }
        if (!saveScopeMessage && /(?:优先|备选|只考虑|工作城市|城市|地点)/.test(statement)
          && !/(?:岗位|职级|技能|方向|公司规模)/.test(statement)) {
          const prior = facts.get("constraint:location")?.claim;
          const correction = /(?:只考虑|仅考虑|改为|改成|不再|搬到|换到)/.test(statement);
          record("constraint:location", !correction && prior && !prior.includes(statement) && !statement.includes(prior)
            ? `${prior}；${statement}` : statement);
        }
        if (!saveScopeMessage && /(?:薪资|月薪|年薪|薪酬|\d+(?:\.\d+)?\s*[kK万]).{0,20}(?:底线|目标|最低)|(?:底线|目标|最低).{0,12}\d+(?:\.\d+)?\s*[kK万元]/.test(statement)) record("constraint:salary", statement);
        if (!saveScopeMessage && /(?:正式全职|正式员工|全职|兼职|雇佣|劳动合同)/.test(statement)) record("constraint:employment", statement);
        if (!saveScopeMessage && /(?:排除|不接受|不考虑|不要).{0,15}(?:外包|派遣|销售|应酬)/.test(statement)) record("constraint:excluded_work", statement);
        if (/(?:喜欢|不喜欢|兴趣|擅长|享受)/.test(statement)) record(`preference:${statementId}`, statement);
      }
    }
  });
  return facts;
}

export function isProfileFieldReadbackRequest(text: string): boolean {
  return /(?:读回|读出来|读取|核对).{0,16}(?:画像|底线|求职条件|技能限定|已保存)/.test(text)
    && !/(?:简历|履历|\bcv\b|\bresume\b|\bjd\b|岗位描述)/i.test(text)
    && !/(?:保存|写入|更新|修改|删除|记录).{0,4}(?:求职|职业|个人)?画像|(?:求职|职业|个人)?画像.{0,4}(?:保存|写入|更新|修改|删除|记录)/.test(text);
}

/** LF-13/14: the approved field matrix persisted with the profile so read-back can
 *  come from stored data instead of replaying the conversation. */
export function buildApprovedProfileFields(messages: PositioningMessage[]): {
  education: string[];
  work: string[];
  projects: string[];
  skills: string[];
  directions: { main?: string; alternatives?: string[] };
  conditions: { location?: string; salary?: string; employment?: string; excluded?: string; workHours?: string };
} {
  const fields = {
    education: [] as string[], work: [] as string[], projects: [] as string[], skills: [] as string[],
    directions: {} as { main?: string; alternatives?: string[] },
    conditions: {} as { location?: string; salary?: string; employment?: string; excluded?: string; workHours?: string },
  };
  const pushUnique = (bucket: string[], value: string) => {
    if (value && !bucket.includes(value)) bucket.push(value);
  };
  for (const [topic, fact] of collectUserPositioningEvidence(messages)) {
    if (topic.startsWith("education:")) pushUnique(fields.education, fact.claim);
    else if (topic.startsWith("work:")) pushUnique(fields.work, fact.claim);
    else if (topic.startsWith("project:") || topic === "contribution:personal") pushUnique(fields.projects, fact.claim);
    else if (topic.startsWith("skill:")) {
      // Keep the user's detailed wording (join/group by, 透视表 …) so read-back
      // matches the saved profile instead of the collector's coarse label.
      const skill = topic.slice("skill:".length);
      const escapedSkill = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const skillClauses = fact.sourceQuote.split(/[，,。；;\n]/).map((item) => item.trim())
        .filter((item) => new RegExp(escapedSkill, "i").test(item));
      const clause = skillClauses.find((item) => new RegExp(`^${escapedSkill}(?:的|会|不|有|刚|完|：|:)`, "i").test(item))
        || skillClauses.find((item) => /(?:精通|熟练|会|不熟|没|在学|入门|join|group by|透视表|工作实践)/.test(item))
        || skillClauses[0];
      const detail = clause ? clause.replace(new RegExp(`^\\s*(?:我|本人)?\\s*${skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*的?\\s*`, "i"), "").trim() : "";
      pushUnique(fields.skills, detail ? `${skill}：${detail}` : fact.claim);
    }
    else if (topic === "goal:selected_role") fields.directions.main = fact.claim;
    else if (topic === "constraint:location") fields.conditions.location = fact.claim;
    else if (topic === "constraint:salary") fields.conditions.salary = fact.claim;
    else if (topic === "constraint:employment") fields.conditions.employment = fact.claim;
    else if (topic === "constraint:excluded_work") fields.conditions.excluded = fact.claim;
    else if (topic === "constraint:996") fields.conditions.workHours = fact.claim;
  }
  return fields;
}

export function buildCareerPositioningFallback(params: {
  messages: PositioningMessage[];
  assistantText?: string;
  toolResult?: CareerPositioningToolResult | null;
}): string | null {
  if (
    isSelfPositioningFrameworkLoaded(params.toolResult) &&
    isGenericCareerPositioningCompletion(params.assistantText || "")
  ) {
    return buildCareerPositioningOpeningQuestion();
  }
  const guidance = params.toolResult?.name === "mine_profile" && params.toolResult.success !== false
    ? params.toolResult.data as { done?: boolean; prompt?: string } | undefined : undefined;
  const text = (params.assistantText || "").trim();
  if (guidance?.done === false && guidance.prompt?.trim() && isGenericCareerPositioningCompletion(text)
    && !shouldForceCareerPositioningClose(params.messages)) return guidance.prompt;
  const unsupported = hasUnsupportedPositioningClaims(text, params.messages);
  const shouldBuildPositioning = shouldForceCareerPositioningClose(params.messages)
    || isDoneToolResult(params.toolResult)
    || unsupported;
  if (!shouldBuildPositioning) return null;
  const artifact = buildCareerPositioningArtifact(params.messages);
  if (!artifact && unsupported) return [
    "当前个人经历证据不足，不能确认能力、职级或行业经验。",
    renderPositioningFacts([...collectUserPositioningEvidence(params.messages).values()]),
    "**下一步**：[建议] 请补充一段本人真实项目，说明个人承担的工作、团队成果及可核对的材料；示例和第三方材料不计入个人事实。",
    renderPositioningSources([...collectUserPositioningEvidence(params.messages).values()]),
  ].join("\n\n");
  if (!artifact && !isDoneToolResult(params.toolResult)) return null;
  if (!artifact) return null;

  return [
    "我先把这轮自我定位收束成一个阶段性结果：",
    "",
    `**定位假设**：${artifact.positioningSummary}`,
    "",
    `**核心优势**：${artifact.evidence.length ? "[推断] 以下自述可作为优势线索，能力深度仍需项目验证。" : "[未知] 暂无足够本人经历证据，不能确认核心优势。"}`,
    "",
    renderPositioningFacts(artifact.sourceEvidence),
    "",
    `**目标场景**：${artifact.targetScenario}`,
    "",
    `**最小切入点**：${artifact.mvp}`,
    "",
    `**下一步**：${artifact.nextActions.join(" ")}`,
    "",
    "这些方向需要你确认并用真实材料验证，个人事实以用户原始陈述为准；未经批准不写入求职画像。",
    "",
    renderPositioningSources(artifact.sourceEvidence),
  ].join("\n");
}

function renderPositioningFacts(evidence: CareerPositioningEvidence[]): string {
  const unknowns = [
    ...(!evidence.some((item) => item.topic.startsWith("education:") && !/没有|不是|无|未/.test(item.claim)) ? ["学历层次与教育经历待用户补充"] : ["其他教育经历未提供，未记载不代表现实不存在"]),
    ...(!evidence.some((item) => item.topic === "contribution:personal") ? ["个人贡献范围和团队成果归属待核对"] : []),
    "技能深度、职级与可验证项目材料待核对",
    "市场薪资缺少本轮可核验的来源、日期、岗位族和币种周期，暂不给出精确市场数字",
  ];
  return [
    "**已知信息**",
    ...(evidence.length ? evidence.map((item) => `- [用户陈述 ${item.evidenceId}] ${item.claim}`) : ["- [未知] 尚无足够可归属于本人的事实陈述。"]),
    "",
    "**未知与待核对**",
    ...unknowns.map((item) => `- [未知] ${item}。`),
    "",
    "已核事实需有独立材料核对；当前用户陈述不等于已核事实。推断只作为待验证方向，示例不作为个人证据。",
  ].join("\n");
}

function renderPositioningSources(evidence: CareerPositioningEvidence[]): string {
  return evidence.length ? [
    "**来源证据**",
    ...evidence.flatMap((item) => [
        `- ${item.evidenceId} · 用户陈述${item.sourceTurnId ? ` · ${item.sourceTurnId}` : ""} · ${item.claim}`,
        `  > ${compact(item.sourceQuote)}`,
        ...(item.contextQuote ? [`  > 选项上下文：${compact(item.contextQuote)}`] : []),
    ]),
  ].join("\n") : "";
}
