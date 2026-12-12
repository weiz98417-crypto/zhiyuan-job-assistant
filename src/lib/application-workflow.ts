import type { AppRow, ApplicationEventRow, JDRow, ReportRow } from "@/lib/server-data-types";
import { getDataRepositories, withApplicationTransaction, type DataRepositories } from "@/lib/data-repositories";
import { APPLICATION_STATUSES, normalizeApplicationStatus, recognizedApplicationStatus, type ApplicationStatus } from "@/lib/application-status";
import { reportDetailUrl, resolveReportDetailUrl } from "@/lib/report-links";
import { applicationInteger, ApplicationInputError } from "@/lib/application-validation";
import { assertAgentSourceRead } from "@/lib/server/agent-read-scope";
import { companyNameKey } from "@/lib/company-name-key";

export interface PipelineAction {
  id: string;
  label: string;
  status?: ApplicationStatus;
  intent: string;
}

export interface TrackApplicationInput {
  num?: number;
  company?: string;
  role?: string;
  score?: number;
  status?: string;
  date?: string;
  notes?: string;
  /** 已有记录默认追加备注；只有明确要求覆盖时传 true。 */
  replaceNotes?: boolean;
  reportNum?: number;
  jdId?: number;
  sourceUrl?: string;
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateApplicationStatusInput {
  id?: number;
  company?: string;
  role?: string;
  reportNum?: number;
  jdId?: number;
  /** 只追加备注时可省略：保持当前状态不变（N-40）。 */
  status?: string;
  note?: string;
  /** “加一条备注”语义：追加到现有备注而不是覆盖。 */
  appendNote?: string;
  /** 仅在明确要求覆盖时传 true；默认已有备注时 note 也按追加处理。 */
  replaceNote?: boolean;
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface ApplicationContextInput {
  offerIntent?: "negotiate" | "ask_hr";
  id?: number;
  company?: string;
  role?: string;
  reportNum?: number;
  jdId?: number;
}

export interface ApplicationContext {
  offerSources?: Array<{ offer: Record<string, unknown>; report?: Record<string, unknown> }>;
  application?: AppRow & {
    interviews?: Array<{ id: number; round: number; totalRounds?: number; date: string; contact?: string; location?: string; notes?: string }>;
    reminders?: Array<{ id: number; title: string; dueAt: string; status: string }>;
  };
  candidates?: AppRow[];
  events: ApplicationEventRow[];
  report?: ReportRow;
  jd?: JDRow;
  nextActions: PipelineAction[];
  ambiguous?: boolean;
  needsClarification?: boolean;
  message?: string;
}

export interface TrackApplicationResult {
  success: boolean;
  created: boolean;
  updated: boolean;
  data?: AppRow;
  event?: ApplicationEventRow;
  nextActions?: PipelineAction[];
  error?: string;
  errorCategory?: "need_user_input" | "permanent" | "transient";
}

export interface UpdateApplicationStatusResult {
  success: boolean;
  data?: AppRow;
  event?: ApplicationEventRow;
  candidates?: AppRow[];
  ambiguous?: boolean;
  nextActions?: PipelineAction[];
  error?: string;
  errorCategory?: "need_user_input" | "permanent" | "transient";
}

function sameIdentity(a?: AppRow, b?: AppRow): boolean {
  return Boolean(a?.id && b?.id && Number(a.id) === Number(b.id));
}

function clean(value?: string | null): string {
  return String(value || "").trim();
}

function appendNoteText(existing: string, incoming: string): string {
  const current = clean(existing);
  const next = clean(incoming);
  if (!next) return current;
  if (!current) return next;
  return current.includes(next) ? current : `${current}\n${next}`;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function reportPath(reportNum?: number): string {
  if (!reportNum) return "";
  return reportDetailUrl(reportNum);
}

function eventMetadata(input?: Record<string, unknown>): string {
  return JSON.stringify(input || {});
}

/** “星澜 / 数据分析师” 与 “星澜网络科技有限公司 / 电商数据分析师” 视为同一条投递。 */
function sameApplicationIdentity(row: Pick<AppRow, "company" | "role">, company: string, role: string): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, "");
  const aCompany = normalize(row.company);
  const bCompany = normalize(company);
  const aRole = normalize(row.role);
  const bRole = normalize(role);
  // 公司名必须是前缀关系（“星澜” ⊂ “星澜网络科技有限公司”）；
  // 仅“包含”会把 “Identity” 和 “Concurrent identity” 误判成同一家。
  const companyMatch = Boolean(aCompany && bCompany) && (aCompany.startsWith(bCompany) || bCompany.startsWith(aCompany));
  const roleMatch = Boolean(aRole && bRole) && (aRole.includes(bRole) || bRole.includes(aRole));
  return companyMatch && roleMatch;
}

function askAmbiguousOrPick(candidates: AppRow[]): AppRow | "ambiguous" | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  return "ambiguous";
}

