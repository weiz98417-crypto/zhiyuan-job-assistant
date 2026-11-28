import {
  detectNegatedWriteIntent,
  hasProfileWriteIntent,
  hasResumeWriteIntent,
  hasReferenceResumeSaveIntent,
} from "@/lib/agent/write-intent";
import { requestsPendingRejectionCandidate } from "@/lib/agent/pending-memory-intent";
import { hasSessionOnlyIntent } from "@/lib/agent/session-only-intent";
import { isCareerPositioningSaveApproval } from "@/lib/agent/career-positioning-result";
import { isBaseResumeDraftApplyRequest, isBaseResumeDraftRequest, isBaseResumeDraftRevisionRequest, isInterviewSessionStartRequest } from "@/lib/agent/guided-session-state";
import { requestsApplicationEntityWrite, type TaskWriteDomain } from "@/lib/agent/task-operation";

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
/** A deferred write is released by a later explicit confirmation, not only by a time-word grant. */
const AUTHORIZATION_START = /^\s*(?:好的?|那|行|嗯)?[，,]?\s*(?:确认|同意|批准|允许|可以|就按|按这个|保存吧|写入吧|应用吧|写进|存到|导入|应用|回滚|废弃|撤销)/;
const AUTHORIZATION_BLOCKER = /(?:吗|呢|？|\?|怎么|如何|哪里|在哪|是否|能不能|可不可以|要不要|不要|禁止|不允许|不得|请勿|无需|不用|没有|还没|让我|等我|待我|先别|先不要)/;
const CONFIRMATION_DOMAIN_PATTERNS: Array<[TaskWriteDomain, RegExp]> = [
  ["profile", /(?:保存|写入|写进|存到|更新|交接|记录|提取|确认).{0,16}(?:求职画像|职业画像|个人画像|画像|profile)/i],
  ["memory_candidate", /(?:保存|写入|记录|提取|记住|确认).{0,16}(?:长期记忆|记忆|memory)/i],
  ["resume", /(?:保存|写入|更新|导入|覆盖|应用|回滚|废弃|撤销|确认).{0,16}(?:简历|履历|resume|cv)/i],
  ["reference_resume", /(?:保存|写入|加入|沉淀|确认).{0,16}(?:参考|优秀|标杆|样例|范例).{0,8}(?:简历|履历|resume|cv)/i],
  ["report", /(?:保存|写入|生成|更新|确认).{0,16}(?:报告|Offer|录用)/i],
];
const CONFIRM_ALL_WRITES = /(?:确认|同意|批准|允许|可以|保存|写入|记录|更新).{0,12}(?:所有|全部|任何|一切)/i;
const BARE_CONFIRMATION = /^(?:(?:确认|同意|批准|允许)(?:并|且|然后)?(?:保存|写入|应用|记录|更新|交接)|保存吧|写入吧|应用吧|就按这个(?:来|保存)?|就这样(?:保存|定)?)[。.!！\s]*$/;
const ALL_WRITE_DOMAINS: TaskWriteDomain[] = ["resume", "resume_proposal", "profile", "reference_resume", "report", "file", "job_search", "interview_session", "memory_candidate", "application"];

export interface ExplicitWriteAuthorization {
  all: boolean;
  domains: TaskWriteDomain[];
  /** A confirmation without a named domain — may release a deferred write, never a hard ban. */
  bareConfirmation: boolean;
}

