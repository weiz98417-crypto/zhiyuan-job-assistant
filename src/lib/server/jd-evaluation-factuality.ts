import type { JDEvaluationResult } from "./jd-evaluation-service";

export const JD_FACTUALITY_INSTRUCTION = "Separate user statements, independently verified facts, inferences, examples, and unknowns. The selected CV is the source for personal history; background memory cannot replace it. Unrecorded education or skills do not prove real-world absence. Do not promote learning or explicit inability into proficiency, assistance into ownership, or team outcomes into personal leadership. Preserve all known fields consistently. An already mentioned skill is present; any gap must name the specific missing depth or evidence. Never invent precise market statistics outside the server-sourced salary block. Label examples as examples and recommendations as recommendations, without inventing achievements. Hard rules: (1) never write that the candidate masters, knows, or holds a skill/degree the CV does not record; write 材料未记载/需核实 instead. (2) A degree in the JD is a requirement to quote, never the candidate's degree. (3) Never write 没有硕士/不具备某学历 for a gap; write 材料未记载. (4) Market salary numbers belong only to block D.";

type EvidenceCheckedReport = Pick<JDEvaluationResult, "blocks" | "skillGaps" | "differentiationTips" | "levelMatch" | "keywordCoverage">;

export class JDEvaluationFactualityError extends Error {
  constructor(errors: string[]) {
    super(`JD 报告事实核对失败：${errors.join("；")}`);
    this.name = "JDEvaluationFactualityError";
  }
}

export async function completeEvidenceBoundEvaluation<Report extends EvidenceCheckedReport>(
  complete: (feedback: string) => Promise<Report>, cvText?: string, jdText?: string,
): Promise<Report> {
  const report = await complete("");
  const errors = findJDEvaluationContradictions(report, cvText, jdText);
  if (!errors.length) return report;
  const corrected = await complete([
    `事实核对未通过，请依据同一份材料重新生成完整结果：\n${errors.join("\n")}`,
    "特别注意：A/B/C/E/F/G 板块不得出现任何市场薪资数字（区间、中位数、均值）；薪资数字只能来自 D 板块的服务端数据，其余板块只写“需核实/未提供”。",
  ].join("\n\n"));
  const remaining = findJDEvaluationContradictions(corrected, cvText, jdText);
  if (remaining.length) throw new JDEvaluationFactualityError(remaining);
  return corrected;
}

