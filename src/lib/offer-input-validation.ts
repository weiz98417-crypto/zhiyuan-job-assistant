import { ApplicationInputError } from "@/lib/application-validation";

const ALLOWED_FIELDS = new Set([
  "company", "role", "monthly_salary", "months_per_year", "annual_bonus", "annual_bonus_unit",
  "annual_bonus_included_in_salary", "social_insurance_base_type", "social_insurance_base_k",
  "has_social_insurance", "housing_fund_rate", "options", "probation_months", "start_date",
  "other_benefits", "location", "level", "employment_form", "employer_name", "contract_months",
  "overtime_policy", "bonus_guarantee", "equity_type", "equity_vesting", "commute_minutes",
  "city_cost_level", "job_nature", "benefits", "benefits_json", "application_id",
]);

const ENUMS = {
  annual_bonus_unit: ["months", "cny", "unknown"],
  social_insurance_base_type: ["full_salary", "minimum_base", "unknown"],
  employment_form: ["direct_hire", "dispatch", "outsourcing", "intern", "contractor", "unknown"],
  overtime_policy: ["none", "occasional", "common", "intense", "unknown"],
  bonus_guarantee: ["guaranteed", "partial", "uncertain", "none", "unknown"],
  city_cost_level: ["low", "medium", "high", "very_high", "unknown"],
} as const;

type NumberRule = { min: number; max: number; integer?: boolean; nullable?: boolean; required?: boolean };

const NUMBER_RULES: Record<string, NumberRule> = {
  monthly_salary: { min: 0.0001, max: 1_000_000 },
  months_per_year: { min: 1, max: 24, integer: true },
  annual_bonus: { min: 0, max: 1_000_000, nullable: true },
  social_insurance_base_k: { min: 0, max: 1_000_000, nullable: true },
  housing_fund_rate: { min: 0, max: 100, nullable: true },
  probation_months: { min: 0, max: 24, integer: true, nullable: true },
  contract_months: { min: 1, max: 120, integer: true, nullable: true },
  commute_minutes: { min: 0, max: 1440, integer: true, nullable: true },
  application_id: { min: 1, max: Number.MAX_SAFE_INTEGER, integer: true, nullable: true },
};

const STRING_FIELDS = [
  "options", "start_date", "other_benefits", "location", "level", "employer_name",
  "equity_type", "equity_vesting", "job_nature",
] as const;

function validateNumber(value: unknown, field: string, rule: NumberRule) {
  if (value === null && rule.nullable) return;
  if (value === undefined) {
    if (rule.required) throw new ApplicationInputError(`${field} 是必填项`);
    return;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < rule.min || value > rule.max || (rule.integer && !Number.isInteger(value))) {
    throw new ApplicationInputError(`${field} 必须是 ${rule.min}–${rule.max} 之间的${rule.integer ? "整数" : "数字"}`);
  }
}

function validateBenefits(value: unknown) {
  if (value === undefined || value === null) return;
  if (typeof value === "string") {
    try { JSON.parse(value); } catch { throw new ApplicationInputError("benefits_json 必须是合法 JSON"); }
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) throw new ApplicationInputError("benefits 必须是对象");
  const rate = (value as Record<string, unknown>).probationPayRate;
  if (rate !== undefined && rate !== null) validateNumber(rate, "benefits.probationPayRate", { min: 0, max: 100 });
}

export function validateOfferInput(input: unknown, options: { requireSalary?: boolean } = {}): asserts input is Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ApplicationInputError("Offer 请求体必须是对象");
  const body = input as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(key)) throw new ApplicationInputError(`未知 Offer 字段: ${key}`);
  }
  for (const field of ["company", "role"] as const) {
    if (typeof body[field] !== "string" || !body[field].trim()) throw new ApplicationInputError(`${field} 不能为空`);
  }
  for (const [field, rule] of Object.entries(NUMBER_RULES)) validateNumber(body[field], field, rule);
  if (options.requireSalary && body.monthly_salary === undefined) throw new ApplicationInputError("monthly_salary 是必填项");
  for (const [field, values] of Object.entries(ENUMS)) {
    const value = body[field];
    if (value !== undefined && value !== null && !(values as readonly string[]).includes(String(value))) {
      throw new ApplicationInputError(`${field} 取值无效`);
    }
  }
  for (const field of STRING_FIELDS) {
    const value = body[field];
    if (value !== undefined && value !== null && typeof value !== "string") throw new ApplicationInputError(`${field} 必须是字符串`);
  }
  if (body.start_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.start_date))) throw new ApplicationInputError("start_date 必须是 YYYY-MM-DD");
  for (const field of ["annual_bonus_included_in_salary", "has_social_insurance"] as const) {
    const value = body[field];
    if (value !== undefined && value !== null && typeof value !== "boolean") throw new ApplicationInputError(`${field} 必须是布尔值`);
  }
  if (body.annual_bonus_unit === "months" && typeof body.annual_bonus === "number" && body.annual_bonus > 24) {
    throw new ApplicationInputError("annual_bonus 在 months 单位下必须在 0–24 之间");
  }
  validateBenefits(body.benefits);
  validateBenefits(body.benefits_json);
}
