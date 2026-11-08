import {
  detectNegatedWriteIntent,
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
  forbiddenAllWrites?: boolean;
  approvalWriteDomains?: TaskWriteDomain[];
  approvalAllWrites?: boolean;
  forbiddenWriteDomains?: TaskWriteDomain[];
}

const AUTHORIZATION_ALL_WRITES = /(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:所有|全部|任何).{0,12}(?:保存|写入|记录|更新|操作)|(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:保存|写入|记录|更新).{0,12}(?:所有|全部|任何)(?:信息|事实|内容|资料|数据)/i;
const AUTHORIZATION_DOMAIN_PATTERNS: Array<[TaskWriteDomain, RegExp]> = [
  ["profile", /(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:保存|写入|记录|更新|提取).{0,16}(?:求职画像|职业画像|个人画像|画像|职业事实|profile)/i],
  ["memory_candidate", /(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:保存|写入|记录|提取|记住).{0,16}(?:长期记忆|记忆|memory)/i],
  ["resume", /(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:保存|写入|更新|导入|覆盖).{0,16}(?:简历|履历|resume|cv)/i],
  ["reference_resume", /(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:保存|写入|加入|沉淀).{0,16}(?:参考|优秀|标杆|样例|范例).{0,8}(?:简历|履历|resume|cv)/i],
  ["report", /(?:现在|之后|接下来|本轮|本次|我明确).{0,8}(?:可以|允许|同意|确认|批准).{0,12}(?:保存|写入|生成|更新).{0,16}(?:报告|Offer|录用)/i],
];
const ALL_WRITE_DOMAINS: TaskWriteDomain[] = ["resume", "resume_proposal", "profile", "reference_resume", "report", "file", "job_search", "interview_session", "memory_candidate", "application"];

export function explicitlyAuthorizedWriteDomains(content: string): { all: boolean; domains: TaskWriteDomain[] } {
  content = content.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`]*`/g, "");
  const clauses = content.split(/[，,。；;\n]|(?:但是|但|同时|并且)/).filter((clause) => !/(?:不要|禁止|不允许|不得|请勿|不保存|不写入)/.test(clause));
  const instructions = clauses.filter((clause) => /^\s*(?:现在|之后|接下来|本轮|本次|我明确)/.test(clause));
  const domains = AUTHORIZATION_DOMAIN_PATTERNS.filter(([, pattern]) => instructions.some((clause) => pattern.test(clause))).map(([domain]) => domain);
  return { all: instructions.some((clause) => AUTHORIZATION_ALL_WRITES.test(clause)), domains: [...new Set(domains)] };
}

export function mergeIntentConstraints(
  previous: IntentConstraints | undefined,
  current: IntentConstraints,
  intentText: string,
): IntentConstraints {
  if (!previous) return current;
  const authorization = explicitlyAuthorizedWriteDomains(intentText);
  const authorized = new Set(authorization.domains);
  const noProfileWrite = (previous.noProfileWrite && !authorization.all && !authorized.has("profile")) || current.noProfileWrite;
  const noResumeWrite = (previous.noResumeWrite && !authorization.all && !authorized.has("resume")) || current.noResumeWrite;
  const noReferenceResumeWrite = (previous.noReferenceResumeWrite && !authorization.all && !authorized.has("reference_resume")) || current.noReferenceResumeWrite;
  const forbiddenWriteDomains = [...new Set([
    ...(previous.forbiddenAllWrites && authorization.domains.length ? ALL_WRITE_DOMAINS : []),
    ...(previous.forbiddenWriteDomains || []).filter((domain) => !authorization.all && !authorized.has(domain)),
    ...(current.forbiddenWriteDomains || []),
  ])].filter((domain) => !authorized.has(domain) || current.forbiddenWriteDomains?.includes(domain));
  const forbiddenAllWrites = (previous.forbiddenAllWrites && !authorization.all && authorization.domains.length === 0) || current.forbiddenAllWrites;
  const inheritedForbidden = previous.writePolicy === "forbidden" && !authorization.all && authorization.domains.length === 0;
  const writePolicy: IntentWritePolicy = forbiddenAllWrites || inheritedForbidden || current.writePolicy === "forbidden"
    ? "forbidden"
    : previous.writePolicy === "proposal_only" || current.writePolicy === "proposal_only"
      ? "proposal_only"
      : "allowed";
  return {
    writePolicy,
    noProfileWrite,
    noResumeWrite,
    noReferenceResumeWrite,
    ...(forbiddenAllWrites ? { forbiddenAllWrites: true } : {}),
    ...(current.approvalAllWrites || previous.approvalAllWrites ? { approvalAllWrites: true } : {}),
    ...((current.approvalWriteDomains?.length || previous.approvalWriteDomains?.length)
      ? { approvalWriteDomains: [...new Set([...(previous.approvalWriteDomains || []), ...(current.approvalWriteDomains || [])])] } : {}),
    ...(forbiddenWriteDomains.length ? { forbiddenWriteDomains } : {}),
  };
}

