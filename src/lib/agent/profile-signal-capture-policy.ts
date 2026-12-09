import { detectProfileFieldWriteBans, deriveIntentConstraints } from "@/lib/agent/intent-constraints";
import { hasSessionOnlyIntent } from "@/lib/agent/session-only-intent";
import { hasProfileRetractIntent } from "@/lib/agent/write-intent";

export type ProfileCaptureDomain = "profile_signal" | "memory_candidate" | "profile" | "memory_index" | "profile_retract";

export interface ProfileCapturePolicy {
  version: "profile-capture/v1";
  subject: "self" | "fictional" | "third_party" | "unknown";
  purpose: "personal_fact" | "practice" | "quotation" | "operation";
  allowedWriteDomains: ProfileCaptureDomain[];
  /** 只禁这些字段写画像；其他字段仍可采集。 */
  fieldWriteBans: string[];
  reason: string;
}

const PERSONAL_DOMAINS: ProfileCaptureDomain[] = ["profile_signal", "memory_candidate", "profile", "memory_index"];
const FICTIONAL = /(?:虚构|假设|示例|演示|测试).{0,12}(?:资料|经历|数据|人物|对话|场景|练习)|(?:虚构|假设|示例|演示).{0,12}(?:算术|计算)|(?:假如|假设)(?:我|本人)|\b(?:fictional|synthetic|hypothetical|example)\b.{0,24}\b(?:profile|resume|data|scenario|conversation|practice)\b/i;
const THIRD_PARTY = /(?:引用|引述|转述).{0,12}(?:同事|朋友|原话|他人)|(?:不是|不属于).{0,8}(?:我|本人).{0,8}(?:资料|经历|职业事实|偏好|事实)|\bmy\s+(?:friend|colleague)\s+(?:says?|said)\b|\bnot\s+my\s+(?:personal\s+)?facts?\b/i;
const NO_PERSONAL_WRITE = /(?:不要|请勿|禁止|不允许|不用|无需|别).{0,12}(?:保存|记录|写入|更新|提取|沉淀|记住|记到|记在|记入).{0,24}(?:画像|个人资料|职业事实|记忆|任何(?:数据|内容))|(?:^|[、，。；！？,.;!?\s])(?:不|不要|请勿|禁止|不允许|不得|不用|无需|别)(?:自动|静默)?(?:保存|记录|写入|更新|提取|沉淀|记住|记)(?:[、，。；！？,.;!?\s]|$)|(?:不要|禁止|不允许).{0,8}(?:任何写入|入库|写入记忆)/i;
// "不要修改简历，也不要保存" — the trailing clause is a context-free save
// prohibition, not a resume-only one. Scope is resolved per clause: an explicit
// non-personal object (resume/report/offer/file) keeps the restriction local.
const GENERIC_SAVE_PROHIBITION = /(?:^|[、，。；！？,.;!?\s])(?:也|就|再|都|先|还是|暂时|目前|请|务必)?\s*(?:不要|不用|无需|不需要|不必|别|禁止|请勿|不允许|不得)\s*(?:再|自动|静默|帮我|给我)?\s*(?:保存|记录|写入|更新|存储|留存|沉淀|记住|记下)\s*(?:任何|所有|这些|那些|以上|全部)?\s*(?:内容|数据|信息)?\s*(?:[、，。；！？,.;!?\s]|$)/i;
const NON_PERSONAL_WRITE_TARGET = /简历|履历|resume|cv|报告|文件|PDF|Offer|投递|岗位|面试|导出|下载|JD/i;
const EXPLICIT_PROFILE_WRITE_REQUEST = /(?:记住|记下|记一下|记录|保存|存下|写入|存到|记到|加到|加入|沉淀).{0,16}(?:求职画像|职业画像|个人画像|画像|个人资料|职业事实|长期记忆|记忆库)|(?:求职画像|职业画像|个人画像|画像|个人资料|职业事实|长期记忆|记忆库).{0,16}(?:记住|记下|记录|保存|写入|加|存)/i;
const EXPLICIT_REMEMBER_REQUEST = /(?:^|[，,。；;\s])(?:请|麻烦|帮我|给我)?\s*(?:务必|一定)?\s*(?:记住|记下|记一下|记录下来)\s*(?:我|这|它|：|:|,|，|\s|$)/i;

function hasGenericSaveProhibition(text: string): boolean {
  return text.split(/[，,。；;！？!?\n]/).some((clause) => (
    GENERIC_SAVE_PROHIBITION.test(clause) && !NON_PERSONAL_WRITE_TARGET.test(clause)
  ));
}
const OPERATION = /(?:^|[，。；！？,.;!?\n])\s*(?:请\s*)?(?:(?:帮我|给我|为我)\s*)?(?:搜索|检索|查找|筛选|排序|不要补|只回答|只回复|打开页面|点击按钮)|(?:^|[.!?;\n])\s*(?:please\s+)?(?:search|filter|sort|click|open the page)\b/i;