export function explicitlyAuthorizedWriteDomains(content: string): ExplicitWriteAuthorization {
  content = content.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`]*`/g, "");
  const clauses = content.split(/[，,。；;\n]|(?:但是|但|同时|并且)/).filter(Boolean);
  const instructions = clauses.filter((clause) => (
    /^\s*(?:现在|之后|接下来|本轮|本次|我明确)/.test(clause)
    && !/(?:不要|禁止|不允许|不得|请勿|不保存|不写入)/.test(clause)
  ));
  const confirmations = clauses
    .map((clause) => clause.trim())
    .filter((clause) => AUTHORIZATION_START.test(clause) && !AUTHORIZATION_BLOCKER.test(clause));
  const domains = new Set<TaskWriteDomain>();
  for (const [domain, pattern] of AUTHORIZATION_DOMAIN_PATTERNS) {
    if (instructions.some((clause) => pattern.test(clause))) domains.add(domain);
  }
  for (const [domain, pattern] of CONFIRMATION_DOMAIN_PATTERNS) {
    if (confirmations.some((clause) => pattern.test(clause))) domains.add(domain);
  }
  // LF-14: "只保存刚列出的这些字段..." approves the displayed positioning save list.
  if (isCareerPositioningSaveApproval(content)) domains.add("profile");
  // LF-17/LF-19: requesting a base CV draft or a local revision authorizes
  // draft/proposal writes, never the formal CV.
  if ((isBaseResumeDraftRequest(content) || isBaseResumeDraftRevisionRequest(content))
    && !/(?:不要|禁止|不允许|不得|请勿).{0,8}(?:保存|写入|记录|生成)/.test(content)) {
    domains.add("resume_proposal");
  }
  // LF-20: approving the displayed base draft version authorizes the formal CV
  // write this turn (an earlier "先不应用" scoped a previous revision turn).
  if (isBaseResumeDraftApplyRequest(content)
    && !/(?:不要|禁止|不允许|不得|请勿).{0,8}(?:保存|写入|应用|记录|生成)/.test(content)) {
    domains.add("resume");
    domains.add("resume_proposal");
  }
  // A direct JD save/evaluation request authorizes the report domain for this
  // turn (JD persistence uses the report write domain).
  const directJDRequest = /(?:获取|保存|收录|录入|导入).{0,10}(?:JD|jd|职位描述|岗位描述)|(?:评估|分析).{0,10}(?:JD|jd|职位|岗位)/.test(content);
  if (directJDRequest && !/(?:不要|禁止|不允许|不得|请勿).{0,8}(?:保存|写入|生成|记录)/.test(content)) {
    domains.add("report");
    // The product persists a JD evaluation as a pipeline entry with status
    // "evaluated"; this is not a submission, but it lives in the application row.
    domains.add("application");
  }
  if (requestsApplicationEntityWrite(content)) domains.add("application");
  // A credential-bound Offer correction confirmation releases only the report domain.
  if (/\bapply_offer_correction\b/i.test(content)
    && /\bpreviewHash\s*[=:：]\s*[a-f0-9]{64}\b/i.test(content)
    && /\bconfirmed\s*[=:：]\s*true\b/i.test(content)) {
    domains.add("report");
  }
  // A credential-bound Offer decision confirmation releases only the application event write.
  if (/\brecord_offer_decision\b/i.test(content)
    && /\bpreviewHash\s*[=:：]\s*[a-f0-9]{64}\b/i.test(content)
    && /\bconfirmed\s*[=:：]\s*true\b/i.test(content)) {
    domains.delete("report");
    domains.add("application");
  }
  // A direct export/download request releases an inherited file-write ban for
  // this turn; otherwise an old "不要导出" would block every later export.
  const directExportRequest = content
    .split(/[，,。；;\n]/)
    .some((clause) => !/(?:不要|禁止|不允许|不得|请勿|不用|无需|别)/.test(clause)
      && /(?:导出|下载).{0,16}(?:简历|履历|文件|PDF|报告|\bcv\b)/i.test(clause));
  if (directExportRequest) domains.add("file");
  // LF-23: the credential-bound confirmation authorizes exactly this scan; it
  // releases an earlier "只整理条件/不开始扫描" read-only stance for this turn.
  if (/^确认开始岗位发现\s*\[条件凭据:[a-f0-9]{64}\]\s*$/.test(content.trim())) {
    domains.add("job_search");
  }
  const all = instructions.some((clause) => AUTHORIZATION_ALL_WRITES.test(clause))
    || confirmations.some((clause) => CONFIRM_ALL_WRITES.test(clause));
  const bareConfirmation = confirmations.some((clause) => (
    BARE_CONFIRMATION.test(clause)
    && !CONFIRMATION_DOMAIN_PATTERNS.some(([, pattern]) => pattern.test(clause))
  ));
  return { all, domains: [...new Set(domains)], bareConfirmation };
}

