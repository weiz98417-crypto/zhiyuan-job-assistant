import type { JDEvaluationResult } from "./jd-evaluation-service";

export const JD_FACTUALITY_INSTRUCTION = "Separate user statements, independently verified facts, inferences, examples, and unknowns. The selected CV is the source for personal history; background memory cannot replace it. Unrecorded education or skills do not prove real-world absence. Do not promote learning or explicit inability into proficiency, assistance into ownership, or team outcomes into personal leadership. Preserve all known fields consistently. An already mentioned skill is present; any gap must name the specific missing depth or evidence. Never invent precise market statistics outside the server-sourced salary block. Label examples as examples and recommendations as recommendations, without inventing achievements.";

type EvidenceCheckedReport = Pick<JDEvaluationResult, "blocks" | "skillGaps" | "differentiationTips" | "levelMatch" | "keywordCoverage">;

export class JDEvaluationFactualityError extends Error {
  constructor(errors: string[]) {
    super(`JD 报告事实核对失败：${errors.join("；")}`);
    this.name = "JDEvaluationFactualityError";
  }
}

export async function completeEvidenceBoundEvaluation<Report extends EvidenceCheckedReport>(
  complete: (feedback: string) => Promise<Report>, cvText?: string,
): Promise<Report> {
  let report = await complete("");
  let errors = findJDEvaluationContradictions(report, cvText);
  if (errors.length) {
    report = await complete(`事实核对未通过，请依据同一份材料重新生成完整结果：\n${errors.join("\n")}`);
    errors = findJDEvaluationContradictions(report, cvText);
    if (errors.length) throw new JDEvaluationFactualityError(errors);
  }
  return report;
}

// 技能与掌握程度词之间允许空格/括号/顿号（"SQL（熟练，…）"、"熟练运用 SQL"），
// 但不允许句读逗号，避免相邻技能的熟练度串味。
const LEVEL_GAP = "[\\s（(、：:·\\-]{0,3}";

