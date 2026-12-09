import type { ProfileSkill } from "@/types";
import { stableContentHash } from "@/lib/agent/verified-action";
import { canonicalSkillName } from "@/lib/profile-skill-quality";

/**
 * 用户陈述的事实，是画像与定位的唯一来源。
 *
 * 规则：
 * - 每条事实必须绑定一段用户原话（sourceQuote），运行时按会话原文逐字核对；
 * - 技能等级只能从原话推导，模型给出的等级高于原话证据时直接拒绝；
 * - 同一 key 的新事实会让旧事实失效（更正/撤回），不重跑问卷。
 */

export const PROFILE_FACT_KINDS = [
  "skill",
  "education",
  "experience",
  "strength",
  "interest",
  "constraint",
  "achievement",
  "note",
] as const;

export type ProfileFactKind = (typeof PROFILE_FACT_KINDS)[number];

export const SKILL_LEVELS = ["none", "learning", "aware", "practiced", "proficient"] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];

const LEVEL_RANK: Record<SkillLevel, number> = { none: 0, learning: 1, aware: 2, practiced: 3, proficient: 4 };

export const SKILL_LEVEL_LABELS: Record<SkillLevel, string> = {
  none: "没学过",
  learning: "在学",
  aware: "了解/练习过",
  practiced: "独立做过/经常用",
  proficient: "熟练",
};

export interface ProfileFactInput {
  kind?: string;
  type?: string;
  category?: string;
  field?: string;
  key?: string;
  statement?: string;
  sourceQuote: string;
  sourceTurnId?: string;
  detail?: Record<string, unknown>;
  value?: unknown;
}

const KIND_ALIASES: Record<string, ProfileFactKind> = {
  skill: "skill", skills: "skill", tool: "skill", tools: "skill", 技能: "skill",
  education: "education", 学历: "education", 教育: "education",
  experience: "experience", work: "experience", job: "experience", 经历: "experience", 工作经历: "experience",
  strength: "strength", 优势: "strength",
  interest: "interest", 兴趣: "interest",
  constraint: "constraint", constraints: "constraint", 底线: "constraint", 约束: "constraint",
  achievement: "achievement", 成果: "achievement",
  basic: "note", basic_info: "note", career_status: "note", status: "note", note: "note", 基本信息: "note", 现状: "note",
};

export function inferFactKind(input: ProfileFactInput): ProfileFactKind {
  const raw = String(input.kind || input.type || input.category || input.field || "").trim().toLowerCase();
  return KIND_ALIASES[raw] || (PROFILE_FACT_KINDS.includes(raw as ProfileFactKind) ? raw as ProfileFactKind : "note");
}

export interface ProfileFactRecord {
  id: string;
  kind: ProfileFactKind;
  key: string;
  statement: string;
  sourceQuote: string;
  sourceTurnId: string;
  detail: Record<string, unknown>;
  level?: SkillLevel;
  scope?: "session" | "profile";
  status: "active" | "superseded";
  recordedAt: string;
  supersededBy?: string;
}

export interface PositioningFactTurn {
  itemId: string;
  content: string;
}

export type FactValidationResult =
  | { ok: true; fact: ProfileFactRecord }
  | { ok: false; error: string };

export function normalizeQuote(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201c\u201d「」『』]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clauseContaining(text: string, needle: string): string {
  const normalizedNeedle = normalizeQuote(needle).toLowerCase();
  const clauses = text.split(/[，,。；;！!？?\n]/).map((clause) => clause.trim()).filter(Boolean);
  const hit = clauses.find((clause) => normalizeQuote(clause).toLowerCase().includes(normalizedNeedle));
  return hit || text;
}

export function deriveSkillLevelFromQuote(quote: string, skillName: string): SkillLevel | null {
  const scope = clauseContaining(quote, skillName);
  const rules: Array<{ level: SkillLevel; pattern: RegExp }> = [
    { level: "proficient", pattern: /(熟练|精通|专家|非常熟|写得很熟)/ },
    { level: "practiced", pattern: /(独立做过|独立完成|自己做过|独立负责|每天用|每天写|日常用|经常用|长期用|一直用)/ },
    { level: "aware", pattern: /(了解|知道一点|\bdemo\b|演示|练习|尝试过|用过一两次|皮毛|学过但)/i },
    { level: "learning", pattern: /(在学|正在学|学习中|刚开始学|正在补|准备学)/ },
    { level: "none", pattern: /(没学过|没有学过|完全不会|零基础|没接触过|没做过|不会)/ },
  ];
  let best: SkillLevel | null = null;
  for (const rule of rules) {
    if (rule.pattern.test(scope)) {
      if (!best || LEVEL_RANK[rule.level] > LEVEL_RANK[best]) best = rule.level;
    }
  }
  return best;
}

