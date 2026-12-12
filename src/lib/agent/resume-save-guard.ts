import { validateDocumentFieldContent } from "@/lib/agent/verified-action";

export type ResumeSectionId = "summary" | "experience" | "projects" | "education" | "skills";

type ResumeSaveGuardMessage = { role: string; content: string; toolResult?: unknown };

export interface ResumeSavePlan {
  section: ResumeSectionId;
  content: string;
  reason: "direct-pasted-revision" | "recent-optimization-result" | "recent-assistant-proposal";
  draftId?: string;
}

export type ResumeEditProposalAction = "apply" | "discard" | "rollback";

export interface ResumeEditProposalActionPlan {
  action: ResumeEditProposalAction;
  proposalId: string;
}

export interface ResumeSectionValidation {
  valid: boolean;
  reason?: string;
}

const SAVE_INTENT_RE = /(应用|保存|写入|确认|采用|选择|选用|用这个|就这个|直接改|帮我改|替我改|改了|没改|没有保存|没保存|落到简历|同步到简历)/i;
const REFERENCE_RESUME_RE = /(优秀|参考|标杆|样例|范例).{0,12}(简历|CV|履历)|(简历|CV|履历).{0,12}(优秀|参考|标杆|样例|范例)/i;
const SAVE_CLAIM_RE = /(已|已经|成功).{0,8}(保存|写入|更新|同步).{0,12}(简历|CV|技能|技能清单|板块)|已更新「.+」板块到 CV/i;
const PROPOSAL_ID_RE = /\brep[_-][A-Za-z0-9._-]+\b/g;
const DRAFT_ID_RE = /\bdraft_[A-Za-z0-9._-]+\b/g;
const PROPOSAL_CONTEXT_RE = /(简历修改提案|修改提案|提案|proposal|rep[_-][A-Za-z0-9._-]+)/i;
const PROPOSAL_APPLY_RE = /^(应用|保存|写入|采用|用这个|就这个|apply)/i;
const PROPOSAL_DISCARD_RE = /^(废弃|丢弃|删除提案|discard)/i;
const PROPOSAL_ROLLBACK_RE = /^(回滚|撤销|还原|恢复|退回|rollback)/i;

const SECTION_HINTS: Array<[ResumeSectionId, RegExp]> = [
  ["skills", /(技能清单|专业技能|技能|核心能力|技术工具|领域理解|skills?)/i],
  ["projects", /(项目经验|项目经历|项目|projects?)/i],
  ["experience", /(工作经历|实习经历|经历|experience|work)/i],
  ["summary", /(个人概述|个人总结|自我评价|概述|summary)/i],
  ["education", /(教育背景|教育经历|学历|education)/i],
];

const SECTION_MIN_COMPACT_LENGTH: Record<ResumeSectionId, number> = {
  summary: 20,
  experience: 80,
  // A zero-start candidate may have exactly one work-internal project. Requiring 80
  // characters forced the model to pad or fabricate; placeholder detection below still
  // rejects "替换为/保持不变" and other non-resume content.
  projects: 20,
  education: 10,
  skills: 20,
};

const NON_RESUME_CONTENT_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(?:替换为|修改为|改为)\s*[：:]?\s*$/i, reason: "内容停在“替换为/改为”占位符，没有真实正文" },
  { pattern: /(?:保持原有|保持不变|不动).{0,40}(?:替换为|修改为|改为)/i, reason: "内容是修改指令，不是可保存的简历正文" },
  { pattern: /(?:工作经历|项目经验|项目经历|技能清单|个人概述).{0,40}→\s*(?:替换为|修改为|改为)\s*[：:]?\s*$/i, reason: "内容是板块替换说明，不是完整板块正文" },
  { pattern: /^\s*\|?\s*修改前\s*\|\s*修改后\s*\|\s*原因\s*\|?/im, reason: "内容是修改对照表，不应直接写入简历" },
  { pattern: /已更新「.+」板块到 CV|打开\s+https?:\/\/localhost/i, reason: "内容是工具结果或页面提示，不是简历正文" },
  { pattern: /(?:达到处理上限|重新提问|被截断|补读完整|正在分析|马上给你结果)/i, reason: "内容包含对话过程或失败提示，不是简历正文" },
];