const IDENTITY_FRAGMENT_MARKERS = /(?:把|请|帮我|麻烦|然后|接着|继续|另外|这个|那个|上面|下面|刚才|之前|这次|上次|下次|决定|反馈|备注|写回|写到|写进|写入|记录到|更新到|改成|不要|新建|投递|简历|报告|候选人|面试)/;
const IDENTITY_SENTENCE_PUNCTUATION = /[，。；;！!？?、…]/;

/**
 * N-38：模型会把“把刚才两轮面试的反馈写回投递”这类指令片段当成公司名，
 * 凭空建出一条垃圾投递。公司/岗位必须是可辨认的名称，不能是句子。
 */
export function isPlausibleApplicationIdentity(value: string, kind: "company" | "role"): boolean {
  const text = String(value || "").trim();
  if (!text) return false;
  if (text.length > (kind === "company" ? 60 : 80)) return false;
  if (IDENTITY_SENTENCE_PUNCTUATION.test(text)) return false;
  if (IDENTITY_FRAGMENT_MARKERS.test(text)) return false;
  // 中文公司名不含空格；英文名（Acme Inc.）允许空格。
  if (kind === "company" && /\s/.test(text) && /\p{Script=Han}/u.test(text)) return false;
  return /[\p{L}\p{N}]/u.test(text);
}

const CANONICAL_STATUS_RANK: Record<string, number> = {
  evaluated: 0, applied: 1, responded: 1, interview: 2, offer: 3,
};

function normalizeRoleKey(value: unknown): string {
  return String(value || "")
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/[\s，。；：、,.!?;:（）()]/g, "");
}

/**
 * F2-01：面试/备注等“写入已有投递”的路径必须共用规范化身份，而不是原始字符串精确匹配。
 * 规则：公司名去法律实体后缀 + 岗位包含关系；排除已放弃/拒稿记录，优先最靠后的状态；
 * 多条同优先级候选返回 ambiguous，绝不静默挑一条。
 */
export async function resolveCanonicalApplication(
  input: { company?: string; role?: string; reportNum?: number; jdId?: number },
  userId: string,
): Promise<{ application?: AppRow; candidates: AppRow[]; ambiguous: boolean }> {
  const companyKey = companyNameKey(input.company);
  const roleKey = normalizeRoleKey(input.role);
  if (!companyKey && !roleKey && !input.reportNum && !input.jdId) return { candidates: [], ambiguous: false };
  const rows = await getDataRepositories().applications.list({
    reportNum: input.reportNum,
    jdId: input.jdId,
    limit: 200,
  }, userId);
  const matched = rows.filter((row) => {
    if (companyKey && companyNameKey(row.company) !== companyKey) return false;
    if (roleKey) {
      const rowRole = normalizeRoleKey(row.role);
      if (!rowRole.includes(roleKey) && !roleKey.includes(rowRole)) return false;
    }
    return true;
  });
  const active = matched.filter((row) => CANONICAL_STATUS_RANK[normalizeApplicationStatus(row.status)] !== undefined);
  const pool = active.length ? active : matched;
  if (pool.length === 0) return { candidates: [], ambiguous: false };
  const ranked = pool.map((row) => ({ row, rank: CANONICAL_STATUS_RANK[normalizeApplicationStatus(row.status)] ?? -1 }));
  const maxRank = Math.max(...ranked.map((entry) => entry.rank));
  const top = ranked.filter((entry) => entry.rank === maxRank).map((entry) => entry.row);
  if (top.length === 1) return { application: top[0], candidates: top, ambiguous: false };
  return { candidates: top, ambiguous: true };
}