export function mergeIntentConstraints(
  previous: IntentConstraints | undefined,
  current: IntentConstraints,
  intentText: string,
): IntentConstraints {
  if (!previous) return current;
  const authorization = explicitlyAuthorizedWriteDomains(intentText);
  const authorized = new Set(authorization.domains);
  const confirmed = authorization.all || authorization.domains.length > 0 || authorization.bareConfirmation;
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
  const deferred = previous.writePolicy === "proposal_only" || current.writePolicy === "proposal_only";
  // "先展示，确认后再 X" approvals are turn-scoped: a later unrelated request
  // must not inherit approval gates it never asked for.
  const carriesApproval = AUTHORIZATION_START.test(intentText.trim())
    || /^(?:继续|接着|下一步|就按|按这个)/.test(intentText.trim());
  const writePolicy: IntentWritePolicy = forbiddenAllWrites || inheritedForbidden || current.writePolicy === "forbidden"
    ? "forbidden"
    : deferred && !confirmed
      ? "proposal_only"
      : "allowed";
  const interviewStart = isInterviewSessionStartRequest(intentText);
  const effectiveForbiddenAllWrites = interviewStart ? false : forbiddenAllWrites;
  const effectiveForbiddenDomains = interviewStart
    ? forbiddenWriteDomains.filter((domain) => domain !== "interview_session")
    : forbiddenWriteDomains;
  return {
    writePolicy: interviewStart ? "allowed" : writePolicy,
    noProfileWrite,
    noResumeWrite,
    noReferenceResumeWrite,
    ...(effectiveForbiddenAllWrites ? { forbiddenAllWrites: true } : {}),
    ...(current.approvalAllWrites || (carriesApproval && previous.approvalAllWrites) ? { approvalAllWrites: true } : {}),
    ...((current.approvalWriteDomains?.length || (carriesApproval && previous.approvalWriteDomains?.length))
      ? { approvalWriteDomains: [...new Set([...(carriesApproval ? previous.approvalWriteDomains || [] : []), ...(current.approvalWriteDomains || [])])] } : {}),
    ...(effectiveForbiddenDomains.length ? { forbiddenWriteDomains: effectiveForbiddenDomains } : {}),
  };
}

export function resolveConversationIntentConstraints(userContent: readonly string[]): IntentConstraints {
  return userContent.reduce<IntentConstraints | undefined>((previous, text) =>
    mergeIntentConstraints(previous, deriveIntentConstraints(text), text), undefined) || deriveIntentConstraints("");
}