export function normalizeSkillLevel(value: unknown): SkillLevel | null {
  const raw = String(value || "").trim().toLowerCase();
  if (SKILL_LEVELS.includes(raw as SkillLevel)) return raw as SkillLevel;
  const scoped = raw.split(/[：:，,。；;]/)[0].trim();
  if (/(没学过|没学|不会|零基础|没有经验|无经验)/.test(raw)) return "none";
  if (/(在学|学习中|正在学|刚开始学)/.test(raw)) return "learning";
  if (/(了解|知道一点|demo|练习|接触过|用过一点|皮毛|入门|会用|上手)/.test(raw)) return "aware";
  if (/(独立做过|独立完成|自己做过|经常用|每天用|每天写|日常用|实践过|熟悉|掌握)/.test(raw)) return "practiced";
  if (/(熟练|精通|专家)/.test(raw)) return "proficient";
  if (/(入门|基础)/.test(scoped)) return "aware";
  return null;
}

const CONSTRAINT_FIELD_ALIASES: Record<string, string> = {
  城市: "city", 地点: "city", 薪资: "salary_min", 薪资底线: "salary_min", 月薪: "salary_min", 最低薪资: "salary_min",
  薪资上限: "salary_max", 薪资周期: "salary_period", 全职: "employment_type", 雇佣形式: "employment_type",
  排除: "deal_breaker", 不可接受: "deal_breaker", 底线: "deal_breaker",
};

export function normalizeConstraintField(value: unknown): string {
  const raw = String(value || "").trim();
  return CONSTRAINT_FIELD_ALIASES[raw] || raw;
}

export function proficiencyForLevel(level: SkillLevel): number {
  return { none: 0, learning: 20, aware: 40, practiced: 70, proficient: 90 }[level];
}

function slug(value: string): string {
  return normalizeQuote(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

function factId(key: string, quote: string, turnId: string): string {
  const hash = stableContentHash([key, normalizeQuote(quote), turnId].join("\u0000")).replace(/^[^:]*:/, "");
  return `pf-${hash}`;
}

function findTurn(input: PositioningFactTurn[], quote: string, sourceTurnId?: string): PositioningFactTurn | null {
  const needle = normalizeQuote(quote);
  if (!needle) return null;
  const matches = input.filter((turn) => normalizeQuote(turn.content).includes(needle));
  if (sourceTurnId) return matches.find((turn) => turn.itemId === sourceTurnId) || matches.at(-1) || null;
  return matches.at(-1) || null;
}

function numberTokens(text: string): number[] {
  const values: number[] = [];
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*([kK千万])?/g)) {
    const amount = Number(match[1]);
    const unit = match[2];
    const multiplier = unit === "万" ? 10_000 : unit === "千" || /k/i.test(unit || "") ? 1_000 : 1;
    if (Number.isFinite(amount)) values.push(Math.round(amount * multiplier));
  }
  return values;
}

function hasNegation(clause: string): boolean {
  return /(不接受|不能接受|不考虑|不要|拒绝|排斥|坚决不去|不做|不投|排除)/.test(clause);
}

