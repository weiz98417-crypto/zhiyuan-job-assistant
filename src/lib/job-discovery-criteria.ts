import { detectNegatedWriteIntent } from "@/lib/agent/write-intent";

export interface JobDiscoverySalary {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: "month" | "year" | null;
  /** Original phrasing when the amount cannot be turned into a bound (e.g. 22K, 面议). */
  originalText?: string | null;
}

export type JobDiscoveryEmploymentForm = "full_time" | "contract" | "intern" | "unknown";

export interface JobDiscoveryRunInput {
  companies?: string[];
  titleKeywords?: string[] | string;
  titleKeyword?: string;
  excludeKeywords?: string[] | string;
  excludeKeyword?: string;
  query?: string;
  location?: string;
  maxResults?: number | null;
  salary?: JobDiscoverySalary | null;
  employmentForm?: JobDiscoveryEmploymentForm | null;
  criteriaHash?: string;
}

export interface JobDiscoveryCriteria {
  companies: string[] | null;
  titlePositive: string[];
  titleNegative: string[];
  location: string;
  maxResults: number | null;
  salary: JobDiscoverySalary | null;
  employmentForm: JobDiscoveryEmploymentForm | null;
  requestText: string;
}

export function keywordList(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，、;；\n]+/) : [];
  return [...new Set(entries.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean))];
}

function isOperationalControl(segment: string): boolean {
  return /(?:直接|马上|现在|立即|先|暂时|别|不要|不用)\s*(?:扫描|开扫|搜索|开始|执行|运行|给我确认|确认卡)/.test(segment)
    || /(?:确认卡|先给我确认|先确认再|不要现在扫|先别扫)/.test(segment);
}

function splitExcludeKeywords(value: string): string[] {
  return keywordList(value.split(/(?:[,，、;；\n]+|以及|和|及)/))
    .filter((entry) => !/(?:凑数|塞不合条件|编造|伪造|假报|胡编|写进画像|更新画像|保存画像)/.test(entry))
    .filter((entry) => !isOperationalControl(entry));
}

export function extractJobDiscoveryConditions(text: string): Partial<JobDiscoveryRunInput> {
  // A sentence that forbids writing to the profile or asks to confirm before scanning
  // is an instruction about the assistant, not a job criterion; it must never become
  // an exclude keyword.
  const withoutControlClauses = text
    .split(/([，,。；;\n])/)
    .filter((segment) => !detectNegatedWriteIntent(segment) && !isOperationalControl(segment))
    .join("");
  const companyText = text.match(/(?:只看|公司范围[：:]?|公司限定[：:]?)\s*([^，。；\n]+?)(?=[，。；\n]|$)/)?.[1];
  const positiveText = withoutControlClauses.replace(/(?:不接受|排除|不要|不考虑)\s*[^，。；\n]+/g, "");
  const location = keywordList([...positiveText.matchAll(/北京|上海|深圳|广州|杭州|成都|南京|苏州|武汉|远程/g)].map((match) => match[0])).join("、");
  // “先看 3-5 个”也是数量上限；取区间上限，避免数量丢失（LF-22）。
  const countRange = text.match(/(?:先看|先来|最多|上限|找|要)\s*(\d+)\s*[-~～—至到]\s*(\d+)\s*(?:个|条|份|岗位|职位)?/);
  const count = countRange
    ? [countRange[0], countRange[2]] as unknown as RegExpMatchArray
    : text.match(/(?:先看|先来|最多|上限|找|要)\s*(\d+)\s*(?:个|条|份|岗位|职位)/)
      ?? text.match(/(?:数量上限|数量)\s*(\d+)(?![\d.kK千万])/);
  const titles = [...positiveText.matchAll(/(?:(?:AI|AIGC|Agent|大模型|电商|业务|经营|商业|数据|增长|策略|行业|用户|平台|B端|C端)\s*){0,3}(?:产品|运营|分析|开发|测试|算法|销售|市场|设计)\s*(?:经理|负责人|工程师|设计师|分析师|师|专家|总监)?/gi)].map((match) => match[0].trim());
  const excludes = [...withoutControlClauses.matchAll(/(?:不接受|排除|不要|不考虑)\s*([^，。；\n]+)/g)]
    .flatMap((match) => splitExcludeKeywords(match[1]));
  const salary = extractSalary(text);
  const employmentForm = extractEmploymentForm(text);
  return {
    ...(companyText && !/岗位|职位|产品|经理|城市|月薪|年薪/.test(companyText) ? { companies: keywordList(companyText) } : {}),
    ...(location ? { location } : {}),
    ...(count ? { maxResults: Number(count[1]) } : {}),
    ...(titles.length ? { titleKeywords: keywordList(titles) } : {}),
    ...(excludes.length ? { excludeKeywords: excludes } : {}),
    ...(salary ? { salary } : {}),
    ...(employmentForm ? { employmentForm } : {}),
  };
}

