export type NegatedWriteTarget = "resume" | "profile" | "reference_resume";

const NEGATION = "(?:不要|不用|无需|不需要|不必|别|禁止|取消|不(?:要|再)?)";
const WRITE_ACTION = "(?:自动|静默)?(?:优化|修改|改写|润色|重写|生成|创建|保存|写入|应用|撤销|回滚|导入|同步|替换|覆盖|记录|沉淀|提取|刷新|完善|加入|建立|更新)";

const SUBJECTS: Record<NegatedWriteTarget, string> = {
  resume: "(?:我的|当前|现在|已有)?(?:简历|履历|resume|cv)",
  profile: "(?:求职画像|职业画像|个人画像|画像|profile)",
  reference_resume: "(?:优秀|参考|标杆|样例|范例)(?:简历|履历|resume|cv)",
};

export function detectNegatedWriteIntent(content: string): NegatedWriteTarget | null {
  const text = content.replace(/[^\S\n]+/g, "").trim();
  if (!text) return null;
  const clauses = text.split(/[，,。；;！？!?\n]/).filter(Boolean);
  const targets = ["reference_resume", "profile", "resume"] as const;
  for (const target of targets) {
    const subject = SUBJECTS[target];
    const patterns = [
      new RegExp(`${NEGATION}.{0,10}${WRITE_ACTION}.{0,16}${subject}`, "i"),
      new RegExp(`${NEGATION}.{0,10}${subject}.{0,16}${WRITE_ACTION}`, "i"),
      new RegExp(`${subject}.{0,12}${NEGATION}.{0,10}${WRITE_ACTION}`, "i"),
    ];
    if (patterns.some((pattern) => clauses.some((clause) => pattern.test(clause)))) return target;
  }
  for (const clause of clauses) {
    if (!new RegExp(`${NEGATION}.{0,10}${WRITE_ACTION}`, "i").test(clause)) continue;
    const mentionedTargets = targets.filter((target) => new RegExp(SUBJECTS[target], "i").test(clause));
    if (mentionedTargets.length === 1) return mentionedTargets[0];
    if (!mentionedTargets.length) {
      if (/记忆|记住|报告|文件|投递|扫描|面试|\b(?:memory|report|file|application)\b/i.test(clause)) continue;
      const contextualTargets = targets.filter((target) => new RegExp(SUBJECTS[target], "i").test(text));
      if (contextualTargets.length === 1) return contextualTargets[0];
    }
  }
  return null;
}

export function independentRequestText(content: string): string {
  return content.split(/[。；;\n]|，(?=请|帮我|然后|只)/).filter((clause) => !detectNegatedWriteIntent(clause)).join("。");
}

export function hasResumeWriteIntent(content: string): boolean {
  if (detectNegatedWriteIntent(content) === "resume") return false;
  return /(优化|修改|改写|润色|重写|生成|创建|保存|写入|应用|用这个|撤销|回滚|导入|同步|替换).{0,16}(简历|履历|resume|cv)|(简历|履历|resume|cv).{0,16}(优化|修改|改写|润色|重写|生成|创建|保存|写入|应用|用这个|撤销|回滚|导入|同步|替换)/i.test(content);
}

/** A draft request may coexist with a prohibition on editing the saved CV. */
export function hasExplicitResumeDraftOnlyIntent(content: string): boolean {
  const text = content.replace(/\s+/g, "");
  const resumeContext = /(简历|履历|resume|cv)/i.test(text);
  const draftOutput = /(草稿|优化建议|修改建议|改写建议|优化方案)/i.test(text);
  const draftOnly = /(只|仅|先).{0,14}(生成|出|给|提供|做).{0,16}(草稿|建议|方案)|(草稿|建议|方案).{0,12}(只|仅).{0,8}(生成|出|给)/i.test(text);
  const noApply = /(不|不要|不用|无需|别|禁止).{0,5}(应用|保存|覆盖|写入|新增简历版本|生成简历版本)/i.test(text);
  return resumeContext && draftOutput && draftOnly && noApply;
}

export function hasProfileWriteIntent(content: string): boolean {
  if (detectNegatedWriteIntent(content) === "profile") return false;
  return /(更新|保存|写入|记录|沉淀|提取|同步|刷新|完善|加入|修改|生成|建立|做).{0,16}(求职画像|职业画像|个人画像|画像|profile)|(求职画像|职业画像|个人画像|画像|profile).{0,16}(更新|保存|写入|记录|沉淀|提取|同步|刷新|完善|加入|修改|生成|建立)/i.test(content);
}

/** Users often say 「优化工作经历」 without the word 简历; treat resume section vocabulary as resume work. */
export function hasResumeSectionWorkIntent(content: string): boolean {
  if (/(?:不要|禁止|不允许|不得|请勿|别|不用|无需).{0,10}(?:优化|修改|改写|润色|重写|量化|扩写|精简|调整|生成|创建|做).{0,16}(?:工作经历|项目经验|项目经历|教育背景|个人概述|技能|工作履历)/.test(content)
    || /(?:工作经历|项目经验|项目经历|教育背景|个人概述|技能|工作履历).{0,10}(?:不要|别|不用|无需).{0,8}(?:改|修改|动)/.test(content)) {
    return false;
  }
  return /(工作经历|项目经验|项目经历|教育背景|个人概述|技能|工作履历)/.test(content)
    && /(优化|修改|改写|润色|重写|量化|扩写|精简|调整|生成|创建|做)/.test(content);
}

export function hasReferenceResumeSaveIntent(content: string): boolean {
  if (detectNegatedWriteIntent(content) === "reference_resume") return false;
  return /(保存|存|沉淀|加入|放到).{0,20}(优秀|参考|标杆|样例|范例).{0,20}(简历|履历|resume|cv)|(优秀|参考|标杆|样例|范例).{0,20}(简历|履历|resume|cv).{0,20}(保存|存|沉淀|加入|放到)/i.test(content);
}