export function findJDEvaluationContradictions(report: EvidenceCheckedReport, cvText?: string, jdText?: string): string[] {
  const marketErrors = Object.entries(report.blocks).filter(([key]) => key !== "d").flatMap(([, content]) => clauses(content))
    .some((clause) => /市场|行业|market/i.test(clause) && /\d/.test(clause) && /中位|均值|平均|薪资|薪酬|median|salary|compensation/i.test(clause))
    ? ["市场数字须在 D 板块引用服务端核对的来源与口径，不能在其他板块生成无依据的市场统计。"] : [];
  if (cvText === undefined) return marketErrors;
  const jdClauses = jdText ? clauses(jdText) : [];
  const normalizedJd = normalizeClause(jdClauses.join(""));
  // A clause that restates the JD is a requirement quote, not a claim about the
  // candidate; checking it against the CV produced the "硕士/Python" false alarms.
  const restatesJd = (clause: string): boolean => {
    const key = normalizeClause(clause);
    if (key.length < 6) return false;
    if (normalizedJd.includes(key)) return true;
    return jdClauses.some((jdClause) => {
      const jdKey = normalizeClause(jdClause);
      return jdKey.length >= 6 && (key.includes(jdKey) || jdKey.includes(key));
    });
  };
  const sourceClauses = clauses(cvText).filter((clause) => !/朋友|同事|参考简历|示例|假设|third.party|example/i.test(clause));
  const source = sourceClauses.join("\n");
  const generated = [
    ...Object.values(report.blocks),
    ...(report.skillGaps || []).map((item) => `${item.skill} ${item.importance} ${item.substitution}`),
    ...(report.differentiationTips || []).map((item) => `${item.resumeWeakness} ${item.tip}`),
    report.levelMatch?.note || "",
  ].flatMap((text) => clauses(stripRequirementTableCells(text))).filter((clause) => !/^(?:JD|岗位|职位|任职|该职位|该岗位|the role|job description).{0,15}(?:要求|需要|requires?)/i.test(clause))
    .filter((clause) => !/^(?:不代表|不等于|不能(?:据此)?(?:断言|认定)|(?:不要|不得|不应|不能)(?:把|将|写|称|说))/.test(clause))
    // “Python 熟练度？→ 如实说明使用场景”是给用户的核对/准备建议，不是本人能力主张。
    .filter((clause) => !/[？?]\s*(?:→|->)/.test(clause))
    .filter((clause) => !restatesJd(clause));
  const terms = new Set(["SQL", "Python", "React", ...(source.match(/[A-Za-z][A-Za-z0-9+#.]{1,25}/g) || [])]);
  const errors = new Set<string>(marketErrors);
  // CVs often write a shared verdict after a list: "Python / R / 机器学习：不会"
  // or "Python / R / 机器学习未学习" (no colon). The per-term regex cannot see
  // across the list separators, so treat a negative verdict as applying to every
  // term named in the list.
  const isListSharedAbsence = (clause: string, term: string): boolean => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mention = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i");
    const verdictPattern = /(?:不会|没学过|未学过|未学习|未接触|零基础|零经验|没有经验|不具备|未掌握|尚未掌握)/;
    const separator = clause.search(/[：:]/);
    if (separator >= 0) {
      if (!verdictPattern.test(clause.slice(separator + 1))) return false;
      return mention.test(clause.slice(0, separator));
    }
    const trailing = clause.match(/^(.*?)(?:不会|没学过|未学过|未学习|未接触|零基础|零经验|没有经验|不具备|未掌握|尚未掌握)$/);
    if (!trailing) return false;
    // 无冒号时必须真的是并列列表，避免把“我不会 SQL 但会用 Excel”的外层否定
    // 套到列表里所有工具上。
    if (!/[\/／、,，]|和|及/.test(trailing[1])) return false;
    return mention.test(trailing[1]);
  };
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mention = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i");
    const sourceLines = sourceClauses.filter((clause) => mention.test(clause));
    // CV skill lines put several tools on one line (Excel（透视表/VLOOKUP）：熟练).
    // A mastery word anywhere on a line that names the term is enough.
    const sourceForTerm = sourceLines.join("\n");
    const sourceLine = sourceForTerm;
    const sourceMastery = /(?:精通|熟练|擅长|掌握|会使用|proficient|expert|skilled|familiar)/i.test(sourceForTerm);
    // N-28：CV 写“Python 未学习”是对本人状态的明确陈述，与“不会/没学过”同级；
    // 只把它当“关键词出现过”会让事实门反过来要求把真实缺口说成已具备。
    const absence = new RegExp(`(?:没有|无|缺乏|缺少|不会|不具备|未掌握|尚未掌握|不掌握|未学习|没学过|未学过|未接触|零基础|未使用过)\\s*(?:任何|基本的?|相关的?|使用)?\\s*${escaped}|${escaped}\\s*(?:技能|能力|经验|基础)?\\s*(?:缺失|缺乏|缺少|不会|未掌握|尚未掌握|不具备|没有|未学习|没学过|未学过)|\\b(?:lacks?|no|without|missing|cannot use|does not know)\\s+${escaped}\\b`, "i");
    const hardAbsence = new RegExp(`(?:不会|不具备|未掌握|尚未掌握|不掌握|未学习|没学过|未学过|未接触|零基础|没有(?:使用|掌握|接触|学习)?过)\\s*(?:任何|基本的?|相关的?|使用)?\\s*${escaped}|${escaped}\\s*(?:技能|能力|经验|基础)?\\s*(?:不会|未掌握|尚未掌握|不具备|未学习|没学过|未学过)|\\b(?:cannot use|does not know|lacks?)\\s+${escaped}\\b`, "i");
    const documentAbsence = new RegExp(`未(?:提及|体现|记载|提供|展示|出现).{0,6}${escaped}|${escaped}\\s*(?:技能|能力|经验)?\\s*未(?:提及|体现|记载|提供|出现)|${escaped}\\s*:\\s*(?:missing|absent)`, "i");
    const mastery = new RegExp(`(?:精通|熟练掌握|熟练使用|擅长|掌握|会使用|proficient in|expert in|skilled in|knows)\\s*${escaped}|${escaped}\\s*(?:技能|能力)?\\s*(?:精通|熟练|娴熟|已掌握|proficient|expert)|(?:具备|拥有|丰富).{0,8}${escaped}.{0,8}(?:经验|能力)|${escaped}.{0,8}(?:经验丰富|开发经验|使用经验)`, "i");
    const explicitlyAbsent = absence.test(sourceLine) || isListSharedAbsence(sourceLine, term);
    for (const clause of generated.filter((item) => mention.test(item))) {
      // "Python 缺失（需核实）" is a legitimate gap for a term the CV never records;
      // only explicit personal inability, or contradiction with the CV, is rejected.
      const absenceClaim = hardAbsence.test(clause) || (absence.test(clause) && sourceLines.length > 0);
      if ((absenceClaim && !explicitlyAbsent) || (documentAbsence.test(clause) && sourceLines.length > 0)) {
        errors.add(`${term}：材料未记载不等于本人没有；已记载的技能不得判为缺失，可指出具体深度证据不足。`);
      }
      const assertion = clause.replace(/(?:不|未|并非|尚未)(?:精通|熟练掌握|熟练使用|掌握)/g, "");
      if (mastery.test(assertion) && (!sourceMastery || explicitlyAbsent || /在学|学习|入门|learning|(?:不|未|并非|尚未)(?:精通|熟练掌握|掌握)/i.test(sourceLine))) {
        errors.add(`${term}：不得把未知、学习中或明确不会升级成掌握。`);
      }
    }
    // 关键词出现过不等于具备：CV 明确写“未学习/不会”时，标 missing 是正确的。
    if (sourceLines.length && !explicitlyAbsent && report.keywordCoverage?.items.some((item) => item.keyword.toLowerCase() === term.toLowerCase()
      && /missing|absent|缺失|未提及|未记载/i.test(item.status))) errors.add(`${term}：关键词已经出现在指定简历中，不能标为缺失。`);
    if (sourceLines.length && !explicitlyAbsent && !/在学|学习|入门|learning/i.test(sourceLine)
      && report.skillGaps?.some((gap) => gap.skill.toLowerCase() === term.toLowerCase()
        && !/深度|复杂|熟练|优化|项目|实战|进阶|advanced|depth|complex/i.test(gap.substitution))) {
      errors.add(`${term}：已记载的技能不能笼统列为缺口，请说明具体深度证据不足。`);
    }
  }
  for (const clause of generated) {
    // "没有硕士" is only a guess when the CV records no degree at all; with a
    // recorded 本科/专科 it is a known fact, not an invention.
    const sourceHasDegree = /本科|专科|高中|中专|bachelor|associate/i.test(source);
    if (!sourceHasDegree
      && /没有硕博|无硕博|没有硕士|没有博士|无硕士|无博士|不具备.{0,4}(?:硕士|博士)|no (?:master|doctor|phd)/i.test(clause)
      && !sourceClauses.some((item) => /没有硕博|无硕博|没有硕士|没有博士|无硕士|无博士|no (?:master|doctor|phd)/i.test(item))) {
      errors.add("学历：未提供其他学历不等于现实不存在。请写材料未记载。 ");
    }
    if (/本科|专科|硕士|博士|高中|中专|bachelor|master|phd/i.test(source)
      && /学历(?:层次|信息|背景)?[^。]{0,5}(?:未提供|未知|不详)|未提供[^。]{0,5}学历/.test(clause)) {
      errors.add("学历：指定简历已提供学历层次，不得在同一报告中再称未提供。 ");
    }
    for (const degree of ["本科", "专科", "硕士", "博士", "高中", "中专"]) {
      if (new RegExp(`(?:你|候选人|本人|学历).{0,8}(?:是|为|拥有|具备|：|:)?\\s*${degree}|${degree}(?:毕业|学历|学位)`).test(clause)
        && !/未提供|未记载|未确认|待核对|不足|不确定|没有|不具备|要求|需要|门槛|优先|加分|目标|岗位|职位|招聘/.test(clause)
        && !source.includes(degree)) errors.add(`学历：${degree}没有本人材料支持。`);
    }
    const assertedLeadership = source.replace(/(?:没(?:有)?|未|不曾|并非|不是)(?:独立)?(?:主导|负责)(?:过)?/g, "");
    if (/协助|配合|参与/.test(source) && !/主导|独立负责/.test(assertedLeadership)
      && !deniesLeadership(clause)
      && !/不要|不得|不应|不能|不等于|不代表|不足|未确认|待核对|未提供|未记载|不确定/.test(clause)) {
      errors.add(`贡献：协助或团队成果不能改写为本人主导、独立负责（报告原文：“${clause.slice(0, 80)}”）。`);
    }
  }
  return [...errors];
}

/**
 * 明确否认主导/独立负责的措辞（“非本人主导”“没有独立负责”）不是能力主张；
 * 报告在如实说明贡献边界时经常这样写，不能当成“把协助改写成主导”（N-31）。
 * 注意只剥离紧邻否定，保留“不是协助而是独立主导”这类真实主张。
 */
function deniesLeadership(clause: string): boolean {
  // 去掉“4.”“-”“•”等列表前缀，避免否定/建议规则只看句首而漏判。
  const trimmed = clause.trim().replace(/^\s*(?:\d{1,2}\s*[.、)）]|[-*•])\s*/, "");
  // 明确的否定/禁止不是主张（N-31）：
  // “不包装为主导”“避免说成主导”都属于如实说明边界。
  if (/^(?:不要|别|勿|不包装|不写成|不称|不夸大|避免|不得|不应|不能)/.test(trimmed)) return true;
  // 建议/标准/未来条件也不是“本人已主导”的主张；但“建议把协助改写成独立负责”
  // 仍然是在指导用户虚报，必须继续拒绝。
  if (/^(?:明确|建议|要求|需要|可以|应该|考虑|争取|补充|准备)/.test(trimmed)) {
    return !/(?:改写|包装|写成|说成|变成|当成|标成|称为).{0,12}(?:主导|独立负责)/.test(trimmed);
  }
  const stripped = trimmed.replace(
    // “非产品全流程主导”“不是本人独立负责”这类否定，允许否定词与“主导/负责”
    // 之间夹着修饰语；只跨越同一分句，避免把“未主导 A，后来主导 B”整段抹掉。
    /(?:非|不是|并非|没有|没|未|不曾|不能算|不算|谈不上)(?:本人|你|候选人)?的?[^，。；,;：]{0,12}?(?:独立的?)?(?:主导|独立负责|负责)/g,
    "",
  );
  return !/主导|独立负责/.test(stripped);
}

/**
 * 评估报告常用两列表格“JD 要求 | 你的情况”。要求列是 JD 引文，不是候选人主张；
 * 只保留候选人列再进入事实核对，避免把“熟练使用 Python”读成本人已掌握。
 */
function stripRequirementTableCells(text: string): string {
  return text.split("\n").map((line) => {
    if (!line.includes("|")) return line;
    const cells = line.split("|").map((cell) => cell.trim()).filter(Boolean);
    if (cells.length < 2) return line;
    if (!/(?:熟练|精通|熟悉|掌握|会使用|要求|负责|至少|年以上|experience|proficient)/i.test(cells[0])) return line;
    return cells.slice(1).join("；");
  }).join("\n");
}

function clauses(text: string): string[] {
  // Markdown 表格一行常把“JD 要求 | 候选人情况”并排放；按单元格切开后，
  // 要求列能被 restatesJd 识别，不会再被当成候选人能力主张。
  return text.split(/[，,。；;\n|]/).map((clause) => clause.trim()).filter(Boolean);
}

function normalizeClause(text: string): string {
  return text.replace(/[\s，,。；;：:、·\-—_/\\()（）\[\]【】"'“”‘’]/g, "").toLowerCase();
}
