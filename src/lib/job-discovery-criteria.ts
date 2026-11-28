export interface JobDiscoverySalary {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: "month" | "year" | null;
  taxBasis?: "pre_tax" | "post_tax" | null;
}

export interface JobDiscoveryLocation {
  name: string;
  priority: "preferred" | "fallback" | "acceptable";
}

export interface JobDiscoveryEmployment {
  type: "full_time" | "part_time" | "internship" | "contract" | null;
  formal: boolean | null;
}

export interface JobDiscoveryRunInput {
  companies?: string[];
  titleKeywords?: string[] | string;
  titleKeyword?: string;
  excludeKeywords?: string[] | string;
  excludeKeyword?: string;
  query?: string;
  location?: string;
  locations?: JobDiscoveryLocation[];
  employment?: JobDiscoveryEmployment | null;
  operationConstraints?: string[];
  maxResults?: number | null;
  salary?: JobDiscoverySalary | null;
  criteriaHash?: string;
}

export interface JobDiscoveryCriteria {
  companies: string[] | null;
  titlePositive: string[];
  titleNegative: string[];
  location: string;
  locations?: JobDiscoveryLocation[];
  employment?: JobDiscoveryEmployment | null;
  operationConstraints?: string[];
  maxResults: number | null;
  salary: JobDiscoverySalary | null;
  requestText: string;
}

export function keywordList(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，、;；\n]+/) : [];
  return [...new Set(entries.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean))];
}

export function extractJobDiscoveryConditions(text: string): Partial<JobDiscoveryRunInput> {
  const companyText = text.match(/(?:只看|公司范围[：:]?|公司限定[：:]?)\s*([^，。；\n]+?)(?=[，。；\n]|$)/)?.[1];
  const positiveText = text.replace(/(?:不接受|排除|不要|不考虑)\s*[^，。；\n]+/g, "");
  const locations = extractLocations(positiveText);
  const location = locations.map(entry => entry.name).join("、");
  const count = text.match(/(?:最多|上限|找|要)\s*(\d+)\s*(?:个|条|份|岗位|职位)/)
    ?? text.match(/(?:数量上限|数量)\s*(\d+)(?![\d.kK千万])/);
  const titled = explicitRoleNames(positiveText);
  const titles = titled.length ? titled : [...positiveText.matchAll(/(?:AI|AIGC|Agent|大模型|数据|增长|商业|用户|平台|B端|C端)?\s*(?:产品|运营|开发|测试|算法|销售|市场|设计)\s*(?:经理|负责人|工程师|设计师)?/gi)].map((match) => match[0].trim());
  const excludes = normalizeExclusions([...text.matchAll(/(?:不接受|排除|不要|不考虑)\s*([^，。；\n]+)/g)]
    .flatMap((match) => keywordList(match[1])));
  const salary = extractSalary(text);
  const employment = extractEmployment(positiveText);
  const operationConstraints = extractOperationConstraints(text);
  return {
    ...(companyText && !/岗位|职位|产品|经理|城市|月薪|年薪/.test(companyText) ? { companies: keywordList(companyText) } : {}),
    ...(location ? { location, locations } : {}),
    ...(count ? { maxResults: Number(count[1]) } : {}),
    ...(titles.length ? { titleKeywords: keywordList(titles) } : {}),
    ...(excludes.length ? { excludeKeywords: excludes } : {}),
    ...(salary ? { salary } : {}),
    ...(employment ? { employment } : {}),
    ...(operationConstraints.length ? { operationConstraints } : {}),
  };
}

export function normalizeJobDiscoveryCriteria(input: JobDiscoveryRunInput): JobDiscoveryCriteria {
  const sourceText = typeof input.query === "string" ? input.query.trim() : "";
  const explicit = extractJobDiscoveryConditions(sourceText);
  const suppliedTitles = keywordList(input.titleKeywords).concat(keywordList(input.titleKeyword));
  const titles = explicitRoleNames(sourceText).length ? keywordList(explicit.titleKeywords) : suppliedTitles.length ? suppliedTitles : keywordList(explicit.titleKeywords);
  const titlePositive = titles.length ? keywordList(titles) : sourceText && !/[，。；！？\n]|确认开始岗位发现|换一批|改为/.test(sourceText) ? [sourceText] : [];
  const maxResults = explicit.maxResults ?? input.maxResults;
  const companies = explicit.companies ?? input.companies;
  return {
    companies: Array.isArray(companies) ? keywordList(companies) : null,
    titlePositive,
    titleNegative: normalizeExclusions([...keywordList(input.excludeKeywords), ...keywordList(input.excludeKeyword), ...keywordList(explicit.excludeKeywords)]),
    location: (explicit.location ?? input.location ?? "").trim(),
    locations: explicit.locations ?? input.locations ?? extractLocations(input.location || ""),
    employment: mergeEmployment(explicit.employment, input.employment ?? null),
    operationConstraints: keywordList([...(input.operationConstraints || []), ...(explicit.operationConstraints || [])]),
    maxResults: maxResults === null || maxResults === undefined ? null : Number(maxResults),
    salary: mergeSalary(explicit.salary, input.salary ?? null),
    requestText: sourceText,
  };
}

