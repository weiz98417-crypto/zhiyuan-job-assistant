import type { ImageIntakeResult } from "@/lib/agent/image-intake";

/**
 * 截断 JD 截图处理：
 * - 识别“要求部分被截断/未展开”的信号，先让用户补全；
 * - 多张截图时判断是否同一份 JD（同名岗位/公司/续页），避免把两个岗位合成一份；
 * - 用户明确表示“按现有内容评估”时才允许继续。
 */

const TRUNCATION_MARKER_RE = /(?:查看更多|展开全部|展开更多|查看全部|全文|点击查看|滑动查看|下拉查看|收起)/;
const REQUIREMENT_HEADING_RE = /(?:任职要求|职位要求|岗位要求|任职资格|任职条件)/;
const DUTY_HEADING_RE = /(?:岗位职责|工作职责|职位描述|工作内容)/;
const TRAILING_ELLIPSIS_RE = /(?:…|\.{3,})\s*$/;
// 截图里的按钮/浮层文字会被 OCR 带进来；要求标题后面只剩这些字，等于没有要求正文。
const UI_NOISE_RE = /(?:立即沟通|继续沟通|查看全部|查看更多|展开更多|展开全部|收藏|分享|举报|投递简历|我要投递|立即投递|查看更多职位)/g;

function substantiveTail(text: string): string {
  return text.replace(UI_NOISE_RE, "").replace(/[\s\-—|·、,，;；:：]+/g, "").trim();
}
const INSIST_RE = /(?:按现有|按现在|就按|不补了|不用补|无需补全|先按|直接按|先评估|直接评估|就这样评估|信息不全也|不完整也|截断也)/;

export interface JdTruncationResult {
  truncated: boolean;
  missingSections: string[];
  reasons: string[];
}

/** 判断 JD 文本是否明显被截断（要求部分未展开、结尾停在句中断点）。 */
export function detectJdTruncation(text: string): JdTruncationResult {
  const value = String(text || "").replace(/\r/g, "").trim();
  const reasons: string[] = [];
  const missingSections: string[] = [];
  if (!value) return { truncated: false, missingSections, reasons };

  const marker = TRUNCATION_MARKER_RE.exec(value);
  if (marker) reasons.push(`页面出现“${marker[0]}”`);

  const headings = [...value.matchAll(/(?:任职要求|职位要求|岗位要求|任职资格|任职条件)/g)];
  if (headings.length) {
    const last = headings[headings.length - 1]!;
    const tail = value.slice((last.index || 0) + last[0].length).trim();
    // “查看更多”出现在要求标题之后，说明正是这一段被折叠/截断。
    const markerAfterHeading = Boolean(marker && marker.index !== undefined && marker.index >= (last.index || 0));
    // 要求标题后没有正文，或结尾停在省略号/未完成的列表符号，视为该部分不完整；
    // 正常以“。”结尾的短要求不算截断。
    const substantive = substantiveTail(tail);
    if (!substantive || substantive.length < 10 || markerAfterHeading || TRAILING_ELLIPSIS_RE.test(tail) || /[，、：:,]$/.test(tail)) {
      missingSections.push(`${last[0]}的后续内容`);
      reasons.push(`${last[0]}部分正文为空或结尾被截断`);
    }
  } else if (DUTY_HEADING_RE.test(value)) {
    missingSections.push("任职要求");
    reasons.push("只有岗位职责，没有任职要求");
  }

  const lines = value.split("\n").map((line) => line.trim()).filter(Boolean);
  const lastLine = lines[lines.length - 1] || "";
  if (TRAILING_ELLIPSIS_RE.test(lastLine) && !marker) reasons.push("最后一行以省略号结束");

  return { truncated: reasons.length > 0, missingSections: [...new Set(missingSections)], reasons };
}

export function userInsistsIncompleteEvaluation(text: string): boolean {
  return INSIST_RE.test(String(text || ""));
}

export interface JdImageGroup {
  company: string;
  role: string;
  images: number[];
}

export interface JdImageGrouping {
  /** true=同一岗位；false=明显是不同岗位；null=证据不足。 */
  sameJd: boolean | null;
  groups: JdImageGroup[];
  reason: string;
}

type PerImage = NonNullable<ImageIntakeResult["perImage"]>[number];