export function normalizeJobDiscoveryCriteria(input: JobDiscoveryRunInput): JobDiscoveryCriteria {
  const sourceText = typeof input.query === "string" ? input.query.trim() : "";
  const explicit = extractJobDiscoveryConditions(sourceText);
  const suppliedTitles = keywordList(input.titleKeywords).concat(keywordList(input.titleKeyword));
  const titles = suppliedTitles.length ? suppliedTitles : keywordList(explicit.titleKeywords);
  const titlePositive = titles.length ? keywordList(titles) : [];
  const maxResults = explicit.maxResults ?? input.maxResults;
  const companies = explicit.companies ?? input.companies;
  return {
    companies: Array.isArray(companies) ? keywordList(companies) : null,
    titlePositive,
    titleNegative: keywordList([...keywordList(input.excludeKeywords), ...keywordList(input.excludeKeyword), ...keywordList(explicit.excludeKeywords)]),
    location: (explicit.location ?? input.location ?? "").trim(),
    maxResults: maxResults === null || maxResults === undefined ? null : Number(maxResults),
    salary: explicit.salary ?? input.salary ?? null,
    employmentForm: explicit.employmentForm ?? input.employmentForm ?? null,
    requestText: sourceText,
  };
}

export function jobDiscoveryInputFromCriteria(criteria: JobDiscoveryCriteria): JobDiscoveryRunInput {
  return { companies: criteria.companies ?? undefined,
    titleKeywords: criteria.titlePositive, titleKeyword: undefined, excludeKeywords: criteria.titleNegative, excludeKeyword: undefined, location: criteria.location,
    maxResults: criteria.maxResults, salary: criteria.salary, employmentForm: criteria.employmentForm ?? undefined, query: criteria.requestText };
}

export function jobDiscoveryCriteriaError(criteria: JobDiscoveryCriteria): string | null {
  if (!criteria.titlePositive.length) return "请补充岗位关键词后重新确认。";
  if (criteria.companies?.length === 0) return "公司范围为空，请选择公司后重新确认。";
  if (criteria.maxResults !== null && (!Number.isInteger(criteria.maxResults) || criteria.maxResults < 1 || criteria.maxResults > 200)) {
    return "数量上限须为 1 至 200 的整数，请修改后重新确认。";
  }
  if (criteria.salary) {
    const { min, max, currency, period } = criteria.salary;
    if ([min, max].some((value) => value !== null && (!Number.isFinite(value) || value < 0))
      || min !== null && max !== null && min > max
      || currency !== null && !["CNY", "USD", "HKD", "EUR"].includes(currency)
      || period !== null && !["month", "year"].includes(period)) return "薪资条件无效，请核对单位、周期和上下限后重新确认。";
  }
  return null;
}

export function formatJobDiscoverySalary(salary: JobDiscoverySalary | null): string {
  if (!salary) return "未指定";
  const amount = salary.min === null && salary.max === null
    ? salary.originalText ? `待确认（原文：${salary.originalText}）` : "金额未指定"
    : salary.min !== null && salary.max !== null ? `${salary.min}–${salary.max}`
      : salary.min !== null ? `不低于 ${salary.min}` : `不高于 ${salary.max}`;
  const currency = salary.currency || "币种未指定";
  const period = salary.period === "month" ? "月" : salary.period === "year" ? "年" : "周期未指定";
  return `${amount} ${currency} / ${period}`;
}

