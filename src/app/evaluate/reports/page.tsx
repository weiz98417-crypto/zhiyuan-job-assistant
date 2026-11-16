"use client";

import { Suspense, useState, useEffect, useMemo, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  Search,
  FileText,
  ExternalLink,
  Trash2,
  X,
  Filter,
  ArrowUpDown,
  Download,
  CheckCircle,
} from "lucide-react";
import { ScoreBadge } from "@/components/design";
import { PageHeading, SearchInput } from "@/components/ui/workbench-primitives";
import { Button, Card, CardContent } from "@/components/ui";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel } from "@/components/ui/overlay";
import { StaggerList, StaggerItem } from "@/components/design/PageTransition";
import ReportBlocks from "@/components/ReportBlocks";
import db from "@/lib/db";
import { clearJDReportId } from "@/lib/jd-storage";
import { normalizeReportBlocks, normalizeReportScores, parseJsonValue } from "@/lib/report-normalize";
import { fivePointScoreOrZero, isFivePointScore } from "@/lib/score-scale";
import { validReportNumber, readReportContent, readReportKeywords } from "@/lib/report-content";
import type { EvaluationReport } from "@/types";

type SortMode = "date-desc" | "date-asc" | "score-desc" | "score-asc";

const SORT_LABELS: Record<SortMode, string> = {
  "date-desc": "最新",
  "date-asc": "最早",
  "score-desc": "评分高→低",
  "score-asc": "评分低→高",
};

const SCORE_FILTERS = [
  { label: "4.5+", min: 4.5 },
  { label: "4.0+", min: 4.0 },
  { label: "3.5+", min: 3.5 },
  { label: "<3.5", min: 0, max: 3.5 },
];

const TIME_FILTERS = [
  { label: "最近 7 天", days: 7 },
  { label: "最近 30 天", days: 30 },
  { label: "全部", days: 0 },
];

export default function ReportsPage() {
  return <Suspense fallback={<p role="status">正在加载报告…</p>}><ReportsPageInner /></Suspense>;
}

function mapReport(r: Record<string, unknown>): EvaluationReport {
  const storedBlocks = parseJsonValue(r.blocks_json, {});
  return {
    id: Number(r.id), reportNum: Number(r.report_num), date: String(r.date || ""),
    company: String(r.company || ""), role: String(r.role || ""), archetype: String(r.archetype || ""),
    overallScore: r.overall_score as number, legitimacy: String(r.legitimacy || ""),
    blocks: normalizeReportBlocks(storedBlocks), keywords: readReportKeywords(r.keywords_json),
    salaryDataSource: typeof r.salary_data_source === "string" ? r.salary_data_source : undefined,
    scores: normalizeReportScores(storedBlocks), createdAt: new Date(String(r.created_at || r.date)),
  };
}

function ReportsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedReport = searchParams.get("report");
  const [reports, setReports] = useState<EvaluationReport[]>([]);
  const [search, setSearch] = useState("");
  const [scoreMin, setScoreMin] = useState<number | null>(null);
  const [scoreMax, setScoreMax] = useState<number | null>(null);
  const [timeDays, setTimeDays] = useState<number>(0);
  const [sort, setSort] = useState<SortMode>("date-desc");
  const [loadedDetail, setLoadedDetail] = useState<{ target: string; report?: EvaluationReport; error?: string; missingBlocks?: string[] } | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  const detail = loadedDetail?.target === requestedReport ? loadedDetail : null;
  const selectedReport = detail?.report || null;
  const setSelectedReport = (report: EvaluationReport | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (report?.reportNum) params.set("report", String(report.reportNum));
    else params.delete("report");
    router.push(`/evaluate/reports${params.size ? `?${params}` : ""}`);
  };
  const [deleteConfirm, setDeleteConfirm] = useState<EvaluationReport | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [trackerStatus, setTrackerStatus] = useState<"idle" | "saving" | "error">("idle");
  const [trackedReportNums, setTrackedReportNums] = useState<Set<number>>(new Set());

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/data/applications", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) return;
      const json = await response.json().catch(() => ({}));
      if (!json.success || !Array.isArray(json.data)) return;
      const nums = new Set<number>();
      for (const row of json.data as Array<Record<string, unknown>>) {
        const reportPath = String(row.report_path || row.reportPath || "");
        const pathMatch = reportPath.match(/[?&]report=(\d+)/);
        if (pathMatch) nums.add(Number(pathMatch[1]));
        const noteMatch = String(row.notes || "").match(/Report\s*#(\d+)/i);
        if (noteMatch) nums.add(Number(noteMatch[1]));
      }
      if (!cancelled) setTrackedReportNums(nums);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const loadReports = useCallback(async () => {
    try {
      setLoadError(false);
      const res = await fetch("/api/data/reports", { cache: "no-store" });
      if (!res.ok) throw new Error("server load failed");
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setReports(json.data.map(mapReport));
        return;
      }
      throw new Error("server response failed");
    } catch {
      setLoadError(true);
      setReports([]);
    }
  }, []);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  useEffect(() => {
    if (requestedReport === null) return;
    const controller = new AbortController();
    let cancelled = false;
    if (!validReportNumber(requestedReport)) {
      setLoadedDetail({ target: requestedReport, error: "报告编号无效，请返回报告列表选择。" });
      return;
    }
    setLoadedDetail({ target: requestedReport });
    void fetch(`/api/data/reports/${requestedReport}`, { cache: "no-store", signal: controller.signal }).then(async (response) => {
      const json = await response.json();
      if (!response.ok || !json.success || !json.data) throw new Error(json.error || "报告读取失败，请重试。");
      if (Number(json.data.report_num) !== Number(requestedReport)) throw new Error("报告身份不一致，请重试。");
      const content = readReportContent(json.data.blocks_json);
      if (!cancelled) setLoadedDetail({ target: requestedReport, report: mapReport(json.data), missingBlocks: content.missingBlocks });
    }).catch((error) => {
      if (!cancelled) setLoadedDetail({ target: requestedReport, error: error instanceof Error ? error.message : "报告读取失败，请重试。" });
    });
    return () => { cancelled = true; controller.abort(); };
  }, [requestedReport, detailRetry]);

  const filtered = useMemo(() => {
    let result = [...reports];
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      result = result.filter(
        (r) =>
          r.company.toLowerCase().includes(q) ||
          r.role.toLowerCase().includes(q) ||
          r.keywords.some((k) => k.toLowerCase().includes(q))
      );
    }
    if (scoreMin != null) {
      result = result.filter((r) => isFivePointScore(r.overallScore) && r.overallScore >= scoreMin);
    }
    if (scoreMax != null) {
      result = result.filter((r) => isFivePointScore(r.overallScore) && r.overallScore < scoreMax);
    }
    if (timeDays > 0) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - timeDays);
      result = result.filter((r) => new Date(r.date) >= cutoff);
    }
    switch (sort) {
      case "date-desc":
        result.sort((a, b) => b.date.localeCompare(a.date));
        break;
      case "date-asc":
        result.sort((a, b) => a.date.localeCompare(b.date));
        break;
      case "score-desc":
        result.sort((a, b) => fivePointScoreOrZero(b.overallScore) - fivePointScoreOrZero(a.overallScore));
        break;
      case "score-asc":
        result.sort((a, b) => fivePointScoreOrZero(a.overallScore) - fivePointScoreOrZero(b.overallScore));
        break;
    }
    return result;
  }, [reports, search, scoreMin, scoreMax, timeDays, sort]);

  const handleDelete = async () => {
    if (!deleteConfirm || !deleteConfirm.reportNum) return;
    const reportNum = deleteConfirm.reportNum;
    const reportId = deleteConfirm.id;
    const res = await fetch(`/api/data/reports/${reportNum}`, { method: "DELETE" });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      console.error("[reports] delete failed:", json.error || res.statusText);
      return;
    }
    if (reportId != null) {
      await db.reports.delete(reportId);
    } else {
      const local = await db.reports.where("reportNum").equals(reportNum).first();
      if (local?.id != null) await db.reports.delete(local.id);
    }

    // Cascade: unset reportId on associated JDs
    const linkedJds = await db.jds.where("reportId").equals(reportNum).toArray();
    for (const jd of linkedJds) {
      if (jd.id != null) await clearJDReportId(jd.id);
    }

    setDeleteConfirm(null);
    setSelectedReport(null);
    setReports((prev) => prev.filter((report) => report.reportNum !== reportNum));
    loadReports();
  };

  const handleAddToTracker = async (report: EvaluationReport) => {
    if (!report.reportNum) return;
    if (!isFivePointScore(report.overallScore)) {
      setTrackerStatus("error");
      return;
    }
    setTrackerStatus("saving");
    try {
      const num = report.reportNum;
      const today = new Date().toISOString().slice(0, 10);
      const reportPath = `/api/reports/${report.reportNum}/pdf`;
      const notes = `Archetype: ${report.archetype || "unknown"}; Report #${report.reportNum}`;
      const app = {
        num,
        date: today,
        company: report.company || "未知公司",
        role: report.role || "未知岗位",
        score: report.overallScore,
        status: "evaluated",
        pdfGenerated: true,
        reportPath,
        notes,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const res = await fetch("/api/data/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportNum: app.num,
          date: app.date,
          company: app.company,
          role: app.role,
          score: app.score,
          status: app.status,
          pdf_generated: app.pdfGenerated ? 1 : 0,
          report_path: app.reportPath || "",
          notes: app.notes || "",
          source: "reports_page",
          metadata: { archetype: report.archetype || "unknown", reportNum: report.reportNum },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !json.data?.id) throw new Error(json.error || "server application write failed");

      setTrackedReportNums((current) => new Set(current).add(report.reportNum));
      setTrackerStatus("idle");
      setSelectedReport(null);
      router.push("/tracker");
    } catch (error) {
      console.error("[reports] add to tracker failed:", error);
      setTrackerStatus("error");
    }
  };

  const hasFilters = scoreMin != null || scoreMax != null || timeDays > 0;

  return (
    <div className="">
      {/* Header */}
      <div className="mb-6">
        <PageHeading as="h2" meta="浏览和管理所有评估历史" title="评估报告" />
      </div>
      {loadError && <div role="alert" className="mb-4 text-sm text-red-600">报告列表加载失败。<button onClick={() => void loadReports()}>重试加载列表</button></div>}
      {requestedReport !== null && !selectedReport && <div className="mb-4 rounded border p-4">
        {detail?.error ? <><p role="alert">{detail.error}</p><button onClick={() => setDetailRetry((value) => value + 1)}>重试读取报告</button><button onClick={() => setSelectedReport(null)}>返回报告列表</button></> : <p role="status">正在读取报告 #{requestedReport}…</p>}
      </div>}

      {/* Search */}
      <div className="flex items-center gap-3 mb-4">
        <SearchInput value={search} onChange={setSearch} placeholder="搜索公司、职位、关键词..." />
      </div>

      {/* Filter + Sort row */}
      <div className="flex items-center gap-2 mb-6 flex-wrap">
        <span className="text-xs text-[var(--color-muted)] flex items-center gap-1">
          <Filter size={12} /> 评分：
        </span>
        {SCORE_FILTERS.map((f) => {
          const active = scoreMin === f.min && (scoreMax ?? null) === (f.max ?? null);
          return (
            <button
              key={f.label}
              onClick={() => {
                if (active) { setScoreMin(null); setScoreMax(null); }
                else { setScoreMin(f.min); setScoreMax(f.max ?? null); }
              }}
              className={`text-xs px-2 py-1 rounded-full transition-colors ${
                active
                  ? "bg-[var(--color-primary)] text-white"
                  : "bg-[var(--color-primary-muted)] text-[var(--color-text-soft)] hover:bg-[var(--color-divider)]"
              }`}
            >
              {f.label}
            </button>
          );
        })}
        <span className="text-[var(--color-divider)]">|</span>
        <span className="text-xs text-[var(--color-muted)] flex items-center gap-1">
          时间：
        </span>
        {TIME_FILTERS.map((f) => (
          <button
            key={f.label}
            onClick={() => setTimeDays(timeDays === f.days ? 0 : f.days)}
            className={`text-xs px-2 py-1 rounded-full transition-colors ${
              timeDays === f.days
                ? "bg-[var(--color-primary)] text-white"
                : "bg-[var(--color-primary-muted)] text-[var(--color-text-soft)] hover:bg-[var(--color-divider)]"
            }`}
          >
            {f.label}
          </button>
        ))}
        {hasFilters && (
          <button
            onClick={() => { setScoreMin(null); setScoreMax(null); setTimeDays(0); }}
            className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] underline"
          >
            清除筛选
          </button>
        )}
      </div>

      {/* Sort toggle */}
      <div className="flex items-center gap-1 mb-4">
        <ArrowUpDown size={12} className="text-[var(--color-muted)]" />
        {(["date-desc", "score-desc", "date-asc", "score-asc"] as SortMode[]).map((mode) => (
          <button
            key={mode}
            onClick={() => setSort(mode)}
            className={`text-xs px-2 py-1 rounded transition-colors ${
              sort === mode
                ? "bg-[var(--color-primary-muted)] text-[var(--color-primary)] font-medium"
                : "text-[var(--color-muted)] hover:text-[var(--color-text)]"
            }`}
          >
            {SORT_LABELS[mode]}
          </button>
        ))}
      </div>

      {/* Empty state */}
      {!loadError && filtered.length === 0 && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="text-center py-20"
        >
          <div className="w-16 h-16 mx-auto rounded-full bg-[var(--color-primary-muted)] flex items-center justify-center mb-4">
            {search || hasFilters ? (
              <Search size={28} className="text-[var(--color-muted)]" />
            ) : (
              <FileText size={28} className="text-[var(--color-muted)]" />
            )}
          </div>
          <p className="text-[var(--color-text)] font-medium mb-2">
            {search || hasFilters
              ? "没有找到匹配的报告"
              : "还没有评估报告"}
          </p>
          <p className="text-sm text-[var(--color-muted)] mb-4">
            {search || hasFilters
              ? "试试其他关键词或清除筛选"
              : "去评估一个职位，生成第一份报告"}
          </p>
          {!search && !hasFilters && (
            <Button variant="secondary" size="sm" onClick={() => router.push("/evaluate")}>
              去评估
            </Button>
          )}
        </motion.div>
      )}

      {/* Report Card Grid */}
      <StaggerList className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {filtered.map((report) => (
          <StaggerItem key={report.id}>
            <div onClick={() => setSelectedReport(report)} className="cursor-pointer">
              <Card className="transition-transform hover:-translate-y-0.5">
                <CardContent>
                <div className="flex items-start justify-between mb-2">
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-[var(--color-text)] truncate">
                      {report.company}
                    </h3>
                    <p className="text-sm text-[var(--color-text-soft)] truncate mt-0.5">
                      {report.role}
                    </p>
                  </div>
                  <ScoreBadge score={report.overallScore} size="sm" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteConfirm(report);
                    }}
                    className="ml-1 p-1 rounded-[var(--radius-sm)] text-[var(--color-muted)] hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/20"
                    title="删除报告"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <div className="flex items-center gap-2 mb-1.5">
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-primary-muted)] text-[var(--color-text-soft)]">
                    {report.archetype}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[10px] text-[var(--color-muted)]">
                  <span>{report.date}</span>
                  <div className="flex items-center gap-1">
                    {report.legitimacy && (
                      <span className={`px-1 py-0.5 rounded ${
                        report.legitimacy.includes("T1") || report.legitimacy.includes("T2")
                          ? "text-emerald-500"
                          : "text-yellow-500"
                      }`}>
                        {report.legitimacy}
                      </span>
                    )}
                  </div>
                </div>
                </CardContent>
              </Card>
            </div>
          </StaggerItem>
        ))}
      </StaggerList>

      {/* Detail Sheet(浮层 kit,任务 3.2) */}
      {selectedReport && (
      <Sheet open onOpenChange={(open) => { if (!open) setSelectedReport(null); }}>
        <SheetContent side="right" className="w-full max-w-lg xl:max-w-2xl overflow-y-auto">
          <div className="p-6">
                {/* Header */}
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <p className="text-xs text-[var(--color-muted)]">
                      {selectedReport.date} · {selectedReport.archetype}
                    </p>
                    <h3 className="font-[family-name:var(--font-display)] text-xl font-bold text-[var(--color-text)]">
                      {selectedReport.company} — {selectedReport.role}
                    </h3>
                    <div className="flex items-center gap-3 mt-1">
                      <ScoreBadge score={selectedReport.overallScore} size="md" />
                      <span className="text-xs text-[var(--color-muted)]">
                        {selectedReport.legitimacy}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setDeleteConfirm(selectedReport)}
                      className="p-1.5 rounded-[var(--radius-sm)] hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/20 text-[var(--color-muted)]"
                      title="删除报告"
                    >
                      <Trash2 size={17} />
                    </button>
                    <button
                      onClick={() => setSelectedReport(null)}
                      aria-label="关闭报告"
                      className="p-1.5 rounded-[var(--radius-sm)] hover:bg-[var(--color-primary-muted)] text-[var(--color-muted)]"
                    >
                      <X size={18} />
                    </button>
                  </div>
                </div>

                {/* A-G Blocks */}
                {Boolean(detail?.missingBlocks?.length) && <p role="status" className="mb-3 text-sm text-amber-700">报告正文不完整，缺少 {detail!.missingBlocks!.map((key) => key.toUpperCase()).join("、")} 板块；当前仅展示已有正文。</p>}
                <ReportBlocks report={selectedReport} />

                {/* Actions */}
                <div className="flex items-center gap-2 pt-6 mt-4 border-t border-[var(--color-divider)]">
                  <a
                    href={`/api/reports/${selectedReport.reportNum}/pdf`}
                    download
                    className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
                  >
                    <Download size={12} />
                    下载 PDF
                  </a>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteConfirm(selectedReport)}
                  >
                    <Trash2 size={12} className="mr-1" />
                    删除报告
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleAddToTracker(selectedReport)}
                    disabled={trackedReportNums.has(selectedReport.reportNum) || trackerStatus === "saving"}
                  >
                    <CheckCircle size={12} className="mr-1" />
                    {trackedReportNums.has(selectedReport.reportNum)
                      ? "已在追踪中"
                      : trackerStatus === "saving" ? "加入中..." : "加入追踪"}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSelectedReport(null);
                      router.push("/evaluate/jds");
                    }}
                  >
                    <ExternalLink size={12} className="mr-1" />
                    查看 JD 库
                  </Button>
                </div>
                {trackerStatus === "error" && (
                  <p className="mt-2 text-xs text-red-500">
                    加入追踪失败，请稍后重试。
                  </p>
                )}
          </div>
        </SheetContent>
      </Sheet>
      )}

      {/* Delete Confirmation(浮层 kit) */}
      {deleteConfirm && (
      <AlertDialog open onOpenChange={(open) => { if (!open) setDeleteConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogTitle>确认删除</AlertDialogTitle>
          <AlertDialogDescription>
            确定删除该评估报告？关联的 JD 记录不受影响，但会解除关联。
          </AlertDialogDescription>
          <div className="flex items-center gap-2 justify-end">
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={handleDelete}>
              确认删除
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      )}
    </div>
  );
}