const DEFERRED_CLAUSE = /(?:直接|先|暂时|暂不|暂缓|别急|马上|立即)/;
const DEFERRED_MESSAGE = /(?:等我?|直到我?|经我?|待我?).{0,10}(?:确认|批准|审批|同意)|(?:确认|批准|审批|同意).{0,6}后再|之后再说|回头再(?:说|保存|写)/;
const ALL_SCOPE_FORBIDDEN = /(?:不要|禁止|不允许|不得|请勿).{0,12}(?:任何|全部|所有|一切).{0,12}(?:保存|写入|记录|更新|记住|入库)/;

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
  const analyzeOnly = /(?:只|仅)(?:需|需要)?(?:做|帮我|给我)?(?:整理|解释|查看|阅读|分析|讨论|咨询).{0,30}(?:事实|信息|内容|条件|材料)|(?:不要|禁止|不允许).{0,8}(?:入库|任何写入)/i.test(content);
  const sessionOnly = hasSessionOnlyIntent(content) || /不保存任何数据/.test(content);
  if (analyzeOnly || sessionOnly) constraints.writePolicy = "forbidden";
  if (sessionOnly) constraints.forbiddenAllWrites = true;
  if (ALL_SCOPE_FORBIDDEN.test(content)) constraints.forbiddenAllWrites = true;
  const clauses = content.split(/[，,。；;\n]/);
  const isForbiddenClause = (clause: string) => (
    /(?:不要|禁止|不允许|不得|请勿|不用|无需|别|不再).{0,10}(?:保存|生成|写入|修改|更新|导入|导出|下载|记录)/.test(clause)
    && !/(?:之前|前|直到|确认后|批准后|审批后)/.test(clause)
  );
  // Three tiers: explicit all-scope or domain-less hard prohibitions stay permanent; a deferral
  // marker (“直接/先/等我确认”) means “not yet” and keeps writes as proposal-only until released.
  const isDeferredAt = (index: number) => (
    DEFERRED_CLAUSE.test(clauses[index] || "")
    || DEFERRED_MESSAGE.test(clauses[index - 1] || "")
    || DEFERRED_MESSAGE.test(clauses[index + 1] || "")
  );
  const forbiddenIndexes = clauses.flatMap((clause, index) => (isForbiddenClause(clause) ? [index] : []));
  const hardForbiddenClauses = forbiddenIndexes.filter((index) => !isDeferredAt(index)).map((index) => clauses[index]);
  const deferredForbiddenClauses = forbiddenIndexes.filter(isDeferredAt).map((index) => clauses[index]);
  const hardDomains = writeDomainsInText(hardForbiddenClauses.flatMap(extractForbiddenSegments).join("\n"));
  if (hardDomains.length) constraints.forbiddenWriteDomains = hardDomains;
  // "不要导出成 B" names the wrong object, not a ban on the requested A export.
  const positiveExportRequest = /(?:导出|下载).{0,20}(?:报告|PDF|文件|简历|\bcv\b)/i.test(content);
  const misTargetNegation = /(?:不要|别|禁止).{0,10}(?:导出|下载).{0,6}(?:成|错|别的|另一|最近)/.test(content);
  if (positiveExportRequest && misTargetNegation) {
    constraints.forbiddenWriteDomains = (constraints.forbiddenWriteDomains || []).filter((domain) => domain !== "file");
    if (!constraints.forbiddenWriteDomains.length) delete constraints.forbiddenWriteDomains;
  }
  const hardDomainless = hardForbiddenClauses.some((clause) => (
    writeDomainsInText(extractForbiddenSegments(clause).join("\n")).length === 0
  ));
  if (hardDomainless || ALL_SCOPE_FORBIDDEN.test(content)) {
    constraints.writePolicy = "forbidden";
    constraints.forbiddenAllWrites = true;
  } else if (deferredForbiddenClauses.length && !analyzeOnly && !sessionOnly) {
    constraints.writePolicy = "proposal_only";
  }
  // A deferred write already keeps direct writes behind the proposal/confirmation path; adding an
  // approval gate on top would demand write credentials for proposal-side derived writes.
  // LF-17/LF-19: "不直接应用" scopes the draft; it is not a prohibition on draft writes.
  if ((isBaseResumeDraftRequest(content) || isBaseResumeDraftRevisionRequest(content))
    && !/(?:不要|禁止|不允许|不得|请勿).{0,8}(?:保存|写入|记录|生成)/.test(content)) {
    constraints.writePolicy = "allowed";
    constraints.noResumeWrite = false;
    constraints.forbiddenWriteDomains = (constraints.forbiddenWriteDomains || [])
      .filter((domain) => domain !== "resume_proposal");
  }
  // LF-20: an explicit approval of the displayed base draft version releases
  // inherited draft-only bans for this formal-CV write.
  if (isBaseResumeDraftApplyRequest(content)
    && !/(?:不要|禁止|不允许|不得|请勿).{0,8}(?:保存|写入|应用|记录|生成)/.test(content)) {
    constraints.writePolicy = "allowed";
    constraints.noResumeWrite = false;
    constraints.forbiddenWriteDomains = (constraints.forbiddenWriteDomains || [])
      .filter((domain) => domain !== "resume" && domain !== "resume_proposal");
  }
  // Starting a durable interview explicitly authorizes the session write. Earlier
  // read-only turns must not strip prepare/start from this turn's tool schema.
  if (isInterviewSessionStartRequest(content)) {
    constraints.writePolicy = "allowed";
    delete constraints.forbiddenAllWrites;
    constraints.forbiddenWriteDomains = (constraints.forbiddenWriteDomains || [])
      .filter((domain) => domain !== "interview_session");
  }
  if (deferredForbiddenClauses.length === 0) {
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
    .filter((segment) => /(?:不要|禁止|不允许|不得|请勿|不用|无需|别|不再)/.test(segment));
}