async function findExistingApplication(input: ApplicationContextInput, userId: string, applications = getDataRepositories().applications): Promise<{ application?: AppRow; candidates: AppRow[]; ambiguous: boolean }> {  if (input.id) {
    const application = await applications.get(Number(input.id), userId);
    return { application, candidates: application ? [application] : [], ambiguous: false };
  }

  const filters = {
    reportNum: input.reportNum,
    jdId: input.jdId,
    company: clean(input.company) || undefined,
    role: clean(input.role) || undefined,
    limit: 10,
  };
  const candidates = await applications.list(filters, userId);
  if (candidates.length === 0) return { candidates: [], ambiguous: false };

  const exact = candidates.filter((row) => {
    const companyOk = !input.company || row.company.trim().toLowerCase() === clean(input.company).toLowerCase();
    const roleOk = !input.role || row.role.trim().toLowerCase() === clean(input.role).toLowerCase();
    return companyOk && roleOk;
  });
  if (exact.length === 1) return { application: exact[0], candidates: exact, ambiguous: false };
  if (candidates.length === 1) return { application: candidates[0], candidates, ambiguous: false };
  return { candidates, ambiguous: true };
}

export async function trackApplication(input: TrackApplicationInput, userId: string): Promise<TrackApplicationResult> {
  if (input.num !== undefined) applicationInteger(input.num, "投递编号", 2_147_483_647);
  if (input.reportNum !== undefined) applicationInteger(input.reportNum, "报告编号", 2_147_483_647);
  if (input.jdId !== undefined) applicationInteger(input.jdId, "JD编号");
  if (input.status !== undefined && !recognizedApplicationStatus(input.status)) throw new ApplicationInputError("不支持的投递状态");
  const company = clean(input.company);
  const role = clean(input.role);
  if (!company || !role) {
    return {
      success: false,
      created: false,
      updated: false,
      error: "缺少公司或岗位名称，不能创建空的投递追踪记录。",
      errorCategory: "need_user_input",
    };
  }
  // N-38：指令片段（“把刚才两轮面试…”）不是公司/岗位，不能据此新建投递。
  if (!isPlausibleApplicationIdentity(company, "company") || !isPlausibleApplicationIdentity(role, "role")) {
    return {
      success: false,
      created: false,
      updated: false,
      error: `“${company || "?"} / ${role || "?"}”不像真实的公司/岗位名称，未创建投递记录。请提供真实的公司名和岗位名（或投递编号/报告编号）；已存在的投递请用状态更新或备注工具。`,
      errorCategory: "need_user_input",
    };
  }

  // reportNum-only 调用（报告页“加入追踪”）没有 jdId；用 report_id 反查已保存 JD，
  // 否则 applications.jd_id 永远为空，投递详情无法联动 JD 正文。
  const reportJdId = input.reportNum !== undefined && input.jdId === undefined
    ? Number((await getDataRepositories().jds.findByReportId(input.reportNum, userId).catch(() => undefined))?.id) || undefined
    : undefined;

  return withApplicationTransaction(userId, async (applications) => {
    const existing = await applications.list({ company, role, exactIdentity: true }, userId);
    if (existing.length > 1) throw new ApplicationInputError("存在多个同公司同岗位申请，请先核对记录", 409);
    // N-15：接受 Offer 时模型常用 Offer 上的简称（“星澜 / 数据分析师”）再建一条，
    // 与 Pipeline 里的完整记录（“星澜网络科技有限公司 / 电商数据分析师”）重复。
    // 没有精确命中时，先按 jdId / reportNum / 公司+岗位包含关系找唯一候选并合并；
    // 多于一个候选就要求用户确认，绝不静默新建。
    let matched: AppRow | undefined = existing[0];
    if (!matched) {
      const candidates = await applications.list({ jdId: input.jdId, reportNum: input.reportNum, limit: 200 }, userId);
      const fuzzy = candidates.filter((row) => sameApplicationIdentity(row, company, role));
      const chosen = askAmbiguousOrPick(fuzzy);
      if (chosen === "ambiguous") {
        return {
          success: false,
          created: false,
          updated: false,
          ambiguous: true,
          candidates: fuzzy,
          error: "找到多条相似的投递记录，请说明要更新哪一条，或提供投递编号。",
          errorCategory: "need_user_input",
        };
      }
      matched = chosen;
    }
    const before = { application: matched };
    const status = normalizeApplicationStatus(input.status);
    const saved = await applications.upsert({
      num: before.application?.num || input.num || 0,
      date: input.date || before.application?.date || today(),
      // 相似记录合并时必须沿用库里的完整公司/岗位名，否则 upsert 会按新名字再建一条。
      company: before.application?.company || company,
      role: before.application?.role || role,
      score: Number(input.score ?? before.application?.score ?? 0),
      status,
      pdf_generated: before.application?.pdf_generated || 0,
      report_path: input.reportNum ? reportPath(input.reportNum) : before.application?.report_path || "",
      notes: input.notes
        ? input.replaceNotes === true || !before.application
          ? input.notes
          : appendNoteText(String(before.application.notes || ""), input.notes)
        : before.application?.notes || "",
      jd_id: input.jdId ?? before.application?.jd_id ?? reportJdId ?? null,
      source_url: input.sourceUrl || before.application?.source_url || "",
      metadata_json: input.metadata === undefined ? before.application?.metadata_json || "{}" : eventMetadata(input.metadata),
    }, userId);

    if (!saved.id) {
      return { success: false, created: false, updated: false, error: "投递追踪写入后没有读回记录。", errorCategory: "permanent" };
    }
    const created = !before.application || !sameIdentity(before.application, saved);
    // 已存在记录：只有明确传入“更靠后”的状态时才前进（接受 Offer → offer）；
    // 不能用 evaluated/applied 把 interview 等既有阶段回退。
    if (created || input.status === undefined || !isStatusAdvance(saved.status, status)) {
      return finishTrackedApplication({ applications, userId, input, before, saved, created });
    }
    const restated = await applications.updateStatus(saved.id, status, userId, input.notes);
    return finishTrackedApplication({ applications, userId, input, before, saved: restated || saved, created });
  });
}

