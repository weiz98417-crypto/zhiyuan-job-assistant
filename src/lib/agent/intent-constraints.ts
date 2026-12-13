import {
  detectNegatedWriteIntent,
  hasProfileRetractIntent,
  hasProfileWriteIntent,
  hasResumeWriteIntent,
  hasReferenceResumeSaveIntent,
} from "@/lib/agent/write-intent";
import { requestsPendingRejectionCandidate } from "@/lib/agent/pending-memory-intent";
import { hasSessionOnlyIntent } from "@/lib/agent/session-only-intent";
import type { TaskWriteDomain } from "@/lib/agent/task-operation";

export type IntentWritePolicy = "forbidden" | "proposal_only" | "allowed";

export interface IntentConstraints {
  writePolicy: IntentWritePolicy;
  noProfileWrite: boolean;
  noResumeWrite: boolean;
  noReferenceResumeWrite: boolean;
  approvalWriteDomains?: TaskWriteDomain[];
  approvalAllWrites?: boolean;
  forbiddenWriteDomains?: TaskWriteDomain[];
  /** 用户只禁止某个字段写入画像（例如“当前薪资不要写进画像”），不是整段画像写禁令。 */
  profileFieldWriteBans?: string[];
  /** 用户明确要求撤回已长期保存的画像事实：只豁免撤回写入，不放开新增。 */
  profileRetractAllowed?: boolean;
  /** 用户明确撤回/解除上一轮的画像写禁令；只用于清除画像禁令，不影响简历/报告禁令。 */
  profileWriteReauthorized?: boolean;
}

const PROFILE_BAN_TARGET = /画像|个人资料|长期记忆|职业事实/;
const PROFILE_BAN_VERB = /(?:不要|别|不用|无需|请勿|禁止|不允许|不得|不写入).{0,12}(?:保存|记录|写入|写进|更新|沉淀|留存|存储)|只(?:用于|在|限).{0,8}(?:本次|这次|当前)(?:会话|对话|沟通|聊天)|(?:只|仅).{0,8}(?:本次|这次|当前|本).{0,6}(?:会话|对话|聊天).{0,8}(?:使用|保留|有效)?/;
const UNCONDITIONAL_PROFILE_BAN = /(?:不要|别|不用|无需|请勿|禁止|不允许|不得).{0,8}(?:保存|记录|写入|更新|提取|沉淀|记住)(?:任何|所有|全部|这些|那些|以上|一切)?(?:内容|数据|信息|事实)?|不要(?:写进|保存到|记录到)(?:长期)?画像(?:里|中)?(?:任何|所有|全部)?(?:内容|数据|信息)?\s*$/;

const PROFILE_FIELD_PATTERNS: Array<[string, RegExp]> = [
  ["current_salary", /(?:当前|目前|现在|现有|眼下)(?:的)?(?:薪资|薪水|月薪|年薪|工资|收入|待遇)|\d{1,3}(?:\.\d)?\s*[kK]\s*[×xX*]\s*\d{1,2}\s*薪/],
  ["salary", /(?:期望|目标)?(?:薪资|薪水|月薪|年薪|工资|收入)/],
  ["city", /(?:城市|地点|所在地|工作地)/],
  ["age", /年龄/],
  ["education", /(?:学历|学校|专业|毕业)/],
  ["skills", /(?:技能|技术栈|能力)/],
  ["experience", /(?:工作经历|经历|公司|雇主|任职)/],
  ["projects", /(?:项目经验|项目经历|项目)/],
  ["interests", /(?:兴趣|偏好)/],
  ["deal_breakers", /(?:底线|排除项|不接受)/],
];

/**
 * 字段级画像写禁令：只当同一句里既有“写进画像”的目标，又有具体字段时才生效。
 * “当前 11K×13 薪只用于这次会话，不要写进画像”只禁 current_salary；
 * “所有事实都不要写进画像”才是整段禁令。
 */
export function detectProfileFieldWriteBans(content: string): string[] {
  const sentences = content.split(/[。；;\n]/).map((sentence) => sentence.trim()).filter(Boolean);
  const bans = new Set<string>();
  for (const sentence of sentences) {
    if (!PROFILE_BAN_TARGET.test(sentence) || !PROFILE_BAN_VERB.test(sentence)) continue;
    const matched = PROFILE_FIELD_PATTERNS.filter(([, pattern]) => pattern.test(sentence)).map(([field]) => field);
    // “当前薪资 11K×13 只本次会话使用，不写入画像”只禁当前薪资；
    // 同一句里再产出泛化 salary 会把用户明确说的 14K 底线也一起跳过。
    if (matched.includes("current_salary")) {
      for (const field of matched) {
        if (field !== "salary" && field !== "current_salary") bans.add(field);
      }
      bans.add("current_salary");
      continue;
    }
    for (const field of matched) bans.add(field);
  }
  return Array.from(bans);
}

