import { companyNameKey } from "@/lib/company-name-key";

/**
 * Offer 的 otherBenefits 只应是一段简短的福利/入职说明。
 * 历史上模型把整段 JD 原文塞进这个字段（甚至把另一家公司的 JD 写进星澜的
 * Offer），导致最新报告被污染、start_date 丢失。这里做统一清洗和日期抽取。
 */

const JD_BODY_MARKERS = /(?:岗位职责|职位要求|任职要求|任职资格|工作职责|职位描述|更多相似职位|立即沟通|竞争力分析|查看详细分析|你的竞争力)/;
const MAX_BENEFITS_LENGTH = 500;

export function sanitizeOfferBenefits(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (text.length > MAX_BENEFITS_LENGTH || JD_BODY_MARKERS.test(text)) return "";
  return text.slice(0, MAX_BENEFITS_LENGTH);
}

function pad(value: string): string {
  return value.padStart(2, "0");
}

function formatDate(year: string, month: string, day: string): string {
  const m = Number(month);
  const d = Number(day);
  if (!Number.isFinite(m) || m < 1 || m > 12) return "";
  if (!Number.isFinite(d) || d < 1 || d > 31) return "";
  return `${year}-${pad(String(m))}-${pad(String(d))}`;
}

/**
 * 只认“日期 + 入职/到岗/报到”的显式句式，避免把薪资、发布时间当入职日期。
 * 支持：2027-01-05 入职、2027/1/5 到岗、2027年1月5日入职、1月10日入职（需有年份）。
 */
export function extractStartDateFromOfferText(value: unknown): string {
  const text = String(value ?? "");
  if (!text) return "";
  const full = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*(?:入职|到岗|报到)/.exec(text);
  if (full) return formatDate(full[1], full[2], full[3]);
  const short = /(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(?:入职|到岗|报到)/.exec(text);
  if (short) {
    const year = /(20\d{2})/.exec(text)?.[1];
    if (!year) return "";
    return formatDate(year, short[1], short[2]);
  }
  return "";
}

function normalizeForKey(value: string): string {
  return value.toLowerCase().replace(/[\s\-—|·、,，;；:：()（）]/g, "");
}

/** 这段文本是否在说同一家公司/岗位；不匹配时不能用它覆盖已有 Offer 快照。 */
export function offerTextMatchesOffer(text: string, company: string, role: string): boolean {
  const content = normalizeForKey(String(text || ""));
  if (!content) return true;
  const companyKey = normalizeForKey(companyNameKey(String(company || "")));
  const roleKey = normalizeForKey(String(role || ""));
  const companyHit = companyKey.length >= 2 && content.includes(companyKey);
  const roleHit = roleKey.length >= 4 && content.includes(roleKey);
  if (!companyKey && !roleKey) return true;
  return companyHit || roleHit;
}