const APPLICATION_STATUS_RANK: Record<string, number> = {
  evaluated: 0, applied: 1, interview: 2, offer: 3,
};

function isStatusAdvance(current: string, next: string): boolean {
  const currentRank = APPLICATION_STATUS_RANK[normalizeApplicationStatus(current)];
  const nextRank = APPLICATION_STATUS_RANK[normalizeApplicationStatus(next)];
  return currentRank !== undefined && nextRank !== undefined && nextRank > currentRank;
}

async function finishTrackedApplication(params: {
  applications: DataRepositories["applications"];
  userId: string;
  input: TrackApplicationInput;
  before: { application?: AppRow };
  saved: AppRow;
  created: boolean;
}): Promise<TrackApplicationResult> {
  const { applications, userId, input, before, saved, created } = params;
  if (!saved.id) {
    return { success: false, created: false, updated: false, error: "投递追踪写入后没有读回记录。", errorCategory: "permanent" };
  }
  const changed = created || ["num", "status", "score", "report_path", "notes", "jd_id", "source_url"].some((key) => (before.application as unknown as Record<string, unknown>)?.[key] !== (saved as unknown as Record<string, unknown>)[key]);
  const event = changed ? await applications.insertEvent({
    application_id: saved.id,
    event_type: created ? "tracked" : "updated",
    from_status: before.application?.status || null,
    to_status: saved.status,
    note: input.notes || (created ? "加入投递追踪" : "更新投递追踪"),
    source: input.source || "pipeline",
    metadata_json: eventMetadata({ ...input.metadata, reportNum: input.reportNum, jdId: input.jdId }),
  }, userId) : undefined;
  const events = await applications.listEvents(saved.id, userId);
  return {
    success: true,
    created,
    updated: !created,
    data: saved,
    event,
    nextActions: suggestNextActions(saved, events),
  };
}

export async function updateApplicationStatus(input: UpdateApplicationStatusInput, userId: string): Promise<UpdateApplicationStatusResult> {
  const inputStatus = clean(input.status);
  const appendOnly = !inputStatus && Boolean(clean(input.appendNote));
  if (!appendOnly && !recognizedApplicationStatus(inputStatus)) throw new ApplicationInputError("不支持的投递状态");
  if (input.id !== undefined) applicationInteger(input.id, "申请编号");
  const result = await withApplicationTransaction(userId, (applications) => updateStatusInTransaction(input, userId, inputStatus, applications));
  // 只有真正的状态迁移才回流记忆账本；补备注（同状态）不是投递结局。
  if (result.data && result.event && normalizeApplicationStatus(result.event.from_status || "evaluated") !== normalizeApplicationStatus(result.event.to_status || "")) {
    void recordApplicationOutcomeEvent(userId, result.data, normalizeApplicationStatus(result.event.from_status || "evaluated"), normalizeApplicationStatus(result.event.to_status || ""), result.event.note || "", result.event.id).catch(() => undefined);
  }
  return result;
}