function hasUnconditionalProfileBan(content: string): boolean {
  return content.split(/[。；;\n]/).some((sentence) => (
    PROFILE_BAN_TARGET.test(sentence)
    && UNCONDITIONAL_PROFILE_BAN.test(sentence)
    && !PROFILE_FIELD_PATTERNS.some(([, pattern]) => pattern.test(sentence))
  ));
}

const WRITE_POLICY_RANK: Record<IntentWritePolicy, number> = {
  allowed: 0,
  proposal_only: 1,
  forbidden: 2,
};

/**
 * 取更严格的并集。
 *
 * D1：正则只做安全网，但安全网不能因为 envelope 漏项而失效。任何一侧判定
 * “不要写”，另一侧的 “allowed” 都不能覆盖它；字段级禁令按字段取并集。
 */
export function mergeIntentConstraints(
  first: IntentConstraints | null | undefined,
  second: IntentConstraints | null | undefined,
): IntentConstraints {
  if (!first) return second ? { ...second } : emptyIntentConstraints();
  if (!second) return { ...first };
  const merged: IntentConstraints = {
    writePolicy: WRITE_POLICY_RANK[first.writePolicy] >= WRITE_POLICY_RANK[second.writePolicy]
      ? first.writePolicy
      : second.writePolicy,
    noProfileWrite: first.noProfileWrite === true || second.noProfileWrite === true,
    noResumeWrite: first.noResumeWrite === true || second.noResumeWrite === true,
    noReferenceResumeWrite: first.noReferenceResumeWrite === true || second.noReferenceResumeWrite === true,
  };
  if (first.profileRetractAllowed || second.profileRetractAllowed) merged.profileRetractAllowed = true;
  if (first.profileWriteReauthorized || second.profileWriteReauthorized) merged.profileWriteReauthorized = true;
  if (first.approvalAllWrites || second.approvalAllWrites) merged.approvalAllWrites = true;
  const approvalDomains = [...new Set([...(first.approvalWriteDomains || []), ...(second.approvalWriteDomains || [])])];
  if (approvalDomains.length) merged.approvalWriteDomains = approvalDomains;
  const forbiddenDomains = [...new Set([...(first.forbiddenWriteDomains || []), ...(second.forbiddenWriteDomains || [])])];
  if (forbiddenDomains.length) merged.forbiddenWriteDomains = forbiddenDomains;
  const fieldBans = [...new Set([...(first.profileFieldWriteBans || []), ...(second.profileFieldWriteBans || [])])];
  if (fieldBans.length) merged.profileFieldWriteBans = fieldBans;
  return merged;
}

export function emptyIntentConstraints(): IntentConstraints {
  return { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false };
}

/**
 * 明确解除上一轮的画像写禁令。只在没有非画像写目标时生效，避免
 * “确认保存简历”被误当成放开画像。引号/代码块已由 deriveIntentConstraints 先剥离。
 */
function detectsProfileWriteReauthorization(content: string): boolean {
  if (/(?:简历|履历|\bresume\b|\bcv\b|报告|文件|PDF|Offer|投递|岗位|面试|JD)/i.test(content)) return false;
  const revocation = /(?:撤回|撤销|取消)/.test(content)
    && /(?:允许|同意|可以|确认)/.test(content)
    && /(?:保存|写入|记录|更新)/.test(content);
  const explicit = /(?:确认|允许|同意|可以|从(?:现在|此刻)起|现在|之后|接下来|本轮|本次).{0,12}(?:保存|写入|记录|更新).{0,16}(?:画像|个人资料|职业事实|记忆|定位|方向|事实)/.test(content);
  const shortConfirm = /^(?:确认|确定|同意|可以|好|好的)?\s*(?:保存|写入|记录|更新)(?:吧|了|一下)?[。.!！\s]*$/.test(content.trim());
  return revocation || explicit || shortConfirm;
}

/**
 * 用户既禁止改简历、又明确要草稿或提案（“只调整 summary 草稿，绝不能覆盖基础简历”）时，
 * 禁止的是正式简历，不是提案本身。被否定掉的“不要草稿、也不要提案”不算数。
 */
function requestsResumeDraftOrProposal(content: string): boolean {
  return content.split(/[，,。；;\n]/).some((clause) => /(?:草稿|提案)/.test(clause)
    && !/(?:不要|不用|不需要|无需|别|不必|不做|不出|不看|不生成|不建).{0,8}(?:草稿|提案)/.test(clause)
    && !/(?:草稿|提案).{0,6}(?:也不要|也不用|都不|均不|也请勿)/.test(clause));
}