export function findJDEvaluationContradictions(report: EvidenceCheckedReport, cvText?: string): string[] {  const marketErrors = Object.entries(report.blocks).filter(([key]) => key !== "d").flatMap(([, content]) => clauses(content))
    .some((clause) => /市场|行业|market/i.test(clause) && /\d/.test(clause) && /中位|均值|平均|薪资|薪酬|median|salary|compensation/i.test(clause))
    ? ["市场数字须在 D 板块引用服务端核对的来源与口径，不能在其他板块生成无依据的市场统计。"] : [];
  if (cvText === undefined) return marketErrors;
  const sourceClauses = clauses(cvText).filter((clause) => !/朋友|同事|参考简历|示例|假设|third.party|example/i.test(clause));
  const source = sourceClauses.join("\n");
  const generated = [
    ...Object.values(report.blocks),
    ...(report.skillGaps || []).map((item) => `${item.skill} ${item.importance} ${item.substitution}`),
    ...(report.differentiationTips || []).map((item) => `${item.resumeWeakness} ${item.tip}`),
    report.levelMatch?.note || "",
  ].flatMap(clauses).filter((clause) => !/^(?:JD|岗位|职位|任职|该职位|该岗位|the role|job description).{0,15}(?:要求|需要|requires?)/i.test(clause))
    .filter((clause) => !/^(?:不代表|不等于|不能(?:据此)?(?:断言|认定)|(?:不要|不得|不应|不能)(?:把|将|写|称|说))/.test(clause));
  const terms = new Set(["SQL", "Python", "React", ...(source.match(/[A-Za-z][A-Za-z0-9+#.]{1,25}/g) || [])]);
  const errors = new Set<string>(marketErrors);
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mention = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i");
    const sourceLines = sourceClauses.filter((clause) => mention.test(clause));
    const sourceLine = sourceLines.at(-1) || "";
    const absence = new RegExp(`(?:没有|无|缺乏|缺少|不会|不具备|未掌握|尚未掌握|不掌握|没(?:有)?(?:任何|基本的?|相关的?|实际)?(?:经验|基础|学过|在学|接触过?|掌握|使用))\\s*(?:任何|基本的?|相关的?|使用)?\\s*${escaped}|${escaped}\\s*(?:技能|能力|经验|基础)?\\s*(?:缺失|缺乏|缺少|不会|未掌握|尚未掌握|不具备|没有|没(?:有)?(?:任何|基本的?|相关的?|实际)?(?:经验|基础|学过|在学|接触过?|掌握|使用))|${escaped}[\\s：:，,（(·\\-]*(?:完全|基本|任何|实际|相关|相关地)?[\\s]*(?:没(?:有)?|不会|无|缺乏|缺少|未掌握|尚未掌握|不具备|不掌握)(?:任何|基本的?|相关的?|实际)?(?:经验|基础|学过|在学|接触过?|掌握|使用)?|\\b(?:lacks?|no|without|missing|cannot use|does not know)\\s+${escaped}\\b`, "i");
    const documentAbsence = new RegExp(`未(?:提及|体现|记载|提供|展示|出现).{0,6}${escaped}|${escaped}\\s*(?:技能|能力|经验)?\\s*未(?:提及|体现|记载|提供|出现)|${escaped}\\s*:\\s*(?:missing|absent)`, "i");
    const mastery = new RegExp(`(?:精通|熟练掌握|熟练使用|熟练运用|擅长|掌握|会使用|proficient in|expert in|skilled in|knows)${LEVEL_GAP}${escaped}|${escaped}${LEVEL_GAP}(?:技能|能力)?${LEVEL_GAP}(?:精通|熟练|娴熟|已掌握|proficient|expert)|(?:具备|拥有|丰富).{0,8}${escaped}.{0,8}(?:经验|能力)|${escaped}.{0,8}(?:经验丰富|开发经验|使用经验)`, "i");
    for (const clause of generated.filter((item) => mention.test(item))) {
      const explicitlyAbsent = absence.test(sourceLine);
      if ((absence.test(clause) && !explicitlyAbsent) || (documentAbsence.test(clause) && sourceLines.length > 0)) {
        errors.add(`${term}：材料未记载不等于本人没有；已记载的技能不得判为缺失，可指出具体深度证据不足。`);
      }
      const assertion = clause.replace(/(?:不|未|并非|尚未)(?:精通|熟练掌握|熟练使用|掌握)/g, "");
      if (mastery.test(assertion) && (!mastery.test(sourceLine) || explicitlyAbsent || /在学|学习|入门|learning|(?:不|未|并非|尚未)(?:精通|熟练掌握|掌握)/i.test(sourceLine))) {
        errors.add(`${term}：不得把未知、学习中或明确不会升级成掌握。`);
      }
    }
    const sourceAbsent = sourceLines.some((line) => absence.test(line));
    if (sourceLines.length && !sourceAbsent && report.keywordCoverage?.items.some((item) => item.keyword.toLowerCase() === term.toLowerCase()
      && /missing|absent|缺失|未提及|未记载/i.test(item.status))) errors.add(`${term}：关键词已经出现在指定简历中，不能标为缺失。`);
    if (sourceLines.length && !absence.test(sourceLine) && !/在学|学习|入门|learning/i.test(sourceLine)
      && report.skillGaps?.some((gap) => gap.skill.toLowerCase() === term.toLowerCase()
        && !/深度|复杂|熟练|优化|项目|实战|进阶|advanced|depth|complex/i.test(gap.substitution))) {
      errors.add(`${term}：已记载的技能不能笼统列为缺口，请说明具体深度证据不足。`);
    }
  }
  for (const clause of generated) {
    if (/没有硕博|无硕博|没有硕士|没有博士|无硕士|无博士|不具备.{0,4}(?:硕士|博士)|no (?:master|doctor|phd)/i.test(clause)
      && !sourceClauses.some((item) => /没有硕博|无硕博|没有硕士|没有博士|无硕士|无博士|no (?:master|doctor|phd)/i.test(item))) {
      errors.add("学历：未提供其他学历不等于现实不存在。请写材料未记载。 ");
    }
    if (/本科|专科|硕士|博士|高中|中专|bachelor|master|phd/i.test(source)
      && /学历(?:层次|信息|背景)?[^。]{0,5}(?:未提供|未知|不详)|未提供[^。]{0,5}学历/.test(clause)) {
      errors.add("学历：指定简历已提供学历层次，不得在同一报告中再称未提供。 ");
    }
    for (const degree of ["本科", "专科", "硕士", "博士", "高中", "中专"]) {
      if (new RegExp(`(?:你|候选人|本人|学历).{0,8}(?:是|为|拥有|具备|：|:)?\\s*${degree}|${degree}(?:毕业|学历|学位)`).test(clause)
        && !/未提供|未记载|未确认|待核对|不足|不确定|没有|不具备|要求|需要/.test(clause)
        && !source.includes(degree)) errors.add(`学历：${degree}没有本人材料支持。`);
    }
    const assertedLeadership = source.replace(/(?:没(?:有)?|未|不曾|并非|不是)(?:独立)?(?:主导|负责)(?:过)?/g, "");
    if (/协助|配合|参与/.test(source) && !/主导|独立负责/.test(assertedLeadership)
      && /主导|独立负责/.test(clause) && !/不要|不得|不应|不能|不等于|不代表|不足|未确认|待核对|未提供|未记载|不确定/.test(clause)) {
      errors.add("贡献：协助或团队成果不能改写为本人主导、独立负责。 ");
    }
  }
  return [...errors];
}

function clauses(text: string): string[] {
  return text.split(/[，,。；;\n]/).map((clause) => clause.trim()).filter(Boolean);
}
