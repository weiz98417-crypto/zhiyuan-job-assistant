"use client";

import { useEffect, useRef, useState } from "react";
import { BarChart3, Bell, Calendar, Shield, Sparkles, TrendingUp } from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip as ReTooltip,
  Legend,
} from "recharts";
import { HandwritingTitle, WarmButton, PaperCard, StatusTag } from "@/components/design";
import { PageHeading } from "@/components/ui/workbench-primitives";
import { analyzeFollowUps, type Urgency } from "@/lib/analytics";
import type { AnalyticsSnapshot } from "@/lib/analytics-snapshot";
import { APPLICATION_STATUSES } from "@/lib/application-status";
import { PERCEPTION_METRICS } from "@/lib/agent/perception-metrics";

type TimeRange = "4w" | "8w" | "all";
type Report = {
  period: { start: string; end: string };
  stats: AnalyticsSnapshot["week"]["stats"];
  aiCommentary: string;
  encouragement: string;
};
type Perception = { totals: Record<string, number>; daily: Array<{ day: string; metric: string; count: number }> };
const RANGE_LABELS: Record<TimeRange, string> = { "4w": "近4周", "8w": "近8周", all: "全部历史" };
const PERCEPTION_LABELS: Record<string, string> = {
  fact_gate_repair: "事实门拦截后修复",
  score_evidence_expand: "评分依据展开",
  sourced_jd_follow_through: "带来源评估后跟进",
  question_source_followup: "带出处题追问",
};
const PERCEPTION_COLORS = [
  "var(--color-primary)",
  "var(--color-primary-soft)",
  "var(--color-primary-muted)",
  "#94a3b8",
];
const URGENCY_LABELS: Record<Urgency, string> = {
  urgent: "立即响应",
  overdue: "建议跟进",
  waiting: "等待中",
  cold: "已达跟进次数上限，可考虑归档",
};
const WEEK_METRICS = [
  ["totalApplications", "新增追踪"],
  ["applicationsSent", "实际投递"],
  ["responsesReceived", "获得回复"],
  ["interviewsReached", "进入面试"],
  ["interviewsScheduled", "已安排面试"],
  ["offersReceived", "收到 Offer"],
] as const;

