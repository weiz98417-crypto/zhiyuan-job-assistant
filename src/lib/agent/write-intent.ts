export type NegatedWriteTarget = "resume" | "profile" | "reference_resume";

// `不` alone is a negation ("不写入"), but "不接受996" is a job preference, not a
// write prohibition — excluding the preference verbs keeps condition parsing sane.
const NEGATION = "(?:不要|不用|无需|不需要|不必|别|禁止|取消|不再|不能|不得|绝不能|决不能|暂不|先不|不(?!接受|考虑|介意|想|喜欢))";
const WRITE_ACTION = "(?:自动|静默|直接)?(?:优化|修改|改动|改写|润色|重写|生成|创建|保存|写入|写进|写到|存到|加到|放进|应用|撤销|回滚|导入|同步|替换|覆盖|记录|沉淀|提取|刷新|完善|加入|建立|更新|移除|删除|清除|撤回)";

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
  // 引号里的“不要写进画像”是引用/说明作用域，不是本轮指令；否则
  // “我刚才说的‘不要写进画像’只针对当前薪资，其他都可以保存”会被误判为禁令。
  const directive = content.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`]*`/g, "");
  if (detectNegatedWriteIntent(directive) === "profile") return false;
  if (/(更新|保存|写入|记录|沉淀|提取|同步|刷新|完善|加入|修改|生成|建立|做).{0,16}(求职画像|职业画像|个人画像|画像|profile)|(求职画像|职业画像|个人画像|画像|profile).{0,16}(更新|保存|写入|记录|沉淀|提取|同步|刷新|完善|加入|修改|生成|建立)/i.test(directive)) return true;
  // 用户直接陈述或补充长期求职底线时，即使没说“保存到画像”，也属于可落库的个人事实。
  // 但“按/对照/根据/结合/基于我的底线筛选/分析/决策”或“请说明底线与风险”是读取已有底线，绝不能当成画像写入。
  const readingExistingBaseline = /(?:按|按照|对照|根据|结合|参照|基于|符合|违背|围绕|说明|评估|分析|考虑|用).{0,24}(?:我的|个人|已有|之前)?(?:不可妥协(?:的)?)?底线/.test(directive);
  const statingBaseline = !readingExistingBaseline && (
    /(?:薪资底线|最低薪资|期望薪资|必须全职)/.test(directive)
    || /(?:补充|设定|设置|更新|记录|写明|加上).{0,6}底线|(?:我的|求职|个人)?底线(?:是|为|[：:]|\s*\d)/.test(directive)
  );
  return statingBaseline
    || /我.{0,8}(不接受|不考虑|不要).{0,12}(996|大小周|外包|纯取数|派遣)/.test(directive);
}

export function hasReferenceResumeSaveIntent(content: string): boolean {
  if (detectNegatedWriteIntent(content) === "reference_resume") return false;
  return /(保存|存|沉淀|加入|放到).{0,20}(优秀|参考|标杆|样例|范例).{0,20}(简历|履历|resume|cv)|(优秀|参考|标杆|样例|范例).{0,20}(简历|履历|resume|cv).{0,20}(保存|存|沉淀|加入|放到)/i.test(content);
}

const RETRACT_VERB = "(?:撤回|撤销|收回|删除|删掉|清除|清空|移除|剔除|去掉|作废|不再保留|不要保留|别保留|停止保存)";
const LONG_TERM_TARGET = "(?:长期(?:画像|记忆|档案|事实|保存|记录|数据)|永久(?:保存|记忆|记录)|已保存|保存过|落库|入库|事实账本|画像里|画像中|职业事实|长期事实|记忆库)";
const NEGATED_RETRACT = /(?:不要|不用|无需|不需要|不必|别|禁止|请勿|不允许|不得).{0,10}(?:撤回|撤销|收回|删除|删掉|清除|清空|移除|剔除|去掉|作废|保留)/;

/**
 * 撤回/删除“已经长期保存的个人事实”，与“本轮不要写入新事实”是两件事。
 * 会话级写禁令只管新增，不应吞掉用户明确要求的撤回。
 */
export function hasProfileRetractIntent(text: string): boolean {
  const normalized = text.replace(/[^\S\n]+/g, "");
  return normalized.split(/[，,。；;！!？?\n]/).filter(Boolean).some((clause) => {
    if (NEGATED_RETRACT.test(clause)) return false;
    return new RegExp(`${RETRACT_VERB}.{0,24}${LONG_TERM_TARGET}|${LONG_TERM_TARGET}.{0,24}${RETRACT_VERB}`).test(clause);
  });
}

/** 工具参数是否只表达撤回（retractKeys / retractKinds 非空）。 */
export function isProfileFactRetractionParams(params: Record<string, unknown> | null | undefined): boolean {
  if (!params) return false;
  return ["retractKeys", "retractKinds"].some((key) => {
    const value = params[key];
    if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).some(Boolean);
    if (typeof value === "string") {
      const trimmed = value.trim();
      return Boolean(trimmed) && trimmed !== "[]";
    }
    return value !== undefined && value !== null && value !== "";
  });
}