function hasEnglishPersonalWriteProhibition(text: string): boolean {
  return text.split(/[，。；！？,.;!?\n]/).some((clause) => {
    const prohibition = /\b(?:do not|don['’]t|never)\b.{0,12}\b(?:save|store|record|remember|update|write)\b/i.exec(clause);
    if (!prohibition) return false;
    const target = clause.slice(prohibition.index + prohibition[0].length);
    if (/\b(?:profile|memory|personal|facts?|anything|everything|any|this|these|it)\b/i.test(target)) return true;
    return !/\b(?:cv|resume|résumé|report|document|reference)\b/i.test(target);
  });
}

function explicitlyReauthorizesProfileCapture(text: string): boolean {
  const clauses = text.split(/[。！？；.!?;\n]/).filter((clause) => (
    !/(?:不要|不用|无需|不需要|不必|别|禁止|请勿|不能|不得|不(?!接受|考虑|介意|想|喜欢))/.test(clause)
  ));
  if (clauses.some((clause) => EXPLICIT_PROFILE_WRITE_REQUEST.test(clause) || EXPLICIT_REMEMBER_REQUEST.test(clause))) return true;
  return /(?:^|[。！？；.!?;\n])\s*(?:现在|之后|接下来|本轮|本次).{0,8}(?:可以|允许|同意|请).{0,8}(?:保存|记录|写入|更新|提取).{0,16}(?:画像|个人资料|职业事实|记忆)|^(?:you may|now you can|it is okay to|please)\b.{0,16}\b(?:save|store|remember|write|update)\b.{0,16}\b(?:profile|memory|personal facts?)\b/i.test(text);
}

export function resolveProfileSignalCapturePolicy(content: string, priorUserContent: readonly string[] = []): ProfileCapturePolicy {
  let blocked = false;
  for (const text of [...priorUserContent, content]) {
    if (!FICTIONAL.test(text) && !THIRD_PARTY.test(text) && explicitlyReauthorizesProfileCapture(text)) blocked = false;
    const constraints = deriveIntentConstraints(text);
    // A field-scoped ban ("current salary must not be written to the profile") only
    // withholds that field; it must not freeze the whole profile for the session.
    const fieldScoped = Boolean(constraints.profileFieldWriteBans?.length);
    if (!fieldScoped && (constraints.noProfileWrite || constraints.writePolicy === "forbidden" && !constraints.noResumeWrite && !constraints.noReferenceResumeWrite
      || NO_PERSONAL_WRITE.test(text) || hasGenericSaveProhibition(text)
      || hasEnglishPersonalWriteProhibition(text) || hasSessionOnlyIntent(text) || FICTIONAL.test(text))) blocked = true;
  }
  const fictional = FICTIONAL.test(content);
  const thirdParty = THIRD_PARTY.test(content);
  const operation = OPERATION.test(content);
  const allowed = !blocked && !thirdParty && !operation;
  const fieldWriteBans = Array.from(new Set([...priorUserContent, content].flatMap((text) => detectProfileFieldWriteBans(text))));
  // 撤回是删除已保存的个人事实，不是新增采集；即使本轮“只用于本次会话”，
  // 用户明确要求的撤回仍必须可执行。短确认（“撤回 B”）需要回看上一轮原话。
  const retractionRequested = !fictional && !thirdParty && (
    hasProfileRetractIntent(content)
    || priorUserContent.some((text) => hasProfileRetractIntent(text))
      && /(?:撤回|撤销|收回|删除|删掉|清除|清空|移除|剔除|去掉)/.test(content)
  );
  return {
    version: "profile-capture/v1",
    subject: fictional ? "fictional" : thirdParty ? "third_party" : operation ? "unknown" : "self",
    purpose: fictional ? "practice" : thirdParty ? "quotation" : operation ? "operation" : "personal_fact",
    allowedWriteDomains: allowed ? [...PERSONAL_DOMAINS, "profile_retract"] : retractionRequested ? ["profile_retract"] : [],
    fieldWriteBans,
    reason: blocked ? "personal_capture_forbidden" : thirdParty ? "source_not_self" : operation ? "operation_not_personal_fact" : "candidate_requires_confirmation",
  };
}

export function permitsProfileSignalCapture(content: string, priorUserContent: readonly string[] = []): boolean {
  return resolveProfileSignalCapturePolicy(content, priorUserContent).allowedWriteDomains.includes("profile_signal");
}

export function permitsProfileFactRetraction(content: string, priorUserContent: readonly string[] = []): boolean {
  return resolveProfileSignalCapturePolicy(content, priorUserContent).allowedWriteDomains.includes("profile_retract");
}