/** 只看单张图的标题/公司线索：优先 structured.company/role，其次首行标题。 */
function imageIdentity(image: PerImage): { company: string; role: string } {
  const company = String(image.company || "").trim();
  const role = String(image.role || "").trim();
  if (company || role) return { company, role };
  const firstLine = String(image.textTail || "").split("\n").map((line) => line.trim()).find(Boolean) || "";
  const title = firstLine.match(/^(.{2,30}?)\s*(?:\d+\s*[-–]\s*\d+\s*[kK]|·|\|)/)?.[1] || "";
  return { company: "", role: title.trim() };
}

function canonicalCompany(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/有限责任公司|股份有限公司|有限公司|网络技术|信息技术|科技|集团|股份|公司/g, "")
    .replace(/字跳/g, "字节跳动")
    .replace(/\s+/g, "");
}

function companiesCompatible(left: string, right: string): boolean {
  const a = canonicalCompany(left);
  const b = canonicalCompany(right);
  if (!a || !b) return true;
  return a.includes(b) || b.includes(a);
}

function canonicalRole(value: string): string {
  return String(value || "").toLowerCase().replace(/\s+/g, "");
}

function continuationSignal(previous?: PerImage, next?: PerImage): boolean {
  if (!previous || !next) return false;
  const prevTail = String(previous.textTail || "").slice(-120);
  const nextHead = String(next.textHead || "").slice(0, 120);
  if (!prevTail || !nextHead) return false;
  // 上一张停在“职责/要求”标题或半句，下一张从“任职要求/岗位职责”继续。
  const prevOpen = REQUIREMENT_HEADING_RE.test(prevTail) || DUTY_HEADING_RE.test(prevTail) || /[：:，,、]$/.test(prevTail.trim());
  const nextContinues = REQUIREMENT_HEADING_RE.test(nextHead) || DUTY_HEADING_RE.test(nextHead);
  return prevOpen && nextContinues;
}

/** 多张 JD 截图是否属于同一个岗位。 */
export function detectJdImageGrouping(perImage: PerImage[] | undefined): JdImageGrouping {
  const jdImages = (perImage || []).filter((image) => image.documentType === "jd");
  if (jdImages.length < 2) return { sameJd: null, groups: [], reason: "单张 JD 截图" };

  // 续页信号最强：上一张停在“职位要求”，下一张从“职位要求”开始。
  if (continuationSignal(jdImages[0], jdImages[1])) {
    return { sameJd: true, groups: [], reason: "截图内容连续，属于同一份 JD" };
  }
  const identities = jdImages.map((image) => ({ image, identity: imageIdentity(image) }));
  const roles = [...new Set(identities.map((item) => canonicalRole(item.identity.role)).filter(Boolean))];
  const companies = identities.map((item) => item.identity.company).filter(Boolean);
  const companiesMatch = companies.every((company) => companiesCompatible(company, companies[0]));
  // 同一岗位在不同截图里可能写公司全称/品牌名（如 字节跳动 vs 北京字跳网络技术有限公司），先按岗位名比较。
  if (roles.length === 1 && companiesMatch) {
    return {
      sameJd: true,
      groups: [{ company: companies[0] || "", role: identities[0]?.identity.role || "", images: jdImages.map((image) => image.index + 1) }],
      reason: "截图里的公司/岗位一致，属于同一份 JD",
    };
  }
  if (roles.length > 1 || (companies.length >= 2 && !companiesMatch)) {
    const groups: JdImageGroup[] = identities.map(({ image, identity }) => ({
      company: identity.company,
      role: identity.role,
      images: [image.index + 1],
    }));
    return {
      sameJd: false,
      groups,
      reason: `识别到不同的岗位：${groups.map((group) => [group.company, group.role].filter(Boolean).join(" · ")).join("；")}`,
    };
  }
  return { sameJd: null, groups: [], reason: "无法确认多张截图是否属于同一岗位" };
}

export function jdCompletenessQuestion(result: JdTruncationResult): string {
  const missing = result.missingSections.length ? `缺少：${result.missingSections.join("、")}。` : "";
  return `这份 JD 截图不完整${missing ? `（${missing}）` : ""}，先补全再评估更准确。请补发剩余截图或把缺的部分粘贴过来；如果你现在就要按现有内容评估，回我“按现有内容评估”。`;
}

export function differentJdQuestion(grouping: JdImageGrouping): string {
  const listed = grouping.groups
    .filter((group) => group.company || group.role)
    .map((group, index) => `${index + 1}. ${[group.company, group.role].filter(Boolean).join(" · ")}（第 ${group.images.join("、")} 张）`)
    .join("；");
  return `这两张截图看起来不是同一个岗位：${listed || grouping.reason}。你要先评估哪一个？另一张要单独评估，还是先不动？`;
}