/** A one-field edit ("只改城市…其余不变") must not erase qualifiers it did not restate. */
function mergeEmployment(
  explicit: JobDiscoveryEmployment | null | undefined,
  prior: JobDiscoveryEmployment | null,
): JobDiscoveryEmployment | null {
  if (!explicit) return prior;
  const sameType = Boolean(explicit.type && prior?.type === explicit.type);
  return {
    type: explicit.type ?? prior?.type ?? null,
    formal: explicit.formal ?? (sameType ? prior?.formal ?? null : null),
  };
}

/** New salary bounds replace old ones; currency/period/tax basis fall back to the prior card. */
function mergeSalary(
  explicit: JobDiscoverySalary | null | undefined,
  prior: JobDiscoverySalary | null,
): JobDiscoverySalary | null {
  if (!explicit) return prior;
  return {
    min: explicit.min,
    max: explicit.max,
    currency: explicit.currency ?? prior?.currency ?? null,
    period: explicit.period ?? prior?.period ?? null,
    taxBasis: explicit.taxBasis ?? prior?.taxBasis ?? null,
  };
}

export function jobDiscoveryInputFromCriteria(criteria: JobDiscoveryCriteria): JobDiscoveryRunInput {
  return { companies: criteria.companies ?? undefined,
    titleKeywords: criteria.titlePositive, titleKeyword: undefined, excludeKeywords: criteria.titleNegative, excludeKeyword: undefined, location: criteria.location,
    locations: criteria.locations, employment: criteria.employment, operationConstraints: criteria.operationConstraints,
    maxResults: criteria.maxResults, salary: criteria.salary, query: criteria.requestText };
}

export function jobDiscoveryCriteriaError(criteria: JobDiscoveryCriteria): string | null {
  if (!criteria.titlePositive.length) return "请补充岗位关键词后重新确认。";
  if (criteria.companies?.length === 0) return "公司范围为空，请选择公司后重新确认。";
  if (criteria.maxResults !== null && (!Number.isInteger(criteria.maxResults) || criteria.maxResults < 1 || criteria.maxResults > 200)) {
    return "数量上限须为 1 至 200 的整数，请修改后重新确认。";
  }
  if (criteria.salary) {
    const { min, max, currency, period, taxBasis } = criteria.salary;
    if ([min, max].some((value) => value !== null && (!Number.isFinite(value) || value < 0))
      || min !== null && max !== null && min > max
      || currency !== null && !["CNY", "USD", "HKD", "EUR"].includes(currency)
      || period !== null && !["month", "year"].includes(period)
      || taxBasis != null && !["pre_tax", "post_tax"].includes(taxBasis)) return "薪资条件无效，请核对单位、周期和上下限后重新确认。";
  }
  return null;
}

export function formatJobDiscoverySalary(salary: JobDiscoverySalary | null): string {
  if (!salary) return "未指定";
  const bounds = salary.min !== null && salary.max !== null ? `${salary.min}–${salary.max}`
    : salary.min !== null ? `不低于 ${salary.min}` : salary.max !== null ? `不高于 ${salary.max}` : "金额未指定";
  const tax = salary.taxBasis === "pre_tax" ? "税前 " : salary.taxBasis === "post_tax" ? "税后 " : "";
  return `${tax}${bounds} ${salary.currency || "币种未指定"} / ${salary.period === "month" ? "月" : salary.period === "year" ? "年" : "周期未指定"}`;
}

export function normalizeExclusions(values: unknown): string[] {
  return keywordList(values).flatMap(value => value.split(/和|以及|及/)).map(value => value.replace(/(?:岗位|职位)$/, "").trim())
    .filter(value => value && !/投递|申请|保存|写入|画像|简历|操作限制|关键词|不是/.test(value))
    .filter((value, index, all) => all.indexOf(value) === index);
}