async function updateStatusInTransaction(input: UpdateApplicationStatusInput, userId: string, statusInput: string, applications: DataRepositories["applications"]): Promise<UpdateApplicationStatusResult> {
  const match = await findExistingApplication(input, userId, applications);
  if (match.ambiguous) {
    return {
      success: false,
      ambiguous: true,
      candidates: match.candidates,
      error: "匹配到多个投递记录，请先说明要更新哪一条。",
      errorCategory: "need_user_input",
    };
  }
  if (!match.application?.id) {
    return { success: false, error: "没有找到可更新的投递追踪记录。", errorCategory: "need_user_input" };
  }
  // 只追加备注：沿用当前状态，避免模型为了写一条备注去猜状态（N-40）。
  const status = normalizeApplicationStatus(statusInput || match.application.status);
  if (!APPLICATION_STATUSES.includes(status)) {
    return { success: false, error: `不支持的投递状态: ${statusInput || status}`, errorCategory: "need_user_input" };
  }
  const beforeStatus = normalizeApplicationStatus(match.application.status);
  // “加一条备注”要追加，不能覆盖原有薪酬/Offer 细节。状态迁移只传 note 时
  // 默认也按追加处理；只有显式 replaceNote=true 才覆盖。
  const appended = clean(input.appendNote);
  const replacement = clean(input.note);
  const existingNotes = String(match.application.notes || "").trim();
  const appendToExisting = (incoming: string) => (
    existingNotes.includes(incoming) ? existingNotes : [existingNotes, incoming].filter(Boolean).join("\n")
  );
  const effectiveNote = appended
    ? appendToExisting(appended)
    : replacement
      ? input.replaceNote === true ? replacement : appendToExisting(replacement)
      : undefined;
  const noteMode = appended || (replacement && input.replaceNote !== true)
    ? "append"
    : replacement ? "replace" : "none";
  const eventMetadataWithNotes = eventMetadata({
    ...(input.metadata || {}),
    previousNotes: existingNotes,
    noteMode,
  });
  // Spec 29 幂等守卫（eng review S3-2）：同状态重复迁移不重复写事件、不重复入账本
  if (beforeStatus === status) {
    // 同状态不重复写状态事件（Spec 29 幂等），但用户只补备注时必须真正写入，
    // 否则“给 #18 加一条备注”会返回成功却什么都没改（F-10 复跑）。
    const note = clean(effectiveNote);
    const normalizeNote = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
    if (note && normalizeNote(note) !== normalizeNote(match.application.notes)) {
      const saved = await applications.updateStatus(match.application.id, status, userId, note);
      if (!saved?.id) return { success: false, error: "备注更新后没有读回记录。", errorCategory: "permanent" };
      const event = await applications.insertEvent({
        application_id: saved.id,
        event_type: "updated",
        from_status: status,
        to_status: status,
        note,
        source: input.source || "pipeline",
        metadata_json: eventMetadataWithNotes,
      }, userId);
      const events = await applications.listEvents(saved.id, userId);
      return { success: true, data: saved, event, nextActions: suggestNextActions(saved, events) };
    }
    return { success: true, data: match.application, nextActions: suggestNextActions(match.application, await applications.listEvents(match.application.id, userId)) };
  }
  const saved = await applications.updateStatus(match.application.id, status, userId, effectiveNote);
  if (!saved?.id) return { success: false, error: "状态更新后没有读回记录。", errorCategory: "permanent" };

  const event = await applications.insertEvent({
    application_id: saved.id,
    event_type: "status_changed",
    from_status: beforeStatus,
    to_status: status,
    note: effectiveNote || "",
    source: input.source || "pipeline",
    metadata_json: eventMetadataWithNotes,
  }, userId);
  // Spec 29（投递结果回流）：状态迁移作为确定性完成事件写记忆账本——
  // 投递结局是客观事件（即事实、不需确认）；由它推导的偏好属推断，仍走候选确认。
  const events = await applications.listEvents(saved.id, userId);
  return { success: true, data: saved, event, nextActions: suggestNextActions(saved, events) };
}

