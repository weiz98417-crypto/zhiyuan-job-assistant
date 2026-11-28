import { APPLICATION_STATUSES, recognizedApplicationStatus, type ApplicationStatus } from "./application-status";

export type AnalyticsRange = "1w" | "4w" | "8w" | "all";
export type AnalyticsRow = Record<string, unknown>;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
export interface AnalyticsApplication {
  id: number; num: number; date: string; company: string; role: string; status: string; score: number;
  updatedAt: string | null; followups: Array<{ date: string }>;
}
export interface StageCount { stage: ApplicationStatus; count: number; share: number }
export interface RejectionEvidence { kind: "memory_fact"; id: number; quote: string; source: string }
export interface RejectionReason { reason: string; count: number; applicationIds: number[]; evidenceIds: number[]; evidence: RejectionEvidence[] }
export interface WeeklyAnalytics {
  period: { start: string; end: string };
  stats: { totalApplications: number; applicationsSent: number; responsesReceived: number; interviewsReached: number; interviewsScheduled: number; offersReceived: number };
  applications: AnalyticsApplication[];
  events: Array<{ id: number; applicationId: number; stage: ApplicationStatus; at: string }>;
  interviews: Array<{ id: number; applicationId: number; company: string; date: string }>;
}
export interface AnalyticsSnapshot {
  asOf: string; range: AnalyticsRange;
  period: { start: string | null; end: string; timeZone: "Asia/Shanghai" };
  totalApplications: number; ownedApplications: number; unknownDates: number; unknownStatuses: number;
  currentDistribution: StageCount[];
  historicalReach: { population: number; unknownApplications: number; stages: StageCount[] };
  rejections: { total: number; unknown: number; reasons: RejectionReason[] };
  weeklyTrend: Array<{ start: string; end: string; label: string; newApplications: number; applied: number; responded: number; interview: number; offer: number }>;
  week: WeeklyAnalytics; previousWeek: WeeklyAnalytics; applications: AnalyticsApplication[];
}

/** Date-only business dates mean midnight in Shanghai, never machine-local time. */
export function analyticsTimestamp(value: unknown): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(raw)) return null;
  const [y, m, d] = raw.slice(0, 10).split("-").map(Number);
  if (new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) !== raw.slice(0, 10)) return null;
  const time = Date.parse(raw.length === 10 ? `${raw}T00:00:00+08:00` : raw);
  return Number.isFinite(time) ? time : null;
}
export function formatAnalyticsDate(ms: number): string { return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10); }
function iso(value: unknown): string | null { const time = analyticsTimestamp(value); return time === null ? null : new Date(time).toISOString(); }