function cleanRevisionContent(raw: string): string {
  return raw
    .replace(/\r/g, "")
    .replace(/^[ \t]*(?:✅|✔️?)?\s*(?:改为|修改后|新版|优化后)\s*[：:]\s*/i, "")
    .replace(/\n\s*(?:模型输出|但是我|我去简历页面|并没有保存|没有保存|啥情况)[\s\S]*$/i, "")
    .replace(/\n\s*(?:🔄\s*)?原版[\s\S]*$/i, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inferSectionId(...texts: string[]): ResumeSectionId {
  const joined = texts.filter(Boolean).join("\n");
  for (const [section, pattern] of SECTION_HINTS) {
    if (pattern.test(joined)) return section;
  }
  return "experience";
}

function isSubstantialRevision(content: string): boolean {
  const compact = content.replace(/\s/g, "");
  return compact.length >= 20 && validateResumeSectionContent("skills", content, { skipMinLength: true }).valid && !/(请确认|回复|选择|保存哪|要用哪)/.test(content);
}

export function validateResumeSectionContent(
  section: ResumeSectionId,
  content: string,
  options: { skipMinLength?: boolean } = {},
): ResumeSectionValidation {
  const trimmed = content.replace(/\r/g, "").trim();
  const compact = trimmed.replace(/\s/g, "");
  if (!compact) return { valid: false, reason: "内容为空" };

  for (const { pattern, reason } of NON_RESUME_CONTENT_PATTERNS) {
    if (pattern.test(trimmed)) return { valid: false, reason };
  }

  const minLength = SECTION_MIN_COMPACT_LENGTH[section];
  if (!options.skipMinLength && compact.length < minLength) {
    return { valid: false, reason: `内容过短，不像完整的${section === "projects" ? "项目经验" : "简历"}板块` };
  }

  const generic = validateDocumentFieldContent(trimmed, {
    minCompactLength: options.skipMinLength ? 1 : minLength,
    targetLabel: section,
  });
  if (!generic.valid) return { valid: false, reason: generic.reason || "内容未通过写入校验" };

  return { valid: true };
}

function extractAfterRevisionMarker(text: string): string | null {
  const marker = text.match(/(?:✅|✔️?)?\s*(?:改为|修改后|新版|优化后)\s*[：:]/i);
  if (!marker || marker.index === undefined) return null;
  const after = text.slice(marker.index + marker[0].length);
  const cleaned = cleanRevisionContent(after);
  return isSubstantialRevision(cleaned) ? cleaned : null;
}

function requestedVariantIndex(userText: string): number {
  if (/(第三|第3|方案\s*3|版本\s*3)/i.test(userText)) return 2;
  if (/(第二|第2|方案\s*2|版本\s*2)/i.test(userText)) return 1;
  return 0;
}

function extractVariantFromOptimization(content: string, userText: string): string | null {
  if (!/优化方案|改写方案|###/.test(content)) return null;
  const variants: string[] = [];
  const headings = Array.from(content.matchAll(/^###\s+.+$/gm));
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    const start = (heading.index || 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    const cleaned = content.slice(start, end)
      .replace(/^\*?策略[：:][\s\S]*?$/gim, "")
      .replace(/\n\s*(?:---|⚠️)[\s\S]*$/i, "")
      .trim();
    if (isSubstantialRevision(cleaned)) variants.push(cleaned);
  }
  if (variants.length > 0) return variants[Math.min(requestedVariantIndex(userText), variants.length - 1)];

  const body = content
    .replace(/^##\s+.+优化方案\s*/m, "")
    .replace(/\n\s*(?:---|⚠️)[\s\S]*$/i, "")
    .trim();
  return isSubstantialRevision(body) ? body : null;
}

function recentMessages(messages: ResumeSaveGuardMessage[]): ResumeSaveGuardMessage[] {
  return messages.slice(Math.max(0, messages.length - 8));
}

export function buildResumeSavePlan(messages: ResumeSaveGuardMessage[], toolWhitelist?: string[]): ResumeSavePlan | null {
  if (toolWhitelist && !toolWhitelist.includes("save_resume_section")) return null;
  const latestUser = [...messages].reverse().find((message) => message.role === "user" && message.content.trim());
  const userText = latestUser?.content || "";
  if (!SAVE_INTENT_RE.test(userText)) return null;
  if (REFERENCE_RESUME_RE.test(userText)) return null;

  const explicitDraftId = Array.from(userText.matchAll(DRAFT_ID_RE)).at(-1)?.[0];
  for (const message of recentMessages(messages).reverse()) {
    if (message === latestUser) continue;
    const draftIds = Array.from((message.content || "").matchAll(DRAFT_ID_RE)).map((match) => match[0]);
    const selectedDraftId = explicitDraftId || draftIds[Math.min(requestedVariantIndex(userText), Math.max(0, draftIds.length - 1))];
    if (selectedDraftId) {
      return {
        section: inferSectionId(userText, message.content),
        content: "",
        reason: "recent-optimization-result",
        draftId: selectedDraftId,
      };
    }
  }

  const pasted = extractAfterRevisionMarker(userText);
  if (pasted) {
    const section = inferSectionId(userText, pasted);
    if (!validateResumeSectionContent(section, pasted).valid) return null;
    return {
      section,
      content: pasted,
      reason: "direct-pasted-revision",
    };
  }

  for (const message of recentMessages(messages).reverse()) {
    if (message === latestUser) continue;
    const content = message.content || "";
    const optimized = extractVariantFromOptimization(content, userText);
    if (optimized) {
      const section = inferSectionId(userText, content);
      if (!validateResumeSectionContent(section, optimized).valid) continue;
      return {
        section,
        content: optimized,
        reason: "recent-optimization-result",
      };
    }
    const proposal = extractAfterRevisionMarker(content);
    if (proposal) {
      const section = inferSectionId(userText, content, proposal);
      if (!validateResumeSectionContent(section, proposal).valid) continue;
      return {
        section,
        content: proposal,
        reason: "recent-assistant-proposal",
      };
    }
  }

  return null;
}

function latestProposalIdFromMessages(messages: ResumeSaveGuardMessage[]): string {
  for (const message of recentMessages(messages).reverse()) {
    if (message.role !== "assistant" && message.role !== "tool") continue;
    const toolResult = message.toolResult && typeof message.toolResult === "object" ? message.toolResult as Record<string, unknown> : {};
    const payload = toolResult.uiPayload && typeof toolResult.uiPayload === "object" ? toolResult.uiPayload as Record<string, unknown> : undefined;
    if (payload && String(payload.type || "").startsWith("resume_edit_proposal")
      && typeof payload.id === "string" && /^rep[_-][A-Za-z0-9._-]+$/.test(payload.id)) return payload.id;
    const matches = Array.from((message.content || "").matchAll(PROPOSAL_ID_RE));
    const ids = [...new Set(matches.map((match) => match[0]))];
    if (ids.length > 0) return ids.length === 1 ? ids[0] : "";
  }
  return "";
}

export function buildResumeEditProposalActionPlan(messages: ResumeSaveGuardMessage[]): ResumeEditProposalActionPlan | null {
  const latestUser = [...messages].reverse().find((message) => message.role === "user" && message.content.trim());
  const userText = latestUser?.content || "";
  if (!userText) return null;
  const commandText = userText.replace(/^不要了[，,\s]+(?=废弃|丢弃|删除提案|discard)/i, "")
    .replace(/^(?:请|帮我|直接|确认|批准|同意|[，,\s])*/i, "");
  if (/(?:不要|不应用|不保存|不同意|拒绝|取消|算了|don't|do not|reject|deny)|[？?]|(?:如何|怎么|为什么|解释|改成|改为|替换|再优化|重新优化|explain|change to)/i.test(commandText)) return null;

  const explicitIds = [...new Set(Array.from(userText.matchAll(PROPOSAL_ID_RE)).map((match) => match[0]))];
  if (explicitIds.length > 1) return null;
  const explicitId = explicitIds[0] || "";
  const hasProposalContext = PROPOSAL_CONTEXT_RE.test(userText) || Boolean(explicitId) || recentMessages(messages).some((message) => PROPOSAL_CONTEXT_RE.test(message.content || ""));
  if (!hasProposalContext) return null;

  const action: ResumeEditProposalAction | null = PROPOSAL_ROLLBACK_RE.test(commandText)
    || (Boolean(explicitId) && /(?:回滚|撤销|还原|恢复|退回|rollback)/i.test(commandText))
    ? "rollback"
    : PROPOSAL_DISCARD_RE.test(commandText)
      || (Boolean(explicitId) && /(?:废弃|丢弃|删除提案|作废|discard)/i.test(commandText))
      ? "discard"
      : PROPOSAL_APPLY_RE.test(commandText)
        || /^(?:请|帮我|直接|确认|批准|同意|通过|提交|就|然后|[，,\s])*(?:提交|批准|确认|同意|通过|应用)?(?:审批|批准)?(?:并|后)?(?:应用|保存|写入|采用)/i.test(userText)
        || (Boolean(explicitId) && /(?:正式)?(?:应用|批准|确认|保存|写入|采用|执行|apply)/i.test(commandText))
        ? "apply"
        : null;
  if (!action) return null;

  const proposalId = explicitId || latestProposalIdFromMessages(messages.filter((message) => message !== latestUser));
  if (!proposalId) return null;
  return { action, proposalId };
}

/**
 * N-33：草稿已存在时，“提交/保存为正式简历”是提升草稿，不是再开一个 section 提案。
 * 只匹配明确指向正式简历的提交句；不匹配“应用这个提案”。
 */
export function isResumeDraftSubmitIntent(text: string): boolean {
  const normalized = text.replace(/\s+/g, "");
  if (/(?:不要|别|暂不|先不)(?:提交|保存|写入)/.test(normalized)) return false;
  return /(?:提交|保存|写入|采用).{0,8}(?:为|成|到)?(?:正式简历|正式版本)|提交(?:这版|这个)?草稿|保存(?:这版|这个)?草稿/.test(normalized);
}

/**
 * 同一轮还带了补充事实/字段时，不能先冻结 commit，必须先修订草稿。
 *
 * 只认“字段 + 值”或“补齐某几个字段”的结构，不认裸名词：
 * “公司信息都在简历里，提交为正式简历”不应被当成补充，“不用补充了”也不应。
 */
export function hasResumeDraftSupplement(text: string): boolean {
  const normalized = text.replace(/\r/g, "");
  // 否定优先：不用/不需要/无需/别再 补充或添加。
  if (/(?:不用|不需要|无需|不必|别|不要|先不)(?:再)?(?:补充|补|添加|加上|改)/.test(normalized)) return false;
  if (/(?:补充|补|添加|加上).{0,4}(?:不用|不需要|无需|不必)/.test(normalized)) return false;

  const phone = /(?:手机(?:号|号码)?|电话|联系方式)[^。；\n]{0,8}?1[3-9]\d{9}/;
  const email = /(?:邮箱|电子邮箱|e-?mail)[^。；\n]{0,8}?[\w.+-]+@[\w-]+(?:\.[\w-]+)+/i;
  // 公司/学校类字段必须带出值，且排除“公司信息/学校信息”这类泛称。
  const orgOrSchool = /(?:现公司|公司名|公司名称|任职公司|实习公司|本科|学校|毕业院校|院校)(?!信息|名称|地址|电话|邮箱|情况|背景|经历|专业)[^。；\n]{0,8}?[^\s，。；、]{2,}/;
  // “补齐手机、邮箱、公司、学校这四项”没有逐个给值时，也属于补充。
  const fieldList = /(?:补齐|补充|补上|补一下|加上|添加|增补)[^。；\n]{0,16}?(?:手机|电话|联系方式|邮箱|现公司|实习公司|公司名|本科|学校|毕业院校|院校)/;
  return phone.test(normalized) || email.test(normalized) || orgOrSchool.test(normalized) || fieldList.test(normalized);
}

export function isPureResumeDraftSubmitIntent(text: string): boolean {
  return isResumeDraftSubmitIntent(text) && !hasResumeDraftSupplement(text);
}

/** “补充事实 + 提交”同轮出现时，提交前必须先有本轮的草稿修订。 */
export function needsSupplementDraftBeforeCommit(text: string): boolean {
  return isResumeDraftSubmitIntent(text) && hasResumeDraftSupplement(text);
}

/** F-03：本轮有补充但还没有 create_resume_draft 成功时，拒绝提交旧草稿。 */
export function shouldBlockResumeCommitForSupplement(text: string, hasDraftCreation: boolean): boolean {
  return needsSupplementDraftBeforeCommit(text) && !hasDraftCreation;
}

const LOCATION_ACCEPT_CLAIM_RE = /(?:本人)?(?:已)?确认(?:可)?接受\s*([^，。；\n]{2,16}?)(?:办公|工作|机会|入职)?|(?:可|能)接受\s*([^，。；\n]{2,16}?)(?:办公|工作)|接受异地(?:办公|工作)?/;
const CITY_TOKEN_RE = /(北京|上海|广州|深圳|杭州|南京|苏州|成都|武汉|西安|重庆|天津|青岛|宁波|无锡|合肥|长沙|郑州|济南|厦门|福州|大连|沈阳|东莞|佛山|珠海|海南|香港|新加坡)/;

/**
 * F-15：简历里出现“本人确认可接受上海杨浦办公”这类偏好声明时，必须有本轮
 * 用户显式确认；否则模型把“仍然投”推断成“接受异地”。返回命中的原句片段。
 */
export function findUnsupportedLocationClaim(
  text: string,
  options: { city?: string; latestUserInput?: string },
): string | null {
  const content = String(text || "");
  if (!content) return null;
  const match = LOCATION_ACCEPT_CLAIM_RE.exec(content);
  if (!match) return null;
  const area = String(match[1] || match[2] || "").trim();
  const claimedCity = CITY_TOKEN_RE.exec(area)?.[1] || (/异地|出差|外派/.test(area) ? "异地" : "");
  if (!claimedCity) return null;
  const city = String(options.city || "").trim();
  if (city && claimedCity === city) return null;
  const confirmText = String(options.latestUserInput || "");
  if (confirmText && new RegExp(`(?:确认|同意|可以|接受|没问题).{0,12}(?:${claimedCity}|异地|出差|外派)`).test(confirmText)) return null;
  return match[0].trim();
}

export function claimsResumeSaved(text: string): boolean {
  return SAVE_CLAIM_RE.test(text) || /(?:successfully|already|has been).{0,12}(?:saved|updated|written).{0,20}(?:resume|cv)/i.test(text);
}

export function sanitizeUnsupportedResumeSaveClaim(text: string, saveSucceeded: boolean): string {
  if (saveSucceeded || !claimsResumeSaved(text)) return text;
  return [
    "我刚才只生成了修改方案，还没有真正写入简历页面。",
    "",
    "请回复「应用这个技能清单」或「保存到技能板块」，我会调用保存工具写入当前简历。",
  ].join("\n");
}
