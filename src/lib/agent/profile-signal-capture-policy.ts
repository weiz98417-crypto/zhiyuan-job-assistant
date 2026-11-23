import { deriveIntentConstraints, explicitlyAuthorizedWriteDomains } from "@/lib/agent/intent-constraints";
import { hasSessionOnlyIntent } from "@/lib/agent/session-only-intent";
import { isCareerPositioningSaveApproval } from "@/lib/agent/career-positioning-result";

export type ProfileCaptureDomain = "profile_signal" | "memory_candidate" | "profile" | "memory_index";

export interface ProfileCapturePolicy {
  version: "profile-capture/v1";
  subject: "self" | "fictional" | "third_party" | "unknown";
  purpose: "personal_fact" | "practice" | "quotation" | "operation";
  allowedWriteDomains: ProfileCaptureDomain[];
  reason: string;
}

const PERSONAL_DOMAINS: ProfileCaptureDomain[] = ["profile_signal", "memory_candidate", "profile", "memory_index"];
const FICTIONAL = /(?:虚构|假设|示例|演示|测试).{0,12}(?:资料|经历|数据|人物|对话|场景|练习)|(?:虚构|假设|示例|演示).{0,12}(?:算术|计算)|(?:假如|假设)(?:我|本人)|\b(?:fictional|synthetic|hypothetical|example)\b.{0,24}\b(?:profile|resume|data|scenario|conversation|practice)\b/i;
const THIRD_PARTY = /(?:引用|引述|转述).{0,12}(?:同事|朋友|原话|他人)|(?:不是|不属于).{0,8}(?:我|本人).{0,8}(?:资料|经历|职业事实|偏好|事实)|\bmy\s+(?:friend|colleague)\s+(?:says?|said)\b|\bnot\s+my\s+(?:personal\s+)?facts?\b/i;
const NO_PERSONAL_WRITE = /(?:不要|请勿|禁止|不允许|不用|无需|别).{0,12}(?:保存|记录|写入|更新|提取|沉淀).{0,24}(?:画像|个人资料|职业事实|记忆|任何(?:数据|内容))|(?:^|[、，。；！？,.;!?\s])(?:不|不要|请勿|禁止|不允许|不得|不用|无需|别)(?:自动|静默)?(?:保存|记录|写入|更新|提取|沉淀|记住|记)(?:[、，。；！？,.;!?\s]|$)|(?:不要|禁止|不允许).{0,8}(?:任何写入|入库|写入记忆)/i;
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
  // LF-13/14: the user first consents to a field list, then approves that exact list.
  if (isCareerPositioningSaveApproval(text)) return true;
  return /(?:^|[。！？；.!?;\n])\s*(?:现在|之后|接下来|本轮|本次).{0,8}(?:可以|允许|同意|请).{0,8}(?:保存|记录|写入|更新|提取).{0,16}(?:画像|个人资料|职业事实|记忆)|(?:愿意|同意|确认).{0,8}(?:长期)?保存.{0,40}(?:教育|工作时间线|项目|贡献|技能|主方向|备选|薪资|底线|城市)|^(?:you may|now you can|it is okay to|please)\b.{0,16}\b(?:save|store|remember|write|update)\b.{0,16}\b(?:profile|memory|personal facts?)\b/i.test(text);
}

export function resolveProfileSignalCapturePolicy(content: string, priorUserContent: readonly string[] = []): ProfileCapturePolicy {
  const blockedDomains = new Set<ProfileCaptureDomain>();
  for (const text of [...priorUserContent, content]) {
    const authorization = explicitlyAuthorizedWriteDomains(text);
    if (!FICTIONAL.test(text) && !THIRD_PARTY.test(text) && explicitlyReauthorizesProfileCapture(text)) {
      if (authorization.all) blockedDomains.clear();
      if (authorization.domains.includes("profile") || /\bprofile\b/i.test(text)) {
        blockedDomains.delete("profile_signal");
        blockedDomains.delete("profile");
      }
      if (authorization.domains.includes("memory_candidate") || /\bmemory\b/i.test(text)) {
        blockedDomains.delete("memory_candidate");
        blockedDomains.delete("memory_index");
      }
    }
    const constraints = deriveIntentConstraints(text);
    if (constraints.forbiddenAllWrites || hasEnglishPersonalWriteProhibition(text) || hasSessionOnlyIntent(text) || FICTIONAL.test(text)
      || constraints.writePolicy === "forbidden" && !constraints.noProfileWrite && !constraints.noResumeWrite && !constraints.noReferenceResumeWrite && !constraints.forbiddenWriteDomains?.length) {
      PERSONAL_DOMAINS.forEach((domain) => blockedDomains.add(domain));
    }
    if (constraints.noProfileWrite || constraints.forbiddenWriteDomains?.includes("profile")) {
      blockedDomains.add("profile_signal");
      blockedDomains.add("profile");
    }
    if (constraints.forbiddenWriteDomains?.includes("memory_candidate")) {
      blockedDomains.add("memory_candidate");
      blockedDomains.add("memory_index");
    }
    if (NO_PERSONAL_WRITE.test(text) && !constraints.forbiddenWriteDomains?.length && !constraints.noResumeWrite && !constraints.noReferenceResumeWrite) {
      PERSONAL_DOMAINS.forEach((domain) => blockedDomains.add(domain));
    }
  }
  const fictional = FICTIONAL.test(content);
  const thirdParty = THIRD_PARTY.test(content);
  const operation = OPERATION.test(content);
  const allowedWriteDomains = thirdParty || operation ? [] : PERSONAL_DOMAINS.filter((domain) => !blockedDomains.has(domain));
  return {
    version: "profile-capture/v1",
    subject: fictional ? "fictional" : thirdParty ? "third_party" : operation ? "unknown" : "self",
    purpose: fictional ? "practice" : thirdParty ? "quotation" : operation ? "operation" : "personal_fact",
    allowedWriteDomains,
    reason: allowedWriteDomains.length === 0 && blockedDomains.size ? "personal_capture_forbidden" : thirdParty ? "source_not_self" : operation ? "operation_not_personal_fact" : "candidate_requires_confirmation",
  };
}

export function permitsProfileSignalCapture(content: string, priorUserContent: readonly string[] = []): boolean {
  return resolveProfileSignalCapturePolicy(content, priorUserContent).allowedWriteDomains.includes("profile_signal");
}