/** Current state and observed stage events are different populations; neither infers the other. */
export function buildAnalyticsSnapshot(rows: { applications: AnalyticsRow[]; events: AnalyticsRow[]; interviews?: AnalyticsRow[]; rejectionEvidence?: AnalyticsRow[] }, range: AnalyticsRange = "8w", now = new Date()): AnalyticsSnapshot {
  const end = now.getTime();
  const asOf = now.toISOString();
  const owned = rows.applications.filter((app) => { const time = analyticsTimestamp(app.date); return time === null || time <= end; });
  const byId = new Map(owned.map((app) => [Number(app.id), app]));
  const related = (row: AnalyticsRow) => { const app = byId.get(Number(row.application_id)); return app && Boolean(app.user_id) && app.user_id === row.user_id; };
  const events = rows.events.filter((event) => related(event) && analyticsTimestamp(event.created_at) !== null && analyticsTimestamp(event.created_at)! <= end);
  const stageEvents = events.flatMap((event) => {
    const stage = recognizedApplicationStatus(event.to_status);
    if (!stage || !["tracked", "status_changed"].includes(String(event.event_type))) return [];
    return [{ id: Number(event.id), applicationId: Number(event.application_id), stage, at: iso(event.created_at)! }];
  });
  const interviews = (rows.interviews || []).filter(related).flatMap((row) => {
    const date = iso(row.scheduled_at);
    return date ? [{ id: Number(row.id), applicationId: Number(row.application_id), company: String(byId.get(Number(row.application_id))!.company || ""), date }] : [];
  });
  const times = [...owned.map((app) => analyticsTimestamp(app.date)), ...stageEvents.map((event) => Date.parse(event.at)), ...interviews.map((interview) => Date.parse(interview.date))].filter((time): time is number => time !== null && time <= end);
  const start = range === "all" ? (times.length ? times.reduce((earliest, time) => Math.min(earliest, time), end) : null) : end - Number(range.slice(0, -1)) * WEEK;
  const inPeriod = (time: number | null, from: number | null = start, to = end, includeEnd = true) => time !== null && (from === null || time >= from) && (includeEnd ? time <= to : time < to);
  const cohort = owned.filter((app) => range === "all" || inPeriod(analyticsTimestamp(app.date)));
  const followupsByApp = new Map<number, Array<{ date: string }>>();
  for (const event of events) {
    if (event.event_type !== "followup") continue;
    const id = Number(event.application_id), followups = followupsByApp.get(id) || [];
    followups.push({ date: iso(event.created_at)! }); followupsByApp.set(id, followups);
  }
  const dto = (app: AnalyticsRow): AnalyticsApplication => ({
    id: Number(app.id), num: Number(app.num), date: String(app.date || ""), company: String(app.company || ""), role: String(app.role || ""), status: recognizedApplicationStatus(app.status) || "unknown", score: Number(app.score) || 0,
    updatedAt: iso(app.updated_at), followups: followupsByApp.get(Number(app.id)) || [],
  });
  const applicationDtos = new Map(owned.map((app) => [Number(app.id), dto(app)]));
  const counts = (apps: AnalyticsRow[]): StageCount[] => APPLICATION_STATUSES.map((stage) => {
    const count = apps.filter((app) => recognizedApplicationStatus(app.status) === stage).length;
    return { stage, count, share: apps.length ? Math.round(count / apps.length * 100) : 0 };
  });
  const selectedEvents = stageEvents.filter((event) => inPeriod(Date.parse(event.at)));
  const stages = APPLICATION_STATUSES.map((stage) => {
    const count = new Set(selectedEvents.filter((event) => event.stage === stage).map((event) => event.applicationId)).size;
    return { stage, count, share: owned.length ? Math.round(count / owned.length * 100) : 0 };
  });
  const evidenced = new Set(stageEvents.map((event) => event.applicationId));
  const rejected = cohort.filter((app) => recognizedApplicationStatus(app.status) === "rejected");
  const reasons = new Map<string, RejectionReason>();
  const rejectionByApp = new Map<number, AnalyticsRow>();
  for (const evidence of rows.rejectionEvidence || []) {
    const app = byId.get(Number(evidence.application_id));
    const at = analyticsTimestamp(evidence.created_at);
    if (!app || !app.user_id || app.user_id !== evidence.user_id || evidence.confirmed !== true || evidence.kind !== "memory_fact" || at === null || at > end
      || typeof evidence.reason !== "string" || !evidence.reason.trim() || typeof evidence.quote !== "string" || !evidence.quote.trim() || typeof evidence.source !== "string" || !evidence.source.trim()) continue;
    const previous = rejectionByApp.get(Number(app.id));
    if (!previous || at > analyticsTimestamp(previous.created_at)! || (at === analyticsTimestamp(previous.created_at) && Number(evidence.evidence_id) > Number(previous.evidence_id))) rejectionByApp.set(Number(app.id), evidence);
  }
  for (const app of rejected) {
    // Only the confirmed fact ledger is authoritative. Writable event metadata is not a confirmation record.
    const evidence = rejectionByApp.get(Number(app.id));
    if (!evidence) continue;
    const reason = String(evidence.reason).trim();
    const bucket = reasons.get(reason) || { reason, count: 0, applicationIds: [], evidenceIds: [], evidence: [] };
    bucket.count++; bucket.applicationIds.push(Number(app.id)); bucket.evidenceIds.push(Number(evidence.evidence_id));
    bucket.evidence.push({ kind: "memory_fact", id: Number(evidence.evidence_id), quote: String(evidence.quote), source: String(evidence.source) }); reasons.set(reason, bucket);
  }
  const weekly = (from: number, to: number, includeEnd: boolean): WeeklyAnalytics => {
    const activity = stageEvents.filter((event) => inPeriod(Date.parse(event.at), from, to, includeEnd));
    const applications = owned.filter((app) => inPeriod(analyticsTimestamp(app.date), from, to, includeEnd)).map((app) => applicationDtos.get(Number(app.id))!);
    const scheduled = interviews.filter((interview) => inPeriod(Date.parse(interview.date), from, to, includeEnd));
    const count = (stage: ApplicationStatus) => new Set(activity.filter((event) => event.stage === stage).map((event) => event.applicationId)).size;
    return { period: { start: new Date(from).toISOString(), end: new Date(to).toISOString() }, stats: { totalApplications: applications.length, applicationsSent: count("applied"), responsesReceived: count("responded"), interviewsReached: count("interview"), interviewsScheduled: scheduled.length, offersReceived: count("offer") }, applications, events: activity, interviews: scheduled };
  };
  const weeks = start === null ? 0 : range === "all" ? Math.max(1, Math.ceil((end - start) / WEEK)) : Number(range.slice(0, -1));
  const weeklyTrend = Array.from({ length: weeks }, (_, i) => {
    const from = end - (weeks - i) * WEEK, to = from + WEEK;
    const w = weekly(from, to, i === weeks - 1);
    return { start: w.period.start, end: w.period.end, label: `${formatAnalyticsDate(from)} – ${formatAnalyticsDate(to)}`, newApplications: w.stats.totalApplications, applied: w.stats.applicationsSent, responded: w.stats.responsesReceived, interview: w.stats.interviewsReached, offer: w.stats.offersReceived };
  });
  const upcomingInterviews = interviews.filter((interview) => {
    const time = Date.parse(interview.date);
    return time >= end && time <= end + WEEK;
  });
  const currentWeek = weekly(end - WEEK, end, true);
  currentWeek.interviews = upcomingInterviews;
  currentWeek.stats.interviewsScheduled = upcomingInterviews.length;
  return { asOf, range, period: { start: start === null ? null : new Date(start).toISOString(), end: asOf, timeZone: "Asia/Shanghai" }, totalApplications: cohort.length, ownedApplications: owned.length, unknownDates: owned.filter((app) => analyticsTimestamp(app.date) === null).length, unknownStatuses: cohort.filter((app) => !recognizedApplicationStatus(app.status)).length,
    currentDistribution: counts(cohort), historicalReach: { population: owned.length, unknownApplications: owned.filter((app) => !evidenced.has(Number(app.id))).length, stages }, rejections: { total: rejected.length, unknown: rejected.length - [...reasons.values()].reduce((sum, reason) => sum + reason.count, 0), reasons: [...reasons.values()] }, weeklyTrend,
    week: currentWeek, previousWeek: weekly(end - 2 * WEEK, end - WEEK, false), applications: cohort.map((app) => applicationDtos.get(Number(app.id))!) };
}