function hasExplicitEmploymentAssignment(clause: string, employment: string): boolean {
  const escaped = employment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:雇佣形式|用工形式|工作形式|合同形式)\\s*[=:：]\\s*${escaped}`).test(clause);
}

const CONSTRAINT_FIELDS = new Set([
  "city", "salary_min", "salary_max", "salary_period", "employment_type", "deal_breaker",
]);

function normalizeConstraintDetail(detail: Record<string, unknown>, quote: string): { detail: Record<string, unknown> } | { error: string } {
  const field = normalizeConstraintField(detail.field);
  if (!CONSTRAINT_FIELDS.has(field)) return { error: `不支持的约束字段：${field || "（空）"}` };
  const value = detail.value;
  if (value === undefined || value === null || String(value).trim() === "") return { error: "约束缺少 value" };
  const normalized: Record<string, unknown> = { ...detail, field };
  if (field === "city") {
    const city = String(value).trim();
    if (!normalizeQuote(quote).includes(city)) return { error: `原句中没有出现城市“${city}”，不能写入` };
    normalized.value = city;
  }
  if (field === "salary_min" || field === "salary_max") {
    // 模型常把数值写成 "14K"/"14000元"；只要原句里存在同一数值即可归一。
    const direct = Number(value);
    const parsed = Number.isFinite(direct) && direct > 0 ? direct : numberTokens(String(value))[0];
    const amount = Number(parsed);
    if (!Number.isFinite(amount) || amount <= 0) return { error: "薪资必须是正数" };
    if (!numberTokens(quote).includes(Math.round(amount))) return { error: `原句中没有出现薪资数值 ${amount}，不能写入` };
    const period = String(detail.period || "").trim()
      || (/年薪|每年|年包/.test(quote) && !/月薪|每月/.test(quote) ? "year" : /月薪|每月|月/.test(quote) || amount === Math.round(amount) ? "month" : "");
    if (period !== "month" && period !== "year") return { error: "薪资格式不明确，请补充是月薪还是年薪" };
    normalized.value = Math.round(amount);
    normalized.period = period;
    normalized.currency = String(detail.currency || "CNY");
  }
  if (field === "salary_period") {
    const period = String(value).trim();
    if (period !== "month" && period !== "year") return { error: "薪资周期只能是 month 或 year" };
    normalized.value = period;
  }
  if (field === "employment_type") {
    const employmentAliases: Record<string, string> = { full_time: "全职", part_time: "兼职", contract: "合同制", intern: "实习", internship: "实习" };
    const employment = employmentAliases[String(value).trim()] || String(value).trim();
    if (!normalizeQuote(quote).includes(employment)) return { error: `原句中没有出现“${employment}”，不能写入` };
    const clause = clauseContaining(quote, employment);
    if (!hasNegation(clause) && !hasExplicitEmploymentAssignment(clause, employment)
      && !hasExplicitEmploymentAssignment(quote, employment)
      && !/(必须|只接受|要求|希望)/.test(clause)
      // “底线：…全职”是整句范围的要求，不因为分句里只有“全职”就判不明。
      && !/(?:底线|硬性要求|只考虑)/.test(quote)) {
      return { error: `无法确认“${employment}”是要求还是否定，请补充原话` };
    }
    normalized.value = employment;
  }
  if (field === "deal_breaker") {
    const item = String(value).trim();
    const clause = clauseContaining(quote, item);
    if (!clause.includes(item)) return { error: `原句中没有出现排除项“${item}”` };
    if (!hasNegation(clause)) return { error: `“${item}”所在分句没有否定词，不能当作不可接受项` };
    normalized.value = item;
  }
  return { detail: normalized };
}

export function validateProfileFact(
  input: ProfileFactInput,
  turns: PositioningFactTurn[],
  now = new Date().toISOString(),
): FactValidationResult {
  let kind = inferFactKind(input);
  if (!PROFILE_FACT_KINDS.includes(kind)) return { ok: false, error: `不支持的事实类型：${kind || "（空）"}` };
  const sourceQuote = String(input.sourceQuote || "").trim();
  if (!sourceQuote) return { ok: false, error: "缺少用户原话 sourceQuote" };
  if (sourceQuote.length > 400) return { ok: false, error: "sourceQuote 过长，请只截取相关分句" };
  const turn = findTurn(turns, sourceQuote, input.sourceTurnId);
  if (!turn) return { ok: false, error: "来源原句不在当前会话的用户发言中，不能写入" };
  const valueRecord = input.value && typeof input.value === "object" && !Array.isArray(input.value)
    ? input.value as Record<string, unknown> : {};
  // 模型常把 name/level/company 放在事实顶层；按“顶层 < value < detail”合并，避免因形状差异整批失败。
  const knownKeys = ["name", "level", "company", "title", "start", "end", "startDate", "endDate",
    "degree", "school", "major", "field", "value", "description"];
  const topLevel = Object.fromEntries(Object.entries(input as unknown as Record<string, unknown>)
    .filter(([key, value]) => knownKeys.includes(key) && value !== undefined));
  const detail: Record<string, unknown> = {
    ...topLevel,
    ...valueRecord,
    ...(input.detail && typeof input.detail === "object" && !Array.isArray(input.detail)
      ? input.detail as Record<string, unknown> : {}),
  };
  if (detail.startDate && !detail.start) detail.start = detail.startDate;
  if (detail.endDate && !detail.end) detail.end = detail.endDate;
  let key = String(input.key || "").trim();
  let level: SkillLevel | undefined;
  let statement = String(input.statement || "").trim();

  if (kind === "skill") {
    const name = String(detail.name || valueRecord.name || "").trim();
    if (!name) return { ok: false, error: "技能事实缺少 detail.name" };
    // “Excel（透视表/…）” 这类模型输出用括号前的核心名核对原句。
    const quoteName = name.split(/[（(：:]/)[0].trim() || name;
    const clause = clauseContaining(sourceQuote, quoteName);
    if (!clause.includes(quoteName) && !normalizeQuote(clause).toLowerCase().includes(quoteName.toLowerCase())) {
      return { ok: false, error: `原句中没有出现技能“${quoteName}”` };
    }
    const declared = normalizeSkillLevel(detail.level);
    if (!declared) return { ok: false, error: "技能等级必须是 none/learning/aware/practiced/proficient（或对应的中文熟练度）" };
    const allowed = deriveSkillLevelFromQuote(sourceQuote, name);
    if (!allowed) return { ok: false, error: `无法从原句判断“${name}”的熟练度，请让用户明确说会/不会/在学/了解/独立做过` };
    // 熟练度以用户原话为准：模型高报就下调，低报（如把 demo 写成在学）也按证据校正。
    level = allowed;
    if (level !== declared) {
      detail.declaredLevel = declared;
      detail.levelAdjusted = true;
    }
    const canonicalName = canonicalSkillName(quoteName);
    key = key || `skill:${canonicalName.toLowerCase()}`;
    statement = statement || `${canonicalName}：${SKILL_LEVEL_LABELS[level]}`;
    detail.name = canonicalName;
    detail.level = level;
    detail.levelLabel = SKILL_LEVEL_LABELS[level];
  } else if (kind === "constraint") {
    const field = normalizeConstraintField(detail.field);
    if (!CONSTRAINT_FIELDS.has(field)) {
      // 结构化不了的“约束”（如求职阶段、是否有简历）降级为 note，保留事实但不污染底线字段。
      kind = "note";
      statement = statement || String(input.value || sourceQuote).trim();
      key = key || `note:${slug(statement)}`;
    } else {
      const checked = normalizeConstraintDetail({ ...detail, field }, sourceQuote);
      if ("error" in checked) return { ok: false, error: checked.error };
      Object.assign(detail, checked.detail);
      key = key || (field === "deal_breaker" ? `constraint:deal_breaker:${slug(String(detail.value))}` : `constraint:${field}`);
      statement = statement || `${field === "deal_breaker" ? "排除" : field}：${String(detail.value)}`;
    }
  } else if (kind === "education") {
    const degree = String(detail.degree || "").trim()
      || (normalizeQuote(sourceQuote).match(/(博士|硕士|本科|大专|专科|高中|中专|MBA)/)?.[1] || "");
    if (!degree) return { ok: false, error: "教育事实缺少 detail.degree" };
    if (!normalizeQuote(sourceQuote).includes(degree)) return { ok: false, error: `原句中没有出现学历“${degree}”` };
    key = key || `education:${slug(degree)}`;
    statement = statement || [degree, detail.school, detail.major].filter(Boolean).join(" · ");
  } else if (kind === "experience") {
    const company = String(detail.company || "").trim();
    if (company) {
      if (!normalizeQuote(sourceQuote).includes(company)) return { ok: false, error: `原句中没有出现公司“${company}”` };
      key = key || `experience:${slug(company)}`;
      statement = statement || [company, detail.title, detail.start, detail.end].filter(Boolean).join(" · ");
    } else {
      const description = String(detail.description || input.value || statement || sourceQuote).trim();
      key = key || `experience:${slug(description)}`;
      statement = statement || description;
    }
  } else if (kind === "note") {
    statement = statement || String(input.value || sourceQuote).trim();
    key = key || `note:${slug(statement)}`;
  } else {
    statement = statement || String(input.value || sourceQuote).trim();
    if (!statement) return { ok: false, error: "请用一句完整的话描述这条事实" };
    key = key || `${kind}:${slug(statement)}`;
  }

  if (!key) return { ok: false, error: "无法生成事实 key" };
  return {
    ok: true,
    fact: {
      id: factId(key, sourceQuote, turn.itemId),
      kind,
      key,
      statement: statement.slice(0, 300),
      sourceQuote,
      sourceTurnId: turn.itemId,
      detail,
      ...(level ? { level } : {}),
      status: "active",
      recordedAt: now,
    },
  };
}

export function activeDraftFacts(facts: ProfileFactRecord[]): ProfileFactRecord[] {
  return facts.filter((fact) => fact.status === "active");
}

export function mergeDraftFacts(
  existing: ProfileFactRecord[],
  incoming: ProfileFactRecord[],
  retractKeys: string[] = [],
): ProfileFactRecord[] {
  const next = existing.map((fact) => ({ ...fact }));
  const supersede = (key: string, by: string) => {
    for (const fact of next) {
      if (fact.status === "active" && fact.key === key) {
        fact.status = "superseded";
        fact.supersededBy = by;
      }
    }
  };
  for (const key of retractKeys) supersede(key, "retracted");
  for (const fact of incoming) {
    supersede(fact.key, fact.id);
    next.push({ ...fact });
  }
  // 保留最近 200 条，避免会话状态无限增长；活跃事实始终保留。
  const active = next.filter((fact) => fact.status === "active");
  const superseded = next.filter((fact) => fact.status !== "active").slice(-Math.max(20, 200 - active.length));
  return [...active, ...superseded].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}

export function factToSkill(fact: ProfileFactRecord): ProfileSkill | null {
  if (fact.kind !== "skill" || !fact.level) return null;
  const name = String(fact.detail.name || "").trim();
  if (!name) return null;
  return {
    name,
    proficiency: proficiencyForLevel(fact.level),
    evidence: [fact.sourceQuote],
    source: "manual",
  };
}