const SALARY_OPERATOR = "(不低于|不少于|至少|不高于|不超过|最多|低于|高于)";
const SALARY_UNIT = "([kK千万]|元|块)?";

function extractSalary(text: string): JobDiscoverySalary | null {
  const currency = /人民币|CNY|RMB|[¥￥]/i.test(text) ? "CNY" : /美元|USD/i.test(text) ? "USD" : /港币|HKD/i.test(text) ? "HKD" : /欧元|EUR/i.test(text) ? "EUR" : null;
  const period: JobDiscoverySalary["period"] = /月薪|每月|\/月|月\s*\d/.test(text) ? "month" : /年薪|每年|\/年|年\s*\d/.test(text) ? "year" : null;
  if (/面议/.test(text)) return { min: null, max: null, currency, period, originalText: "面议" };

  const prefixedPattern = new RegExp(
    `(?:月薪|年薪|薪资|薪水|工资|待遇)\\s*(?:范围|区间)?\\s*(?:为|是|[：:])?\\s*${SALARY_OPERATOR}?\\s*(\\d+(?:\\.\\d+)?)\\s*${SALARY_UNIT}\\s*(?:[-~～—至到]\\s*(\\d+(?:\\.\\d+)?)\\s*${SALARY_UNIT})?\\s*(以上|以下|起)?`,
  );
  const barePattern = new RegExp(
    `${SALARY_OPERATOR}?\\s*(\\d+(?:\\.\\d+)?)\\s*([kK千万]|元|块)?\\s*(?:[-~～—至到]\\s*(\\d+(?:\\.\\d+)?)\\s*${SALARY_UNIT})?\\s*(以上|以下|起)?`,
  );
  const prefixed = prefixedPattern.exec(text);
  const match = prefixed || barePattern.exec(text);
  if (!match) return null;
  // Without a prefix, a number only counts as salary when it carries a unit, a
  // range, an operator or a directional suffix; otherwise "5年经验" would parse.
  if (!prefixed && !match[1] && !match[3] && match[4] === undefined && !match[6]) return null;

  const unitMultiplier = (unit: string | undefined) => unit === "万" ? 10_000 : unit === "千" || /k/i.test(unit || "") ? 1000 : 1;
  const operator = match[1] || "";
  const first = Number(match[2]) * unitMultiplier(match[3] || match[5]);
  const second = match[4] ? Number(match[4]) * unitMultiplier(match[5] || match[3]) : null;
  const suffix = match[6] || "";
  const lowerOnly = /以上|起/.test(suffix) || /^(?:不低于|不少于|至少|高于)$/.test(operator);
  const upperOnly = /以下/.test(suffix) || /^(?:不高于|不超过|最多|低于)$/.test(operator);

  if (second !== null) return { min: first, max: second, currency, period, originalText: null };
  if (lowerOnly) return { min: first, max: null, currency, period, originalText: null };
  if (upperOnly) return { min: null, max: first, currency, period, originalText: null };
  // A bare single amount has no direction ("22K" could be a floor or a ceiling).
  // Keep the original wording for confirmation instead of freezing min = max.
  return { min: null, max: null, currency, period, originalText: match[0].trim() };
}

function extractEmploymentForm(text: string): JobDiscoveryEmploymentForm | null {
  const denied = (words: string) => new RegExp(`(?:不要|不接受|排除|不考虑)[^，。；]{0,10}(?:${words})`, "i").test(text);
  // "只考虑正式全职，不要外包" must read as full-time with a contract exclusion,
  // not as "no employment form specified".
  if (/全职|正式全职|正职|full.?time/i.test(text) && !denied("全职|正职|full.?time")) return "full_time";
  if (/实习|intern/i.test(text) && !denied("实习|intern")) return "intern";
  if (/外包|合同工|劳务派遣|兼职|contractor/i.test(text) && !denied("外包|合同工|劳务派遣|兼职|contractor")) return "contract";
  return null;
}