function explicitRoleNames(text: string): string[] {
  const roleText = text.match(/(?:岗位为|职位为|精确职位)\s*([^，。；;\n]+)/)?.[1]
    || [...text.matchAll(/(?:岗位[：:]|职位[：:])\s*([^，。；;\n]+)/g)].map(match => match[1])
      .find(value => /产品|运营|开发|测试|算法|销售|市场|设计|分析|经理|工程师|助理|总监/i.test(value));
  return roleText ? keywordList(roleText.split(/或|或者/)).map(role => role.replace(/(?:岗位|职位)$/, "").trim()).filter(Boolean) : [];
}

function extractLocations(text: string): JobDiscoveryLocation[] {
  const matches = [...text.matchAll(/北京|上海|深圳|广州|杭州|宁波|成都|南京|苏州|武汉|西安|重庆|天津|郑州|长沙|合肥|厦门|福州|青岛|济南|无锡|佛山|东莞|珠海|远程/g)];
  const locations = matches.map(match => {
    const tail = text.slice(match.index! + match[0].length, match.index! + match[0].length + 5);
    const priority: JobDiscoveryLocation["priority"] = /^\s*(?:优先|首选)/.test(tail) ? "preferred" : /^\s*(?:备选|备份|备用|次选)/.test(tail) ? "fallback" : "acceptable";
    return { name: match[0], priority };
  });
  return locations.filter((entry, index) => locations.findIndex(other => other.name === entry.name) === index);
}

function extractEmployment(text: string): JobDiscoveryEmployment | null {
  const type = /全职|full[ -]?time/i.test(text) ? "full_time" : /兼职|part[ -]?time/i.test(text) ? "part_time" : /实习/.test(text) ? "internship" : /合同工|contractor/i.test(text) ? "contract" : null;
  return type || /正式/.test(text) ? { type, formal: /正式/.test(text) ? true : null } : null;
}

function extractOperationConstraints(text: string): string[] {
  const clauses = text.split(/[，。；;\n]/).filter(clause => /不要|禁止|不允许|不可|不改|不更新|不保存|不开始|不执行|不动/.test(clause));
  return [...new Set(clauses.flatMap(clause => [
    ...(/投递|申请/.test(clause) ? ["禁止投递"] : []),
    ...(/(?:保存|写入|更新|改).{0,12}(?:长期)?画像|(?:长期)?画像.{0,8}(?:保存|写入|更新|不改)/.test(clause) ? ["禁止保存画像"] : []),
    ...(/(?:不要|不|禁止).{0,6}(?:开始|创建|启动|执行).{0,6}扫描/.test(clause) ? ["禁止开始扫描"] : []),
  ]))];
}

function extractSalary(text: string): JobDiscoverySalary | null {
  const match = text.match(/(?:月薪|年薪|薪资|薪水|工资)\s*(?:为|是|[：:])?\s*(不低于|不少于|至少|不高于|不超过|最多|低于|高于)?\s*(\d+(?:\.\d+)?)\s*([kK千万]|元)?\s*(?:[-~～—至到]\s*(\d+(?:\.\d+)?)\s*([kK千万]|元)?)?/);
  if (!match) return null;
  const multiplier = (unit: string | undefined) => unit === "万" ? 10_000 : unit === "千" || /k/i.test(unit || "") ? 1000 : 1;
  const first = Number(match[2]) * multiplier(match[3] || match[5]);
  const second = match[4] ? Number(match[4]) * multiplier(match[5] || match[3]) : null;
  const upperOnly = /^(?:不高于|不超过|最多|低于)$/.test(match[1] || "");
  const explicitCurrency = /美元|USD/i.test(text) ? "USD" : /港币|HKD/i.test(text) ? "HKD" : /欧元|EUR/i.test(text) ? "EUR" : /人民币|CNY|RMB|[¥￥]/i.test(text) || match[3] === "元" ? "CNY" : null;
  // 中文语境里 K/千 是人民币薪资缩写；"万" 未写币种仍保持未指定（既有契约）。
  const currency = explicitCurrency ?? (/^(?:k|千)$/i.test(match[3] || "") ? "CNY" : null);
  return { min: upperOnly ? null : first, max: second ?? (upperOnly ? first : /不低于|不少于|至少|高于/.test(match[1] || "") ? null : first),
    currency, period: /月薪|每月|\/月/.test(text) ? "month" : /年薪|每年|\/年/.test(text) ? "year" : null,
    taxBasis: /税前/.test(text) ? "pre_tax" : /税后/.test(text) ? "post_tax" : null };
}