/** Spec 29：投递结局 → 记忆账本 verified_task 事件（沿 JD 评估完成事件同款管线）。
 *  admission.ts 对 verified_task 硬性要求 evidence 三件套（verifiedReadBack + artifactId + resultEvidence），缺一即拒。 */
async function recordApplicationOutcomeEvent(
  userId: string,
  application: AppRow,
  fromStatus: ApplicationStatus | "evaluated",
  toStatus: string,
  note: string,
  eventId?: number,
): Promise<void> {
  const { getDatabaseDriver, isPostgresConfigured } = await import("./postgres");
  if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) return;
  const { admitMemory } = await import("./memory/admission");
  const result = await admitMemory({ userId, ...buildApplicationOutcomeAdmission(application, fromStatus, toStatus, note, eventId) });
  if (result.outcome === "rejected") {
    console.warn(`[application-outcome] admitMemory rejected: ${result.reason}`);
  }
  // Spec 30 / WP5：sourced_jd_follow_through——带薪资来源标注的评估完成后同 report 投递
  const reportUrl = resolveReportDetailUrl(application.report_path || "");
  const reportNum = reportUrl ? Number(new URL(reportUrl, "http://application.local").searchParams.get("report")) : undefined;
  void recordSourcedFollowThrough(userId, reportNum).catch(() => undefined);
}

/** 查关联 report 是否带薪资来源标注；是则记 follow-through 事件（无窗口扫描，payload 带时间可事后算）。 */
async function recordSourcedFollowThrough(userId: string, reportNum?: number): Promise<void> {
  if (!reportNum) return;
  const { getDatabaseDriver, isPostgresConfigured, getPostgresPool } = await import("./postgres");
  if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) return;
  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    const sourced = await client.query(
      `SELECT 1 FROM reports WHERE report_num = $1 AND user_id = $2 AND salary_data_source IS NOT NULL LIMIT 1`,
      [reportNum, userId],
    );
    if ((sourced.rowCount ?? 0) === 0) return;
    const { recordPerceptionEvent } = await import("./server/perception-events");
    await recordPerceptionEvent(userId, "sourced_jd_follow_through", { reportNum });
  } finally {
    client.release();
  }
}

/** 构造投递结局事件的 admitMemory 入参（纯函数，可测——evidence 三件套是 admission 硬门槛）。 */
export function buildApplicationOutcomeAdmission(
  application: Pick<AppRow, "id" | "company" | "role">,
  fromStatus: ApplicationStatus | "evaluated",
  toStatus: string,
  note: string,
  eventId?: number,
): {
  agentId: string;
  kind: "verified_task";
  sourceType: "application";
  sourceId: string;
  fact: {
    partition: "core";
    subject: string;
    predicate: "application_outcome";
    object: Record<string, unknown>;
    canonicalText: string;
    confidence: number;
    importance: number;
  };
  evidence: {
    quote: string;
    artifactId: string;
    resultEvidence: string;
    verifiedReadBack: true;
    extractionMethod: string;
  };
} {
  const company = application.company || "未知公司";
  const role = application.role || "未知岗位";
  return {
    agentId: "general",
    kind: "verified_task",
    sourceType: "application",
    sourceId: String(application.id),
    fact: {
      partition: "core",
      subject: company,
      predicate: "application_outcome",
      object: { role, fromStatus, toStatus, note: note.slice(0, 300) },
      canonicalText: `${company} ${role} 投递状态更新：${fromStatus} → ${toStatus}${note ? `（${note.slice(0, 80)}）` : ""}`,
      confidence: 0.9,
      importance: toStatus === "offer" || toStatus === "rejected" ? 0.7 : 0.5,
    },
    evidence: {
      quote: `application #${application.id} status_changed ${fromStatus}→${toStatus}`,
      artifactId: eventId ? `application-event-${eventId}` : `application-${application.id}`,
      resultEvidence: eventId
        ? `status_changed event #${eventId} persisted and read back for application #${application.id}`
        : `application #${application.id} row read back after updateStatus`,
      verifiedReadBack: true,
      extractionMethod: "application_status_event",
    },
  };
}