export function resolveConversationIntentConstraints(userContent: readonly string[]): IntentConstraints {
  return userContent.reduce<IntentConstraints | undefined>((previous, text) =>
    mergeIntentConstraints(previous, deriveIntentConstraints(text), text), undefined) || deriveIntentConstraints("");
}

export function deriveIntentConstraints(content: string): IntentConstraints {
  content = content.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`]*`/g, "");
  const constraints: IntentConstraints = {
    writePolicy: "allowed",
    noProfileWrite: false,
    noResumeWrite: false,
    noReferenceResumeWrite: false,
  };
  const negated = detectNegatedWriteIntent(content);
  if (negated === "profile") constraints.noProfileWrite = true;
  if (negated === "resume") constraints.noResumeWrite = true;
  if (negated === "reference_resume") constraints.noReferenceResumeWrite = true;
  if (constraints.noProfileWrite || constraints.noResumeWrite || constraints.noReferenceResumeWrite) {
    const independentWrite = constraints.noResumeWrite && (hasReferenceResumeSaveIntent(content) || requestsPendingRejectionCandidate(content))
      || content.split(/[。；;\n，,]/).some((clause) => !detectNegatedWriteIntent(clause)
        && /(?:保存|生成|导出|下载).{0,12}(?:报告|文件|PDF)|(?:报告|文件|PDF).{0,12}(?:保存|生成|导出|下载)/i.test(clause));
    constraints.writePolicy = independentWrite ? "allowed" : hasResumeWriteIntent(content) || hasProfileWriteIntent(content)
      || constraints.noResumeWrite && /(?:生成|创建|提供|给).{0,12}(?:简历)?(?:修改)?提案/.test(content)
      ? "proposal_only"
      : "forbidden";
  }
  if (/(?:只|仅)(?:需|需要)?(?:做|帮我|给我)?(?:整理|解释|查看|阅读|分析|讨论|咨询).{0,30}(?:事实|信息|内容|条件|材料)|(?:不要|禁止|不允许).{0,8}(?:入库|任何写入)/i.test(content)) {
    constraints.writePolicy = "forbidden";
  }
  if (hasSessionOnlyIntent(content) || /不保存任何数据/.test(content)) constraints.writePolicy = "forbidden";
  if (hasSessionOnlyIntent(content) || /(?:不要|禁止|不允许|不得|请勿).{0,12}(?:任何|全部|所有).{0,12}(?:保存|写入|记录|更新|记住)/i.test(content)) {
    constraints.forbiddenAllWrites = true;
  }
  const forbiddenClauses = content.split(/[，,。；;\n]/).filter((clause) => (
    /(?:不要|禁止|不允许|不得|请勿|不用|无需|别|不再|不).{0,10}(?:保存|生成|写入|修改|更新|导入|导出|下载|记录)/.test(clause)
    && !/(?:之前|前|直到|确认后|批准后|审批后)/.test(clause)
  ));
  const forbiddenDomains = writeDomainsInText(forbiddenClauses.flatMap(extractForbiddenSegments).join("\n"));
  if (forbiddenDomains.length) constraints.forbiddenWriteDomains = forbiddenDomains;
  if (forbiddenClauses.length && forbiddenDomains.length === 0 || content.split(/[，,。；;\n]/).some((clause) =>
    /(?:不保存|不写入|不要保存|禁止写入)(?:任何|所有|全部)?(?:内容|数据|信息)?(?:[、\s]|$)/.test(clause) && writeDomainsInText(clause).length === 0)) {
    constraints.writePolicy = "forbidden";
    constraints.forbiddenAllWrites = true;
  }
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
    .filter((segment) => /(?:不要|禁止|不允许|不得|请勿|不用|无需|别|不再|不)/.test(segment));
}