function formatInstant(value: string): string {
  return new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function isInstant(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function hasStats(value: unknown): boolean {
  return isRecord(value) && WEEK_METRICS.every(([key]) => isCount(value[key]));
}
function hasPeriod(value: unknown): boolean {
  return isRecord(value) && isInstant(value.start) && isInstant(value.end);
}
function hasWeek(value: unknown): boolean {
  return isRecord(value) && hasPeriod(value.period) && hasStats(value.stats);
}
function hasStages(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === APPLICATION_STATUSES.length &&
    APPLICATION_STATUSES.every(
      (stage) =>
        value.filter((row: unknown) => isRecord(row) && row.stage === stage && isCount(row.count) && isCount(row.share))
          .length === 1,
    )
  );
}
function hasSnapshot(value: unknown): value is AnalyticsSnapshot {
  if (
    !isRecord(value) ||
    !isInstant(value.asOf) ||
    !isCount(value.totalApplications) ||
    !isCount(value.ownedApplications) ||
    !isCount(value.unknownDates) ||
    !isCount(value.unknownStatuses) ||
    !isRecord(value.period) ||
    !(value.period.start === null || isInstant(value.period.start)) ||
    !isInstant(value.period.end) ||
    !hasStages(value.currentDistribution) ||
    !isRecord(value.historicalReach) ||
    !hasStages(value.historicalReach.stages) ||
    !isCount(value.historicalReach.population) ||
    !isCount(value.historicalReach.unknownApplications) ||
    !isRecord(value.rejections) ||
    !isCount(value.rejections.total) ||
    !isCount(value.rejections.unknown) ||
    !Array.isArray(value.rejections.reasons) ||
    !Array.isArray(value.weeklyTrend) ||
    !hasWeek(value.week) ||
    !hasWeek(value.previousWeek) ||
    !Array.isArray(value.applications)
  )
    return false;
  return (
    value.rejections.reasons.every(
      (row: unknown) =>
        isRecord(row) &&
        typeof row.reason === "string" &&
        isCount(row.count) &&
        Array.isArray(row.applicationIds) &&
        row.applicationIds.every(isCount) &&
        Array.isArray(row.evidenceIds) &&
        row.evidenceIds.every(isCount) &&
        Array.isArray(row.evidence) &&
        row.evidence.length > 0 &&
        row.evidence.every(
          (entry: unknown) =>
            isRecord(entry) &&
            entry.kind === "memory_fact" &&
            isCount(entry.id) &&
            typeof entry.source === "string" &&
            Boolean(entry.source.trim()) &&
            typeof entry.quote === "string" &&
            Boolean(entry.quote.trim()),
        ),
    ) &&
    value.weeklyTrend.every(
      (row: unknown) =>
        isRecord(row) &&
        isInstant(row.start) &&
        isInstant(row.end) &&
        typeof row.label === "string" &&
        ["newApplications", "applied", "responded", "interview", "offer"].every((key) => isCount(row[key])),
    ) &&
    value.applications.every(
      (row: unknown) =>
        isRecord(row) &&
        isCount(row.id) &&
        isCount(row.num) &&
        typeof row.date === "string" &&
        typeof row.company === "string" &&
        typeof row.role === "string" &&
        typeof row.status === "string" &&
        typeof row.score === "number" &&
        Array.isArray(row.followups) &&
        row.followups.every((entry: unknown) => isRecord(entry) && isInstant(entry.date)),
    )
  );
}

function RangeSelector({ value, onChange }: { value: TimeRange; onChange: (range: TimeRange) => void }) {
  return (["4w", "8w", "all"] as const).map((range) => (
    <button
      key={range}
      type="button"
      aria-pressed={value === range}
      onClick={() => {
        if (value !== range) onChange(range);
      }}
      className={`text-xs px-3 py-1.5 rounded-[var(--radius-sm)] transition-colors ${value === range ? "bg-[var(--color-primary)] text-[var(--color-surface-raised)]" : "bg-[var(--color-divider)] text-[var(--color-text-soft)]"}`}
    >
      {range === "4w" ? "4周" : range === "8w" ? "8周" : "全部"}
    </button>
  ));
}

export default function AnalyticsPage() {
  const [snapshot, setSnapshot] = useState<AnalyticsSnapshot | null>(null);
  const [reportCount, setReportCount] = useState<number | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [timeRange, setTimeRange] = useState<TimeRange>("8w");
  const [attempt, setAttempt] = useState(0);
  const [perception, setPerception] = useState<Perception | null>(null);
  const [perceptionState, setPerceptionState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [report, setReport] = useState<Report | null>(null);
  const [reportError, setReportError] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const reportRequest = useRef<AbortController | null>(null);
  const loadRequest = useRef<AbortController | null>(null);

  function restartLoad(range: TimeRange = timeRange) {
    loadRequest.current?.abort();
    reportRequest.current?.abort();
    reportRequest.current = null;
    setReportBusy(false);
    setReport(null);
    setReportError("");
    setSnapshot(null);
    setLoadState("loading");
    setTimeRange(range);
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    loadRequest.current = controller;
    async function load() {
      try {
        const response = await fetch(`/api/analytics?range=${timeRange}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const json = await response.json();
        if (!response.ok || !json.success || !hasSnapshot(json.data) || json.data.range !== timeRange) {
          throw new Error(
            response.status === 401 ? "统计数据加载失败：登录已失效，请重新登录后重试。" : "统计数据加载失败，请重试。",
          );
        }
        if (!controller.signal.aborted) {
          setSnapshot(json.data);
          setLoadState("ready");
        }
        // The cumulative report count is a secondary note; never gate the analytics view on it.
        try {
          const reportsResponse = await fetch("/api/data/reports", { cache: "no-store", signal: controller.signal });
          const reportsJson = reportsResponse.ok ? await reportsResponse.json().catch(() => null) : null;
          if (!controller.signal.aborted) {
            setReportCount(Array.isArray(reportsJson?.data) ? reportsJson.data.length : null);
          }
        } catch { /* optional note */ }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(
            error instanceof Error && error.message.startsWith("统计数据加载失败")
              ? error.message
              : "统计数据加载失败，请重试。",
          );
          setLoadState("error");
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [timeRange, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadPerception() {
      try {
        const response = await fetch("/api/perception-events/summary", {
          cache: "no-store",
          signal: controller.signal,
        });
        const json = await response.json();
        if (!response.ok || !json.success || !json.data?.totals || !Array.isArray(json.data.daily))
          throw new Error("unavailable");
        if (!controller.signal.aborted) {
          setPerception(json.data);
          setPerceptionState("ready");
        }
      } catch {
        if (!controller.signal.aborted) setPerceptionState("unavailable");
      }
    }
    void loadPerception();
    return () => {
      controller.abort();
      reportRequest.current?.abort();
    };
  }, []);

  async function generateReport() {
    if (reportRequest.current || !snapshot || loadState !== "ready") return;
    const controller = new AbortController();
    reportRequest.current = controller;
    setReportBusy(true);
    setReport(null);
    setReportError("");
    try {
      const response = await fetch("/api/analytics/weekly-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: controller.signal,
      });
      const json = await response.json();
      if (
        !response.ok ||
        !json.success ||
        !hasStats(json.data?.stats) ||
        !hasPeriod(json.data?.period) ||
        typeof json.data.aiCommentary !== "string"
      )
        throw new Error("failed");
      if (!controller.signal.aborted) setReport(json.data);
    } catch {
      if (!controller.signal.aborted) {
        setReport(null);
        setReportError("周报生成失败，未生成成功周报。请重试。");
      }
    } finally {
      if (reportRequest.current === controller) {
        reportRequest.current = null;
        setReportBusy(false);
      }
    }
  }

  const followups = snapshot
    ? analyzeFollowUps(
        snapshot.applications.map((app) => ({ ...app, score: String(app.score) })),
        undefined,
        new Date(snapshot.asOf),
      ).entries
    : [];

  return (
    <div className="space-y-6">
      <PageHeading
        title="数据分析"
        meta="按真实记录核对求职进度"
        actions={<RangeSelector value={timeRange} onChange={restartLoad} />}
      />
      {loadState === "loading" && (
        <p role="status" className="text-sm text-[var(--color-muted)]">
          正在加载统计数据…
        </p>
      )}
      {loadState === "error" && (
        <PaperCard padding="md">
          <p role="alert" className="text-sm text-red-600">
            {loadError}
          </p>
          <WarmButton size="sm" className="mt-3" onClick={() => restartLoad()}>
            重试加载
          </WarmButton>
        </PaperCard>
      )}
      {loadState === "ready" && snapshot && (
        <>
          <p className="text-xs text-[var(--color-muted)]" aria-label="统计范围">
            {RANGE_LABELS[timeRange]}：{snapshot.period.start ? formatInstant(snapshot.period.start) : "最早有效记录"}{" "}
            至 {formatInstant(snapshot.period.end)}（北京时间）。 当前阶段按追踪记录日期筛选，共{" "}
            {snapshot.totalApplications} 条；账号共有 {snapshot.ownedApplications} 条。日期不足 {snapshot.unknownDates}{" "}
            条，状态未知 {snapshot.unknownStatuses} 条。
            {reportCount !== null ? ` 账号累计评估报告 ${reportCount} 份（按报告数统计，独立于投递当前阶段）。` : ""}
          </p>
          {snapshot.ownedApplications === 0 && (
            <div className="py-8 text-center space-y-3">
              <BarChart3 size={24} className="mx-auto text-[var(--color-primary)]" />
              <HandwritingTitle as="h2">还没有数据</HandwritingTitle>
              <p className="text-sm text-[var(--color-muted)]">开始评估和投递后，这里会展示真实的求职进度。</p>
            </div>
          )}
          {snapshot.ownedApplications > 0 && snapshot.totalApplications === 0 && (
            <p className="text-sm text-[var(--color-muted)]">
              所选追踪记录日期范围内没有追踪记录，可切换“全部”查看更早数据。
            </p>
          )}

          <PaperCard padding="md">
            <h2 className="font-bold flex items-center gap-2 mb-3">
              <TrendingUp size={18} />
              当前阶段分布
            </h2>
            <p className="text-xs text-[var(--color-muted)] mb-3">
              每条投递只计入当前一个阶段，占比分母为所选追踪记录日期范围内的 {snapshot.totalApplications} 条记录。本表「已评估」指投递当前状态；已生成报告但投递已推进或未进入追踪的记录不计入本表（首页「已评估报告」按报告数统计）。独立的 Offer 记录若不把投递推进到「已获 Offer」，不会计入本表（首页「Offer 记录」会包含这类记录）。
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label="当前阶段分布">
                <thead>
                  <tr className="text-left text-[var(--color-muted)]">
                    <th scope="col" className="py-2">
                      当前阶段
                    </th>
                    <th scope="col">记录数</th>
                    <th scope="col">占比</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.currentDistribution.map((item) => (
                    <tr key={item.stage} className="border-t border-[var(--color-divider)]">
                      <th scope="row" className="py-3 text-left">
                        <StatusTag status={item.stage} size="sm" />
                      </th>
                      <td>{item.count}</td>
                      <td>{item.share}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PaperCard>

          <div className="grid gap-6 lg:grid-cols-2">
            <PaperCard padding="md">
              <h2 className="font-bold mb-3">有事件证据的历史到达</h2>
              <p className="text-xs text-[var(--color-muted)] mb-3">
                按所选期间内发生的阶段事件统计，包含更早创建的投递。同一投递同一阶段去重；不倒推前序阶段。占比分母为账号全部{" "}
                {snapshot.historicalReach.population} 条投递，属于覆盖率，并非转化率。
              </p>
              <table className="w-full text-sm" aria-label="有事件证据的历史到达">
                <thead>
                  <tr className="text-left text-[var(--color-muted)]">
                    <th scope="col" className="py-2">
                      到达阶段
                    </th>
                    <th scope="col">投递数</th>
                    <th scope="col">覆盖率</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.historicalReach.stages.map((item) => (
                    <tr key={item.stage} className="border-t border-[var(--color-divider)]">
                      <th scope="row" className="py-2 text-left">
                        <StatusTag status={item.stage} size="sm" />
                      </th>
                      <td>{item.count}</td>
                      <td>{item.share}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-[var(--color-muted)] mt-3">
                {snapshot.historicalReach.unknownApplications} 条投递缺少可用阶段事件，历史到达资料不足。
              </p>
            </PaperCard>
            <PaperCard padding="md">
              <h2 className="font-bold mb-3">拒绝原因</h2>
              <p className="text-xs text-[var(--color-muted)] mb-3">
                所选追踪记录日期范围内当前拒绝 {snapshot.rejections.total} 条；其中 {snapshot.rejections.unknown}{" "}
                条没有明确来源的拒因，资料不足。
              </p>
              {snapshot.rejections.reasons.length === 0 ? (
                <p className="text-sm text-[var(--color-muted)]">暂无有来源的拒绝原因，不据此推断拒绝模式。</p>
              ) : (
                <ul className="space-y-3">
                  {snapshot.rejections.reasons.map((item) => (
                    <li key={item.reason} className="border-b border-[var(--color-divider)] pb-2">
                      <p className="text-sm">
                        {item.reason}：{item.count} 条
                      </p>
                      <details className="text-xs text-[var(--color-muted)] mt-1">
                        <summary>查看来源记录</summary>
                        <p>投递 ID：{item.applicationIds.join("、")}</p>
                        <ul className="mt-2 space-y-3">
                          {item.evidence.map((entry) => (
                            <li
                              key={`${entry.kind}:${entry.id}`}
                              className="border-l-2 border-[var(--color-border)] pl-3"
                            >
                              <p className="font-medium">
                                记忆事实 #{entry.id}
                              </p>
                              <p>来源：{entry.source}</p>
                              <blockquote className="mt-1 whitespace-pre-wrap text-[var(--color-text-soft)]">
                                {entry.quote}
                              </blockquote>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </PaperCard>
          </div>

          <PaperCard padding="md">
            <h2 className="font-bold mb-3">{RANGE_LABELS[timeRange]}趋势</h2>
            <p className="text-xs text-[var(--color-muted)] mb-3">
              新增追踪按记录日期；阶段到达按事件发生时间，同一投递每阶段每桶去重。相邻桶左闭右开，最后一桶含统计截止时刻；仅日期记录按北京时间零点。
            </p>
            {snapshot.weeklyTrend.length > 0 && (
              <div className="h-52" aria-hidden="true">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={snapshot.weeklyTrend}>
                    <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                    <YAxis allowDecimals={false} width={28} />
                    <ReTooltip />
                    <Legend />
                    <Bar dataKey="newApplications" name="新增追踪" fill="var(--color-primary-muted)" />
                    <Bar dataKey="applied" name="实际投递" fill="var(--color-primary-soft)" />
                    <Bar dataKey="interview" name="进入面试" fill="#94a3b8" />
                    <Bar dataKey="offer" name="收到 Offer" fill="var(--color-primary)" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-xs" aria-label="时间范围趋势">
                <thead>
                  <tr className="text-left text-[var(--color-muted)]">
                    <th scope="col" className="py-2">
                      北京时间范围
                    </th>
                    <th scope="col">新增追踪</th>
                    <th scope="col">实际投递</th>
                    <th scope="col">获得回复</th>
                    <th scope="col">进入面试</th>
                    <th scope="col">收到 Offer</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.weeklyTrend.map((row) => (
                    <tr key={row.start} className="border-t border-[var(--color-divider)]">
                      <th scope="row" className="py-2 text-left font-normal">
                        {row.label}
                      </th>
                      <td>{row.newApplications}</td>
                      <td>{row.applied}</td>
                      <td>{row.responded}</td>
                      <td>{row.interview}</td>
                      <td>{row.offer}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PaperCard>

          <PaperCard padding="md">
            <h2 className="font-bold mb-3 flex items-center gap-2">
              <Calendar size={18} />
              最近7天摘要
            </h2>
            <p className="text-xs text-[var(--color-muted)] mb-3">
              独立七日窗口：{formatInstant(snapshot.week.period.start)} 至 {formatInstant(snapshot.week.period.end)}
              （北京时间），与上方范围选择分别展示；阶段成果只认本期事件，面试按已安排的面试时间统计。
            </p>
            <table className="w-full text-sm" aria-label="最近7天摘要">
              <thead>
                <tr className="text-left text-[var(--color-muted)]">
                  <th scope="col" className="py-2">
                    指标
                  </th>
                  <th scope="col">最近7天</th>
                  <th scope="col">前7天</th>
                </tr>
              </thead>
              <tbody>
                {WEEK_METRICS.map(([key, label]) => (
                  <tr key={key} className="border-t border-[var(--color-divider)]">
                    <th scope="row" className="py-2 text-left font-normal">
                      {label}
                    </th>
                    <td>{snapshot.week.stats[key]}</td>
                    <td>{snapshot.previousWeek.stats[key]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-[var(--color-muted)] mt-3">
              没有行业平均或可验证预测依据，暂不判断回复率优劣或预计收到 Offer 的日期。
            </p>
          </PaperCard>

          <PaperCard padding="md">
            <h2 className="font-bold mb-3 flex items-center gap-2">
              <Sparkles size={16} />
              AI 周报
            </h2>
            <p className="text-xs text-[var(--color-muted)] mb-3">
              基于服务端重新核对的最近7天记录生成建议；统计数字由确定性计算提供。
            </p>
            <WarmButton
              variant="soft"
              size="sm"
              disabled={reportBusy || snapshot.ownedApplications === 0}
              onClick={() => void generateReport()}
            >
              {reportBusy ? "正在生成周报…" : "生成 AI 周报"}
            </WarmButton>
            {reportError && (
              <p role="alert" className="text-sm text-red-600 mt-3">
                {reportError}
              </p>
            )}
            {report && (
              <section aria-label="AI 周报结果" className="mt-4 space-y-3">
                <p className="text-xs text-[var(--color-muted)]">
                  周报周期：{formatInstant(report.period.start)} 至 {formatInstant(report.period.end)}（北京时间）
                </p>
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 text-sm">
                  {WEEK_METRICS.map(([key, label]) => (
                    <div key={key}>
                      <dt className="text-[var(--color-muted)]">{label}</dt>
                      <dd className="font-bold">{report.stats[key]}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-sm whitespace-pre-wrap">{report.aiCommentary}</p>
                <p className="text-sm text-[var(--color-muted)]">{report.encouragement}</p>
              </section>
            )}
          </PaperCard>

          {followups.length > 0 && (
            <PaperCard padding="md">
              <h2 className="font-bold mb-3 flex items-center gap-2">
                <Bell size={18} />
                跟进提醒（所选记录日期范围）
              </h2>
              <ul className="space-y-2">
                {followups.map((entry) => (
                  <li
                    key={entry.num}
                    className="flex flex-wrap justify-between gap-2 rounded-[var(--radius-sm)] bg-[var(--color-primary-muted)] p-3 text-sm"
                  >
                    <span>
                      {entry.company} · {entry.role} · 已过 {entry.daysSinceApplication} 天
                    </span>
                    <span>
                      {URGENCY_LABELS[entry.urgency]}
                      {entry.nextFollowupDate ? ` · 建议日期 ${entry.nextFollowupDate}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </PaperCard>
          )}
        </>
      )}

      {perceptionState === "ready" && perception && (
        <PaperCard padding="md">
          <h2 className="font-bold mb-3 flex items-center gap-2">
            <Shield size={16} />
            信任特征感知（独立近30天）
          </h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {PERCEPTION_METRICS.map((metric) => (
              <div key={metric} className="rounded-[var(--radius-sm)] border border-[var(--color-border)] p-3">
                <p className="text-xs text-[var(--color-muted)]">{PERCEPTION_LABELS[metric]}</p>
                <p className="text-lg font-bold">{perception.totals[metric] ?? 0}</p>
              </div>
            ))}
          </div>
          {perception.daily.length > 0 ? (
            <div className="h-44 mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={Array.from(new Set(perception.daily.map((item) => item.day)))
                    .sort()
                    .map((day) => {
                      const row: Record<string, string | number> = { day };
                      for (const metric of PERCEPTION_METRICS)
                        row[metric] =
                          perception.daily.find((item) => item.day === day && item.metric === metric)?.count || 0;
                      return row;
                    })}
                >
                  <XAxis dataKey="day" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} />
                  <ReTooltip />
                  <Legend />
                  {PERCEPTION_METRICS.map((metric, index) => (
                    <Line
                      key={metric}
                      dataKey={metric}
                      name={PERCEPTION_LABELS[metric]}
                      stroke={PERCEPTION_COLORS[index]}
                      dot={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-xs text-[var(--color-muted)] mt-3">近30天暂无感知事件记录。</p>
          )}
        </PaperCard>
      )}
      {perceptionState === "unavailable" && (
        <p className="text-xs text-[var(--color-muted)]">信任特征感知暂时不可用，不影响投递统计的独立加载。</p>
      )}
    </div>
  );
}