export async function getApplicationContext(input: ApplicationContextInput, userId: string): Promise<ApplicationContext> {
  const repos = getDataRepositories();
  const match = await findExistingApplication(input, userId);
  if (match.ambiguous) {
    return {
      candidates: match.candidates,
      events: [],
      nextActions: [],
      ambiguous: true,
      needsClarification: true,
      message: "匹配到多个投递记录，请选择具体公司/岗位或记录 ID。",
    };
  }
  if (!match.application?.id) {
    return { events: [], nextActions: [], needsClarification: true, message: "没有找到对应的投递追踪记录。" };
  }
  const events = await repos.applications.listEvents(match.application.id, userId);
  const detailUrl = resolveReportDetailUrl(match.application.report_path || "");
  const reportNum = detailUrl ? Number(new URL(detailUrl, "http://application.local").searchParams.get("report")) : undefined;
  const report = reportNum ? await repos.reports.get(reportNum, userId) : undefined;
  const jd = match.application.jd_id ? await repos.jds.get(Number(match.application.jd_id), userId) : undefined;
  if (input.offerIntent) {
    assertAgentSourceRead("offer", "application-offer-followup", userId);
    assertAgentSourceRead("offer_report", "application-offer-followup", userId);
  }
  const offerSources = input.offerIntent ? await Promise.all((await repos.offers.list(userId))
    .filter((offer) => Number(offer.application_id) === match.application!.id)
    .map(async (offer) => {
      const linked = offer.latest_report_id ? await repos.offerReports.get(Number(offer.latest_report_id), userId) : undefined;
      return { offer, report: linked && Number(linked.offer_id) === Number(offer.id) ? linked : undefined };
    })) : undefined;
  let enrichedApplication: ApplicationContext["application"] = match.application;
  try {
    const { withApplicationEntities } = await import("@/lib/server/application-entity-service");
    const [withEntities] = await withApplicationEntities([match.application], userId);
    if (withEntities) enrichedApplication = withEntities;
  } catch { /* non-postgres fallback */ }
  return {
    application: enrichedApplication,
    events,
    report,
    jd,
    ...(offerSources ? { offerSources } : {}),
    nextActions: suggestNextActions(match.application, events),
  };
}

export function suggestNextActions(application: AppRow, events: ApplicationEventRow[] = []): PipelineAction[] {
  const status = normalizeApplicationStatus(application.status);
  const hasRecentFollowup = events.some((event) => event.event_type === "followup" || /跟进|follow/i.test(event.note || ""));
  if (status === "evaluated") {
    return [
      { id: "apply", label: "标记已投递", status: "applied", intent: "这个岗位我投了" },
      { id: "pitch", label: "生成投递话术", intent: "帮我生成这个岗位的投递话术" },
      { id: "discard", label: "放弃", status: "discarded", intent: "这个岗位先放弃" },
    ];
  }
  if (status === "applied") {
    return [
      { id: "followup", label: hasRecentFollowup ? "记录新的跟进" : "创建跟进提醒", intent: "帮我跟进这个岗位" },
      { id: "responded", label: "记录 HR 回复", status: "responded", intent: "这个岗位有 HR 回复了" },
      { id: "prepare", label: "准备面试", status: "interview", intent: "帮我准备这个岗位的面试" },
    ];
  }
  if (status === "responded") {
    return [
      { id: "prepare", label: "准备面试", status: "interview", intent: "帮我准备这个岗位的面试" },
      { id: "log-reply", label: "记录 HR 回复", intent: "记录这个岗位的 HR 回复" },
    ];
  }
  if (status === "interview") {
    return [
      { id: "retro", label: "面试复盘", intent: "帮我复盘这个岗位的面试" },
      { id: "offer", label: "标记 Offer", status: "offer", intent: "这个岗位拿到 offer 了" },
      { id: "rejected", label: "标记未通过", status: "rejected", intent: "这个岗位面试后未通过" },
    ];
  }
  if (status === "offer") {
    return [
      { id: "negotiate", label: "谈薪策略", intent: "帮我准备这个 offer 的谈薪策略" },
      { id: "hr-questions", label: "HR 问询点", intent: "帮我列这个 offer 的 HR 问询点" },
    ];
  }
  if (status === "rejected") return [{ id: "retro", label: "失败复盘", intent: "帮我复盘这个岗位为什么失败" }];
  if (status === "discarded" || status === "skip") return [{ id: "reopen", label: "重新评估", status: "evaluated", intent: "重新评估这个岗位" }];
  return [];
}
