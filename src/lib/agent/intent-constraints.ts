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
  /** 用户明确要求撤回已长期保存的画像事实：只豁免撤回写入，不放开新增。 */
  profileRetractAllowed?: boolean;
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
  if (hasSessionOnlyIntent(content) || /不(?:要)?保存(?:任何|所有)(?:数据|内容)?/.test(content)) constraints.writePolicy = "forbidden";
  const forbiddenClauses = content.split(/[，,。；;\n]/).filter((clause) => (
    /(?:不要|禁止|不允许|不得|请勿).{0,10}(?:保存|生成|写入|修改|更新|导入|导出|下载|记录)/.test(clause)
    && !/(?:之前|前|直到|确认后|批准后|审批后)/.test(clause)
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
