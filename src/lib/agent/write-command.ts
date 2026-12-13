import type { AgentTaskType } from "@/lib/agent/task-contract";
import type { TaskWriteDomain } from "@/lib/agent/task-operation";
import { hasProfileWriteIntent, hasReferenceResumeSaveIntent } from "@/lib/agent/write-intent";
import { extractJobDiscoveryConditions } from "@/lib/job-discovery-criteria";

export type ExplicitWriteCommandKind =
  | "track_application"
  | "update_application_status"
  | "manage_application_lifecycle"
  | "application_note"
  | "save_jd"
  | "save_profile"
  | "save_reference_resume";

export interface ExplicitWriteCommand {
  kind: ExplicitWriteCommandKind;
  taskType: AgentTaskType;
  toolName: string;
  writeScope: TaskWriteDomain[];
  /** Deterministic args parsed from the user's sentence; the model may not rewrite these. */
  args: Record<string, unknown>;
}

/**
 * Turns an unambiguous write instruction into a command. The admission layer owns
 * write permission, so "帮我登记这条投递" cannot fall back to a read-only answer.
 */
export function detectExplicitWriteCommand(text: string): ExplicitWriteCommand | null {
  // Text after a material marker (JD/拒信/简历原文) quotes the source; it must not
  // be read as the user's own instruction.
  const source = text
    .replace(/\s+/g, " ")
    .split(/(?:\bJD|\bOffer|岗位描述|候选岗位原文|岗位原文|职位原文|简历原文|拒信原文|offer\s*原文)\s*[：:]/i)[0]
    .trim();
  if (!source) return null;

  const statusUpdate = matchStatusUpdate(source);
  if (statusUpdate) {
    return {
      kind: "update_application_status",
      taskType: "general_chat",
      toolName: "update_application_status",
      writeScope: ["application"],
      args: statusUpdate,
    };
  }

  // F2-05：重复投递合并是一等写命令；两个编号按出现顺序视为「来源 → 目标」。
  if (/合并\s*(?:到|进|至|为)/.test(source) && !/(?:不要|别|不用|先不|暂不)[^。；\n]{0,12}合并/.test(source) && /#\d{1,6}/.test(source)) {
    const ids = [...source.matchAll(/#(\d{1,6})/g)].map((match) => Number(match[1]));
    return {
      kind: "manage_application_lifecycle",
      taskType: "general_chat",
      toolName: ids.length >= 2 ? "merge_applications" : "",
      writeScope: ["application"],
      args: ids.length >= 2 ? { id: ids[0], targetId: ids[1] } : {},
    };
  }

  // F-10：普通对话里的轻量投递写入（加备注/建提醒）不应被 general_chat 的
  // read_only 策略挡死。命令只授权 application 写入范围，不冻结具体工具。
  // N-40：“把这个决定记到投递 #18 的备注里”是动词在前、编号在后的说法，
  // 旧规则只认“给 #18 …加备注”，于是整句被落到 profile_update。
  // 备注命令先于“接受/放弃 + 备注”的决定识别：两者都只授权 application 写入，
  // 但备注句不应被误标成状态迁移。
  const applicationNote = /(?:给|为|把|在)?\s*#?\d{1,6}\s*(?:这条|这个)?(?:投递|申请)?[^。；;\n]{0,10}(?:加|写|更新|记录|补充)[^。；;\n]{0,6}(?:备注|note)/i.test(source)
    || /(?:记到|记在|写到|写进|放进|记录到|补充到|加到|更新到|保存到).{0,20}(?:投递|申请|application)?\s*#?\d{1,6}[^。；;\n]{0,8}(?:备注|note)/i.test(source);
  // F2-07：提醒属于独立的生命周期命令（只授权 application 写入），不再并进备注分支，
  // 否则“设个提醒”会被标成 application_note，与既有生命周期断言不一致。
  if (applicationNote) {
    // “补回原备注/恢复原备注”是操作指令，不是要写入的备注内容；不要冻结 note，
    // 让模型先读取现有备注再用 appendNote 追加。
    if (isNoteRepairInstruction(source) && !isApplicationFinalDecision(source)) {
      return {
        kind: "application_note",
        taskType: "general_chat",
        toolName: "",
        writeScope: ["application"],
        args: {},
      };
    }
    // N-40：最终决定 + 明确备注编号时，服务端直接冻结“只追加备注”的写命令。
    // 决定句里的 #7/#8 可能指报告/Offer，模型在重复记录里反复核对也无法确定
    // 应用记录；但“投递 #18 的备注”是明确的写目标，不能再靠模型猜。
    const noteApplicationId = extractNoteApplicationId(source);
    if (noteApplicationId && isApplicationFinalDecision(source)) {
      return {
        kind: "application_note",
        taskType: "general_chat",
        toolName: "update_application_status",
        writeScope: ["application"],
        args: { id: noteApplicationId, appendNote: applicationDecisionNote(source) },
      };
    }
    return {
      kind: "application_note",
      taskType: "general_chat",
      toolName: "",
      writeScope: ["application"],
      args: {},
    };
  }

  if (isApplicationInterviewOrReminderCommand(source) || isRichApplicationStatusUpdate(source)) {
    return {
      kind: "manage_application_lifecycle",
      taskType: "general_chat",
      toolName: "",
      writeScope: ["application"],
      args: {},
    };
  }

  if (isApplicationRegistration(source)) {
    const args: Record<string, unknown> = {};
    const simpleDirect = !/(?:JD\s*#|报告\s*#|简历|草稿|机会\s*[AB]|合并|关联|备注|另外我也)/i.test(source);
    const pair = simpleDirect ? /([^\s，。；、（）()的]{2,40})的\s*([^\s，。；、（）()]{2,24})/.exec(source) : null;
    if (pair) {
      const company = pair[1].replace(/^(?:我|昨天|今天|前天|刚才|之前|自己|已经|已|帮我|请|麻烦|投了|投递了|申请了|投过|投给|登记|记录)+/g, "").trim();
      if (company.length >= 2) args.company = company;
      args.role = pair[2];
    }
    const status = /状态(?:是|为|[:：])?\s*([^\s，。；、（）()]{1,12})/.exec(source)?.[1]
      ?? /(已投递|已投|面试中|已面试|已拒绝|已录用|待投递|已offer)/.exec(source)?.[1];
    if (status) args.status = normalizeApplicationStatus(status);
    const appliedAt = /(\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?)/.exec(source)?.[1];
    if (appliedAt) args.date = appliedAt;
    const hasDeterministicIdentity = Boolean(args.company && args.role);
    return {
      kind: "track_application",
      taskType: "general_chat",
      toolName: hasDeterministicIdentity ? "track_application" : "",
      writeScope: ["application"],
      args: hasDeterministicIdentity ? args : {},
    };
  }

  // N-39：谈薪语境里的“目标/底线 + 数字”是谈判参数，不是画像事实。即使句子里
  // 出现“底线 19K”，没有明确“保存到画像/记住”也不能落到 profile_update。
  if (isSalaryNegotiationStatement(source)) return null;

  if (isSaveJdOnlyIntent(source)) {
    const args: Record<string, unknown> = {};
    const body = extractEmbeddedJdBody(source);
    if (body) args.jd_text = body;
    const url = /https?:\/\/[^\s，。；）)]+/.exec(source)?.[0];
    if (url) args.source_url = url;
    return {
      kind: "save_jd",
      taskType: "general_chat",
      toolName: "save_jd",
      writeScope: ["report"],
      args,
    };
  }

  if (hasProfileWriteIntent(source)) {
    // 定位/自我定位/求职方向必须走“预览 → 批准保存”，不能在这里被冻结成一次没有 draftHash 的 save_profile。
    if (/(?:自我定位|职业定位|重新定位|定位预览|求职方向|方向探索)/.test(source)) return null;
    // 底线类陈述仍可由确定性工具保存；其余画像事实由模型用 save_profile_facts 逐条引用原话记录，
    // 这里只决定任务类型，不冻结具体工具（否则技能/经历会被硬绑到只解析底线的工具上）。
    const conditions = extractJobDiscoveryConditions(source);
    // 仅凭“我在杭州工作”不能判定为求职底线；必须有明确的底线语言才走确定性底线工具。
    const bottomLineIntent = /(底线|不接受|不能接受|不考虑|必须全职|只考虑|工作制|大小周|外包派遣|薪资要求|期望薪资|最低薪资|薪资范围|不谈外包)/.test(source);
    const hasConstraints = bottomLineIntent && Boolean(conditions.location || conditions.salary?.min || conditions.salary?.max
      || conditions.excludeKeywords?.length || conditions.employmentForm);
    return {
      kind: "save_profile",
      taskType: "profile_update",
      toolName: hasConstraints ? "save_profile_constraints" : "",
      writeScope: ["profile"],
      args: {},
    };
  }
  if (hasReferenceResumeSaveIntent(source)) {
    return {
      kind: "save_reference_resume",
      taskType: "reference_resume_save",
      toolName: "save_reference_resume",
      writeScope: ["reference_resume"],
      args: {},
    };
  }
  return null;
}

function matchStatusUpdate(source: string): Record<string, unknown> | null {
  const verb = "(?:更新为|改为|改成|标记为|设为|变为)";
  const note = /(?:备注|notes?)\s*[：:]\s*([^。；\n]+)/.exec(source)?.[1]?.trim();
  const withNote = (args: Record<string, unknown>) => (note ? { ...args, appendNote: note } : args);
  const withStatusWord = new RegExp(`(?:投递|申请|记录)\\s*#?(\\d+)?[^。；\\n]{0,24}?状态[^。；\\n]{0,8}?${verb}\\s*[「“"']?([^\\s，。；、」”"']{1,12})`).exec(source);
  if (withStatusWord) {
    return withNote({
      ...(withStatusWord[1] ? { id: Number(withStatusWord[1]) } : {}),
      status: normalizeApplicationStatus(withStatusWord[2]),
    });
  }
  // “把投递 #38 标记为已放弃”不需要“状态”二字；这是决定写回最常见的说法。
  const direct = new RegExp(`(?:把|将)?\\s*(?:投递|申请|记录)\\s*#(\\d+)[^。；\\n]{0,16}?${verb}\\s*[「“"']?([^\\s，。；、」”"']{1,12})`).exec(source);
  if (direct) {
    return withNote({
      id: Number(direct[1]),
      status: normalizeApplicationStatus(direct[2]),
    });
  }
  const generic = new RegExp(`(?:把|将)\\s*([^\\s，。；]{1,30}?)\\s*(?:的)?状态[^。；\\n]{0,8}?${verb}\\s*[「“"']?([^\\s，。；、」”"']{1,12})`).exec(source);
  if (generic) {
    const target = generic[1].trim();
    const cleaned = target.replace(/^(?:投递|申请|记录|application)\s*#?/i, "").trim();
    const selector = /^\d+$/.test(cleaned) ? { id: Number(cleaned) }
      : /公司|科技|网络|集团|银行|证券|有限/.test(cleaned) ? { company: cleaned }
        : { role: cleaned };
    return withNote({ ...selector, status: normalizeApplicationStatus(generic[2]) });
  }
  return null;
}

/**
 * N-39：谈薪/谈判语境。用户在谈薪时说的“目标 20K×14、底线 19K×13”是谈判
 * 参数，不是“保存画像”的指令；只有同时明确“记住/保存到画像”才回到画像写入。
 */
export function isSalaryNegotiationStatement(source: string): boolean {
  const negotiationContext = /(谈薪|薪资谈判|薪酬谈判|薪资协商|谈判|涨薪|加薪|要价|和\s*HR\s*谈|找\s*HR\s*谈|HR\s*(?:回应|回复)|回应\s*HR|offer\s*(?:谈判|条件|薪资|待遇)|录用条件|谈offer)/i.test(source);
  const salaryParameter = /(?:\d{2,3}(?:\.\d)?\s*[kK](?:\s*[×xX*]\s*\d{1,2})?)|(?:目标|底线|期望|要价|底薪|月薪|年包|总包|签约金|签字费)/.test(source);
  const explicitProfileSave = /(?:保存|写入|记录|记到|记在|加到|更新|存|记住)(?:到|进|入)?\s*(?:求职|职业|个人)?(?:画像|profile)|(?:求职|职业|个人)?(?:画像|profile).{0,8}(?:保存|写入|记录|更新)/i.test(source);
  return negotiationContext && salaryParameter && !explicitProfileSave;
}

function isSaveJdOnlyIntent(source: string): boolean {
  const mentionsJd = /JD|职位描述|岗位描述|招聘信息/i.test(source);
  if (!mentionsJd) return false;
  const saveOnly = /(?:只|先|仅)\s*(?:保存|存|录入|入库|收录)/.test(source)
    || /(?:保存|存|录入|入库|收录)[^。；]{0,20}(?:不要|不|先不|暂不)\s*(?:评估|分析)/.test(source)
    || /(?:不要|不|先不|暂不)\s*(?:评估|分析)[^。；]{0,20}(?:只|先|仅)?\s*(?:保存|存|入库)/.test(source)
    || /(?:保存|存|放入|加入|录入)(?:到|进|入)\s*JD\s*库/i.test(source);
  if (!saveOnly) return false;
  // N-12: 只要同一句还要求评估/分析，就不能把任务窄化成“只保存”。
  // “先不评估，只保存”仍然算保存，因为评估被明确否定。
  const asksEvaluation = /(?:评估|分析|打分|评分|匹配度|给.{0,4}结论)/.test(source);
  const negatesEvaluation = /(?:不要|不|无需|不用|先不|暂不|别)\s*(?:做|进行|先)?\s*(?:评估|分析|打分|评分)/.test(source);
  if (asksEvaluation && !negatesEvaluation) return false;
  // "保存并评估" is not a save-only request.
  return !/(?:保存|存|入库)[^。；]{0,12}(?:并|然后|再|同时)\s*(?:评估|分析)/.test(source);
}

function extractEmbeddedJdBody(source: string): string | null {
  const labeled = /(?:JD\s*原文|JD\s*正文|岗位描述|职位描述|JD)\s*[：:]/i.exec(source);
  if (labeled) {
    const body = source.slice((labeled.index || 0) + labeled[0].length).trim();
    if (body.length >= 50) return body;
  }
  const colon = source.search(/[：:]/);
  if (colon >= 0) {
    const body = source.slice(colon + 1).trim();
    if (body.length >= 50) return body;
  }
  const bracket = source.search(/【[^】]{2,40}】/);
  if (bracket >= 0) {
    const body = source.slice(bracket).trim();
    if (body.length >= 50) return body;
  }
  return null;
}

function isApplicationQueryOnly(source: string): boolean {
  const hasQueryVerb = /(?:查一下|查询|查看|列出|看看|汇总|统计|目前所有|有哪些|哪些申请|陈旧申请|进展)/.test(source);
  const hasExplicitWrite = /(?:帮我|请|麻烦)?(?:登记|录入|新增|添加|建一条|更新.*状态|改为|改成|标记为|设为|设置.*提醒|创建.*提醒|取消.*提醒|保存.*面试|推进到)/.test(source);
  return hasQueryVerb && !hasExplicitWrite;
}

function isApplicationInterviewOrReminderCommand(source: string): boolean {
  if (isApplicationQueryOnly(source)) return false;
  // F2-07：补上“加/新增/补录/改/调整”等动词，以及“第 3 轮终面的时间改一下”这类
  // 名词在前的说法，否则明确的轮次写入会被落到只读 general_chat，模型只能草稿。
  const interviewWrite = /(?:登记|记录|保存|安排|更新|录入|推进|新增|添加|再加|补录|补上|修改|调整|改成|改到|改为|改一下).{0,16}(?:面试|一面|二面|三面|终面|首轮|复试|反馈|轮次|第\s*\d+\s*轮)|(?:一面|二面|三面|终面|面试|第\s*\d+\s*轮)[^。；\n]{0,16}?(?:时间|日期)?[^。；\n]{0,6}(?:改成|改到|改为|改一下|调整|更新|修改)|(?:一面|二面|三面|终面).{0,12}(?:时间定了|安排在|反馈|结果)/i.test(source);
  const reminderWrite = /(?:设置|创建|新建|添加|建一个|加一个|加个|设个|取消).{0,40}(?:提醒|跟进提醒|面试前.{0,6}提醒)|(?:给|为).{0,40}(?:面试|投递|申请).{0,40}(?:加|设|创建|添加).{0,10}提醒|(?:提醒我|加个提醒|设个提醒)/i.test(source);
  return interviewWrite || reminderWrite;
}

function isRichApplicationStatusUpdate(source: string): boolean {
  if (isApplicationQueryOnly(source)) return false;
  if (/(?:录入|评估|分析(?!师)|对比|比较|加入对比|谈薪|谈判|核实清单).{0,20}(?:offer|录用)|(?:offer|录用).{0,20}(?:录入|评估|分析(?!师)|对比|比较|加入对比|谈薪|谈判|核实清单)/i.test(source)) {
    return false;
  }
  const offerDecisionRecord = (
    /(?:接受|放弃|不接受|拒掉|接下|不接).{0,32}(?:\boffer\b|录用|投递|申请|#\d+)/i.test(source)
    || /(?:\boffer\b|录用|投递|申请|#\d+).{0,24}(?:接受|放弃|不接受|拒掉|接下|不接)/i.test(source)
  )
    && /(?:最终)?决定|请记录|记录决定|备注|更新|标记|保存|写入|变更|改状态/.test(source)
    && !/(?:建议|推荐|选哪个|该选|该怎么选|该不该|要不要|是否接受|如果|假设|只问|不用记录|不要记录|别记录)/.test(source);
  return offerDecisionRecord
    || /(?:更新|改为|改成|标记为|推进到|推进).{0,20}(?:状态|已回复|responded|面试中|interview|二面|终面|已拒绝|已放弃|offer)/i.test(source)
    || /(?:收到|录入|记录).{0,16}(?:HR|面试官).{0,12}(?:回复|回应|反馈)/i.test(source);
}

function isApplicationRegistration(source: string): boolean {
  if (isApplicationQueryOnly(source)) return false;
  // 排除把名词“投递记录/申请记录”误当成动词“记录”，也排除 Offer 录入/评估场景
  const stripped = source.replace(/(?:投递|申请|跟踪|追踪|历史)记录/g, "记录条目");
  if (/\boffer\b|录用/i.test(stripped)) return false;
  const hasRegisterVerb = /登记|记录|录入|新增|添加|记一下|建一条/.test(stripped);
  const mentionsApplication = /投递|申请|投了|投过|已投/.test(stripped);
  return hasRegisterVerb && mentionsApplication;
}

function normalizeApplicationStatus(value: string): string {
  const status = value.replace(/[。.\s]+$/, "");
  if (/已投|投递|投了/.test(status)) return "applied";
  if (/面试|在面/.test(status)) return "interview";
  if (/拒绝|挂了/.test(status)) return "rejected";
  if (/录用|offer/i.test(status)) return "offer";
  if (/回复/.test(status)) return "responded";
  if (/放弃/.test(status)) return "discarded";
  return status;
}

/** 用户明确作出“接受/放弃”的最终决定（不是询问、建议或普通备注）。 */
export function isApplicationFinalDecision(source: string): boolean {
  const acceptOrDiscard = /(?:接受|放弃|不接受|拒掉|接下|不接).{0,32}(?:\boffer\b|录用|投递|申请|#\d+)/i.test(source)
    || /(?:\boffer\b|录用|投递|申请|#\d+).{0,24}(?:接受|放弃|不接受|拒掉|接下|不接)/i.test(source);
  return acceptOrDiscard
    && /(?:我|本人|已)?决定|请记录|记录决定|最终选择/.test(source)
    && !/(?:建议|推荐|选哪个|该选|该怎么选|该不该|要不要|是否接受|如果|假设|只问|不用记录|不要记录|别记录)/.test(source);
}

function extractNoteApplicationId(source: string): number | undefined {
  const patterns = [
    /投递\s*#(\d{1,6})[^。；;\n]{0,10}备注/,
    /#(\d{1,6})\s*(?:这条|这个)?(?:投递|申请)?[^。；;\n]{0,8}备注/,
    /(?:给|为|把)\s*#(\d{1,6})/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(source);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function isNoteRepairInstruction(source: string): boolean {
  return /(?:补回|恢复|还原|保留).{0,8}(?:原)?备注|用.{0,8}追加备注.{0,8}(?:方式|补|恢复)|不要覆盖.{0,8}备注/.test(source);
}

function applicationDecisionNote(source: string): string {
  const clauses = source.split(/[；;\n。]/).map((clause) => clause.replace(/\s+/g, " ").trim()).filter(Boolean);
  const decisionClause = clauses.find((clause) => (
    /(?:接受|放弃|不接受|拒掉|接下|不接).{0,32}(?:\boffer\b|录用|投递|申请|#\d+)/i.test(clause)
    || /(?:\boffer\b|录用|投递|申请|#\d+).{0,24}(?:接受|放弃|不接受|拒掉|接下|不接)/i.test(clause)
  ));
  const decision = (decisionClause || clauses[0] || source).replace(/[。.\s]+$/, "");
  return `本人最终决定：${decision}`;
}