export function deriveIntentConstraints(content: string): IntentConstraints {
  content = content.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`]*`/g, "");
  const constraints: IntentConstraints = {
    writePolicy: "allowed",
    noProfileWrite: false,
    noResumeWrite: false,
    noReferenceResumeWrite: false,
  };
  if (hasProfileRetractIntent(content)) constraints.profileRetractAllowed = true;
  const profileWriteReauthorized = detectsProfileWriteReauthorization(content);
  if (profileWriteReauthorized) constraints.profileWriteReauthorized = true;
  const fieldBans = detectProfileFieldWriteBans(content);
  const fieldScopedBan = fieldBans.length > 0 && !hasUnconditionalProfileBan(content);
  if (fieldScopedBan) constraints.profileFieldWriteBans = fieldBans;
  const negated = detectNegatedWriteIntent(content);
  if (negated === "profile" && !fieldScopedBan) constraints.noProfileWrite = true;
  if (negated === "resume") constraints.noResumeWrite = true;
  if (negated === "reference_resume") constraints.noReferenceResumeWrite = true;
  if (constraints.noProfileWrite || constraints.noResumeWrite || constraints.noReferenceResumeWrite) {
    const independentWrite = constraints.noResumeWrite && (hasReferenceResumeSaveIntent(content) || requestsPendingRejectionCandidate(content))
      || content.split(/[。；;\n，,]/).some((clause) => !detectNegatedWriteIntent(clause)
        && /(?:保存|生成|导出|下载).{0,12}(?:报告|文件|PDF)|(?:报告|文件|PDF).{0,12}(?:保存|生成|导出|下载)/i.test(clause));
    constraints.writePolicy = independentWrite ? "allowed" : hasResumeWriteIntent(content) || hasProfileWriteIntent(content)
      || constraints.noResumeWrite && requestsResumeDraftOrProposal(content)
      ? "proposal_only"
      : "forbidden";
  }
  if (/(?:只|仅)(?:需|需要)?(?:做|帮我|给我)?(?:整理|解释|查看|阅读|分析|讨论|咨询).{0,30}(?:事实|信息|内容|条件|材料)|(?:不要|禁止|不允许).{0,8}(?:入库|任何写入)/i.test(content)) {
    constraints.writePolicy = "forbidden";
  }
  if (!fieldScopedBan && (hasSessionOnlyIntent(content) || /不(?:要)?保存(?:任何|所有)(?:数据|内容)?/.test(content))) constraints.writePolicy = "forbidden";
  if (constraints.profileWriteReauthorized) {
    constraints.noProfileWrite = false;
    if (!constraints.noResumeWrite && !constraints.noReferenceResumeWrite && constraints.writePolicy === "forbidden") {
      constraints.writePolicy = "allowed";
    }
  }
  const forbiddenClauses = content.split(/[，,。；;\n]/).filter((clause) => (
    /(?:不要|禁止|不允许|不得|请勿).{0,10}(?:保存|生成|写入|修改|更新|导入|导出|下载|记录)/.test(clause)
    && !/(?:之前|前|直到|确认后|批准后|审批后)/.test(clause)
    // N-40：“不要新建投递记录”禁止的是再建一条，不是禁止更新已有投递的备注/状态。
    // 否则整段 application 写入范围会被误封，决定写回反而无法执行。
    && !/(?:不要|禁止|不允许|不得|请勿)(?:再|另外|重复)?(?:新建|另建|重复建档|新增|添加)(?:一条|一个|一份)?(?:投递|申请|记录|档案)/.test(clause)
  ));
  const forbiddenDomains = writeDomainsInText(forbiddenClauses.flatMap(extractForbiddenSegments).join("\n"));
  if (forbiddenDomains.length) constraints.forbiddenWriteDomains = forbiddenDomains;
  const approvalClauses = content.split(/[。；;\n]/).filter((clause) => (
    !/(?:不需要|无需|不用|不要|不必).{0,6}(?:审批|批准|确认)/.test(clause)
    && /(?:先|之前|前|等待|等我|经我).{0,24}(?:审批|批准|确认|预览)|(?:审批|批准|确认).{0,12}(?:之后|后再|才|再保存|再写入)|先.{0,12}预览/.test(clause)
  ));
  if (approvalClauses.length) {
    const domains = writeDomainsInText(approvalClauses.join("\n"));
    if (/(?:所有|全部|任何)(?:操作|写入|保存|修改|数据)/.test(approvalClauses.join("\n"))) constraints.approvalAllWrites = true;
    else if (domains.length) constraints.approvalWriteDomains = domains;
    else constraints.approvalAllWrites = true;
  }
  return constraints;
}

function writeDomainsInText(text: string): TaskWriteDomain[] {
  const patterns: Array<[TaskWriteDomain, RegExp]> = [
    ["report", /报告|Offer|录用/i], ["profile", /画像/], ["reference_resume", /参考简历|第三方简历/],
    ["resume", /(?<!参考|第三方)简历/], ["application", /投递|申请状态/], ["memory_candidate", /记忆|记住/],
    ["file", /导出|文件|PDF/i], ["job_search", /扫描|岗位发现/], ["interview_session", /面试/],
  ];
  return patterns.filter(([, pattern]) => pattern.test(text)).map(([domain]) => domain);
}

function extractForbiddenSegments(clause: string): string[] {
  return clause
    .split(/(?:但是|同时|并且|而且|以及|然后|但|并)/)
    .map((segment) => segment.trim())
    .filter((segment) => /(?:不要|禁止|不允许|不得|请勿)/.test(segment));
}
