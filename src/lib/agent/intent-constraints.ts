import {
  detectNegatedWriteIntent,
  hasProfileWriteIntent,
  hasResumeWriteIntent,
  hasReferenceResumeSaveIntent,
} from "@/lib/agent/write-intent";
import { requestsPendingRejectionCandidate } from "@/lib/agent/pending-memory-intent";
import { hasSessionOnlyIntent } from "@/lib/agent/session-only-intent";

export type IntentWritePolicy = "forbidden" | "proposal_only" | "allowed";

export interface IntentConstraints {
  writePolicy: IntentWritePolicy;
  noProfileWrite: boolean;
  noResumeWrite: boolean;
  noReferenceResumeWrite: boolean;
}

export function deriveIntentConstraints(content: string): IntentConstraints {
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
  if (/(?:只|仅)(?:需|需要)?(?:做|帮我|给我)?(?:整理|解释|查看|阅读|分析|讨论|咨询).{0,30}(?:事实|信息|内容|条件|材料)|(?:不要|禁止|不允许).{0,8}(?:保存报告|生成报告|更新投递|写入记忆|入库|任何写入)/i.test(content)) {
    constraints.writePolicy = "forbidden";
  }
  if (hasSessionOnlyIntent(content) || /不保存任何数据/.test(content)) constraints.writePolicy = "forbidden";
  return constraints;
}
