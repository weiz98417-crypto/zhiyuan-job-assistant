"use client";

import { resolveReportDetailUrl } from "@/lib/report-links";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { isApplicationStatus } from "@/lib/application-status";
import { motion, AnimatePresence } from "framer-motion";
import {
  Filter,
  ArrowUpDown,
  Grid3X3,
  List,
  Layers,
  Download,
  ChevronDown,
  X,
  Calendar,
  Info,
  ExternalLink,
  GripVertical,
  Send,
  MessageSquare,
  ClipboardList,
  Handshake,
  RotateCcw,
  Ban,
} from "lucide-react";
import {
  HandwritingTitle,
  WarmButton,
  PaperCard,
  ScoreBadge,
  StatusTag,
} from "@/components/design";
import { StaggerList, StaggerItem } from "@/components/design/PageTransition";
import { PageHeading, SearchInput } from "@/components/ui/workbench-primitives";
import LandingCelebration from "@/components/tracker/LandingCelebration";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/overlay";
import { exportApplicationsMD, downloadAsFile } from "@/lib/exporters";
import type { Application, ApplicationStatus, InterviewRound } from "@/types";
import { STATUS_LABELS, STATUS_ORDER } from "@/types";

type ViewMode = "list" | "grouped" | "kanban";

type TrackerNextAction = {
  id: string;
  label: string;
  status?: ApplicationStatus;
  note?: string;
  variant?: "primary" | "soft" | "ghost";
  icon: typeof Send;
  run?: (app: Application) => void | Promise<void>;
};

function serverApplicationToClient(row: Record<string, unknown>): Application {
  const created = row.created_at || row.createdAt || row.date || new Date().toISOString();
  const updated = row.updated_at || row.updatedAt || created;
  return {
    id: typeof row.id === "number" ? row.id : Number(row.id || 0),
    num: Number(row.num || row.report_num || row.id || 0),
    date: String(row.date || String(created).slice(0, 10)),
    company: String(row.company || ""),
    role: String(row.role || ""),
    score: Number(row.score || 0),
    status: String(row.status || "evaluated") as ApplicationStatus,
    pdfGenerated: Boolean(row.pdf_generated || row.pdfGenerated),
    reportPath: String(row.report_path || row.reportPath || ""),
    notes: String(row.notes || ""),
    url: String(row.source_url || row.url || ""),
    interviews: Array.isArray(row.interviews) ? row.interviews : [],
    reminders: Array.isArray(row.reminders) ? row.reminders : [],
    createdAt: new Date(String(created)),
    updatedAt: new Date(String(updated)),
  };
}

async function patchApplicationStatus(input: {
  id: number;
  status: ApplicationStatus;
  note?: string;
  source?: string;
}): Promise<Application> {
  const res = await fetch("/api/data/applications", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success || !json.data?.id) {
    throw new Error(json.error || "application status update failed");
  }
  return serverApplicationToClient(json.data);
}

export default function TrackerPage() {
  return <Suspense fallback={<p role="status">正在加载投递…</p>}><TrackerPageInner /></Suspense>;
}
function localDateTime(date = new Date()) { return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); }
function TrackerPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedStatus = searchParams.get("status");
  const statusFilter = requestedStatus && isApplicationStatus(requestedStatus) ? requestedStatus : "all";
  const setStatusFilter = (status: ApplicationStatus | "all") => {
    const params = new URLSearchParams(searchParams.toString());
    if (status === "all") params.delete("status"); else params.set("status", status);
    router.push(`/tracker${params.size ? `?${params}` : ""}`);
  };
  useEffect(() => {
    if (requestedStatus !== null && !isApplicationStatus(requestedStatus)) {
      const params = new URLSearchParams(searchParams.toString()); params.delete("status");
      router.replace(`/tracker${params.size ? `?${params}` : ""}`);
    }
  }, [requestedStatus, router, searchParams]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"date" | "score" | "company">("date");
  const [sortAsc, setSortAsc] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mounted, setMounted] = useState(false);
  const [detailApp, setDetailApp] = useState<Application | null>(null);
  const [dragOverStatus, setDragOverStatus] = useState<ApplicationStatus | null>(null);
  const [showInterviewModal, setShowInterviewModal] = useState<Application | null>(null);
  const [reminderForm, setReminderForm] = useState<{ app: Application; requestId: string; dueAt: string; title: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [openStatusMenuId, setOpenStatusMenuId] = useState<number | null>(null);
  const [landingCelebration, setLandingCelebration] = useState<{ company: string; role: string } | null>(null);
  const [interviewForm, setInterviewForm] = useState<InterviewRound>({
    round: 1,
    date: localDateTime(),
  });

  useEffect(() => {
    loadData();
  }, []);

  async function loadData() {
    try {
      setLoadError(null);
      const res = await fetch("/api/data/applications?limit=500", { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !Array.isArray(json.data)) {
        throw new Error(json.error || "application load failed");
      }
      setApplications(json.data.map(serverApplicationToClient));
    } catch (error) {
      console.error("[tracker] load failed:", error);
      setLoadError(error instanceof Error ? error.message : "load failed");
      setApplications([]);
    } finally {
      setMounted(true);
    }
  }

  const filtered = applications
    .filter((a) => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        return (
          a.company.toLowerCase().includes(q) ||
          a.role.toLowerCase().includes(q)
        );
      }
      return true;
    })
    .sort((a, b) => {
      let cmp = 0;
      if (sortBy === "date") cmp = a.date.localeCompare(b.date);
      else if (sortBy === "score") cmp = a.score - b.score;
      else if (sortBy === "company") cmp = a.company.localeCompare(b.company, "zh");
      return sortAsc ? cmp : -cmp;
    });

  const grouped = STATUS_ORDER.map((status) => ({
    status,
    apps: filtered.filter((a) => a.status === status),
  })).filter((g) => g.apps.length > 0);

  const kanbanColumns = STATUS_ORDER.map((status) => ({
    status,
    apps: filtered.filter((a) => a.status === status),
    count: filtered.filter((a) => a.status === status).length,
  }));

  const toggleSelect = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const updateStatus = async (app: Application, status: ApplicationStatus) => {
    // If moving to interview, auto-add interview round
    if (status === "interview" && (!app.interviews || app.interviews.length === 0)) {
      addInterviewRound(app);
      return;
    }
    if (!app.id) return;
    setUpdatingId(app.id);
    try {
      const updated = await patchApplicationStatus({ id: app.id, status, source: "tracker_page" });
      setApplications((prev) => prev.map((item) => item.id === updated.id ? updated : item));
      // 上岸时刻(任务 5.1):投递旅程走到「已获 Offer」时呈现庆祝态。
      if (status === "offer" && app.status !== "offer") {
        setLandingCelebration({ company: updated.company || app.company, role: updated.role || app.role });
      }
      setDetailApp((current) => current?.id === updated.id ? updated : current);
      setActionError(null);
    } catch (error) {
      console.error("[tracker] status update failed:", error);
      setActionError(error instanceof Error ? error.message : "status update failed");
    } finally {
      setUpdatingId(null);
    }
  };

  const openAgentForApplication = (app: Application, intent: string) => {
    const params = new URLSearchParams({
      newSession: "1",
      intent,
      applicationId: String(app.id || ""),
    });
    const reportUrl = resolveReportDetailUrl(app.reportPath || "");
    if (reportUrl) params.set("reportNum", new URL(reportUrl, window.location.origin).searchParams.get("report")!);
    if (app.company) params.set("company", app.company);
    if (app.role) params.set("role", app.role);
    window.location.href = `/agent?${params.toString()}`;
  };

  const getTrackerNextActions = (app: Application): TrackerNextAction[] => {
    const status = app.status;
    if (status === "evaluated") {
      return [
        { id: "apply", label: "标记已投递", status: "applied", icon: Send, variant: "primary" },
        { id: "prepare", label: "准备面试", status: "interview", icon: ClipboardList, variant: "soft" },
        { id: "discard", label: "放弃", status: "discarded", icon: Ban, variant: "ghost" },
      ];
    }
    if (status === "applied") {
      return [
        { id: "followup", label: "创建跟进", icon: MessageSquare, variant: "soft", run: (item) => setReminderForm({ app: item, requestId: crypto.randomUUID(), dueAt: localDateTime(new Date(Date.now() + 86400_000)), title: "跟进 " + item.company + " " + item.role }) },
        { id: "responded", label: "记录 HR 回复", status: "responded", icon: MessageSquare, variant: "primary" },
        { id: "prepare", label: "准备面试", status: "interview", icon: ClipboardList, variant: "soft" },
      ];
    }
    if (status === "responded") {
      return [
        { id: "prepare", label: "准备面试", status: "interview", icon: ClipboardList, variant: "primary" },
        { id: "reject", label: "标记拒绝", status: "rejected", icon: Ban, variant: "ghost" },
      ];
    }
    if (status === "interview") {
      return [
        { id: "retro", label: "复盘", icon: RotateCcw, variant: "soft", run: addInterviewRound },
        { id: "offer", label: "标记 Offer", status: "offer", icon: Handshake, variant: "primary" },
        { id: "reject", label: "标记未通过", status: "rejected", icon: Ban, variant: "ghost" },
      ];
    }
    if (status === "offer") {
      return [
        { id: "negotiate", label: "谈薪策略", icon: Handshake, variant: "primary", run: (item) => openAgentForApplication(item, "negotiate") },
        { id: "hr", label: "HR 问询点", icon: MessageSquare, variant: "soft", run: (item) => openAgentForApplication(item, "ask_hr") },
      ];
    }
    if (status === "rejected") {
      return [
        { id: "retro", label: "复盘", icon: RotateCcw, variant: "soft", run: addInterviewRound },
        { id: "discard", label: "放弃", status: "discarded", icon: Ban, variant: "ghost" },
      ];
    }
    return [
      { id: "reopen", label: "重新评估", status: "evaluated", icon: RotateCcw, variant: "soft" },
    ];
  };

  const runNextAction = async (app: Application, action: TrackerNextAction) => {
    if (action.run) {
      await action.run(app);
      return;
    }
    if (action.status) {
      if (action.note) {
        if (!app.id) return;
        setUpdatingId(app.id);
        try {
          const updated = await patchApplicationStatus({
            id: app.id,
            status: action.status,
            note: action.note,
            source: "tracker_page",
          });
          setApplications((prev) => prev.map((item) => item.id === updated.id ? updated : item));
          // 上岸时刻(任务 5.1):下一步动作路径同样触发庆祝态。
          if (action.status === "offer" && app.status !== "offer") {
            setLandingCelebration({ company: updated.company || app.company, role: updated.role || app.role });
          }
          setDetailApp((current) => current?.id === updated.id ? updated : current);
          setActionError(null);
        } catch (error) {
          console.error("[tracker] next action failed:", error);
          setActionError(error instanceof Error ? error.message : "next action failed");
        } finally {
          setUpdatingId(null);
        }
        return;
      }
      await updateStatus(app, action.status);
    }
  };

  const saveInterview = async () => {
    if (!showInterviewModal) return;
    const app = showInterviewModal;
    if (!app.id) return;
    setUpdatingId(app.id);
    try {
      await saveEntity(app, { action: "save_interview", interviewId: interviewForm.id, round: interviewForm.round, totalRounds: interviewForm.totalRounds, scheduledAt: new Date(interviewForm.date).toISOString(), contact: interviewForm.contact || "", location: interviewForm.location || "", notes: interviewForm.notes || "" });
      setShowInterviewModal(null);
    } catch (error) {
      console.error("[tracker] interview save failed:", error);
      setActionError(error instanceof Error ? error.message : "interview save failed");
    } finally {
      setUpdatingId(null);
    }
  };

  async function addInterviewRound(app: Application) {
    const nextRound = Math.max(0, ...(app.interviews || []).map((r) => r.round)) + 1;
    setShowInterviewModal(app);
    setInterviewForm({
      round: nextRound,
      date: localDateTime(),
    });
  }

  async function saveEntity(app: Application, body: Record<string, unknown>) {
    const response = await fetch("/api/data/applications", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, id: app.id }) });
    const result = await response.json();
    if (!response.ok || !result.success || Number(result.data?.id) !== app.id) throw new Error(result.error || "投递操作失败，请重试。");
    const updated = serverApplicationToClient(result.data);
    setApplications((prev) => prev.map((item) => item.id === updated.id ? updated : item));
    setDetailApp((prev) => prev?.id === updated.id ? updated : prev);
    setActionError(null);
  }
  async function addComparison(app: Application) {
    setUpdatingId(app.id!);
    try { await saveEntity(app, { action: "add_comparison" }); router.push(`/compare?applicationId=${app.id}`); }
    catch (error) { setActionError(error instanceof Error ? error.message : "加入对比失败"); }
    finally { setUpdatingId(null); }
  }
  async function saveReminder() {
    if (!reminderForm) return;
    setUpdatingId(reminderForm.app.id!);
    try {
      await saveEntity(reminderForm.app, { action: "create_reminder", requestId: reminderForm.requestId, dueAt: new Date(reminderForm.dueAt).toISOString(), title: reminderForm.title });
      setReminderForm(null);
    } catch (error) { setActionError(error instanceof Error ? error.message : "提醒保存失败"); }
    finally { setUpdatingId(null); }
  }

  /* ── Drag & Drop (Kanban) ── */
  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, app: Application) => {
    e.dataTransfer.setData("application/json", JSON.stringify({ id: app.id }));
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e: React.DragEvent, status: ApplicationStatus) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverStatus(status);
  };

  const handleDragLeave = () => {
    setDragOverStatus(null);
  };

  const handleDrop = async (e: React.DragEvent, status: ApplicationStatus) => {
    e.preventDefault();
    setDragOverStatus(null);
    try {
      const data = JSON.parse(e.dataTransfer.getData("application/json"));
      const app = applications.find((a) => a.id === data.id);
      if (app && app.status !== status) {
        await updateStatus(app, status);
      }
    } catch {
      // Invalid drag data
    }
  };

  const exportSelected = () => {
    const selectedApps = applications.filter((a) => selected.has(a.id!));
    const md = exportApplicationsMD(selectedApps);
    downloadAsFile(md, "applications.md");
  };

  const exportAll = () => {
    const md = exportApplicationsMD(filtered);
    downloadAsFile(md, "applications.md");
  };

  /* ── Loading skeleton ── */
  if (!mounted) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 bg-[var(--color-divider)] rounded w-40" />
        <div className="h-64 bg-[var(--color-divider)] rounded-[var(--radius-lg)]" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-xl mx-auto py-16 text-center space-y-4">
        <div className="w-16 h-16 mx-auto rounded-full bg-red-50 flex items-center justify-center">
          <Info size={24} className="text-red-500" />
        </div>
        <div>
          <HandwritingTitle as="h2">投递追踪加载失败</HandwritingTitle>
          <p className="text-[var(--color-muted)] text-sm mt-2 break-words">{loadError}</p>
        </div>
        <WarmButton variant="soft" size="sm" onClick={loadData}>
          重试
        </WarmButton>
      </div>
    );
  }

  /* ── Empty State ── */
  if (applications.length === 0) {
    return (
      <div className="max-w-xl mx-auto py-16 text-center space-y-6">
        <div className="w-16 h-16 mx-auto rounded-full bg-[var(--color-primary-muted)] flex items-center justify-center">
          <Layers size={24} className="text-[var(--color-primary)]" />
        </div>
        <div>
          <HandwritingTitle as="h2">还没有投递记录</HandwritingTitle>
          <p className="text-[var(--color-muted)] text-sm mt-2">
            评估完 JD 后，点击"加入追踪"——你的投递记录会出现在这里
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {actionError && !detailApp && !showInterviewModal && !reminderForm && <p role="alert" className="text-red-600">{actionError}</p>}
      {/* Header */}
      <PageHeading
        meta={`${applications.length} 条投递记录`}
        title="投递追踪"
        actions={
          <>
            <WarmButton variant="ghost" size="sm" onClick={exportAll}>
              <Download size={16} className="mr-1.5" />
              导出全部
            </WarmButton>
            {selected.size > 0 && (
              <WarmButton variant="ghost" size="sm" onClick={exportSelected}>
                <Download size={16} className="mr-1.5" />
                导出已选 ({selected.size})
              </WarmButton>
            )}
          </>
        }
      />

      {/* Filters */}
      <PaperCard padding="sm">
        <div className="flex flex-wrap gap-3 items-center">
          <SearchInput value={search} onChange={setSearch} placeholder="搜索公司或岗位..." />

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ApplicationStatus | "all")}
            className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[var(--radius-sm)] px-3 py-1.5 text-sm text-[var(--color-text)] focus:outline-none"
          >
            <option value="all">全部状态</option>
            {STATUS_ORDER.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>

          <button
            onClick={() => setSortAsc(!sortAsc)}
            className="flex items-center gap-1 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors"
          >
            <ArrowUpDown size={14} />
            {sortBy === "date" ? "日期" : sortBy === "score" ? "分数" : "公司"}
          </button>

          <div className="flex gap-1 p-0.5 bg-[var(--color-divider)] rounded-[var(--radius-sm)]">
            <button
              onClick={() => setViewMode("list")}
              className={`p-1.5 rounded-[4px] transition-colors ${
                viewMode === "list"
                  ? "bg-[var(--color-surface)] text-[var(--color-text)]"
                  : "text-[var(--color-muted)]"
              }`}
              title="列表视图"
            >
              <List size={14} />
            </button>
            <button
              onClick={() => setViewMode("grouped")}
              className={`p-1.5 rounded-[4px] transition-colors ${
                viewMode === "grouped"
                  ? "bg-[var(--color-surface)] text-[var(--color-text)]"
                  : "text-[var(--color-muted)]"
              }`}
              title="分组视图"
            >
              <Layers size={14} />
            </button>
            <button
              onClick={() => setViewMode("kanban")}
              className={`p-1.5 rounded-[4px] transition-colors ${
                viewMode === "kanban"
                  ? "bg-[var(--color-surface)] text-[var(--color-text)]"
                  : "text-[var(--color-muted)]"
              }`}
              title="看板视图"
            >
              <Grid3X3 size={14} />
            </button>
          </div>
        </div>
      </PaperCard>

      {/* ── List View ── */}
      {viewMode === "list" && (
        <StaggerList className="space-y-2">
          {filtered.map((app) => (
            <StaggerItem key={app.id} className={`relative ${openStatusMenuId === app.id ? "z-20" : "z-0"}`}>
              <PaperCard padding="sm" hover="lift">
                <div className="flex items-center gap-4">
                  <input
                    type="checkbox"
                    checked={selected.has(app.id!)}
                    onChange={() => toggleSelect(app.id!)}
                    className="w-4 h-4 rounded accent-[var(--color-primary)]"
                  />
                  <ScoreBadge score={app.score} size="sm" showLabel={false} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[var(--color-text)] truncate">
                      {app.company}
                    </p>
                    <p className="text-xs text-[var(--color-muted)] truncate">
                      {app.role}
                    </p>
                  </div>
                  {/* Interview indicator */}
                  {app.status === "interview" && app.interviews && app.interviews.length > 0 && (
                    <span className="text-xs text-[var(--color-primary)] bg-[var(--color-primary-muted)] px-2 py-0.5 rounded-[var(--radius-sm)]">
                      第{app.interviews[app.interviews.length - 1].round}轮
                      {app.interviews[0].totalRounds ? ` / 共${app.interviews[0].totalRounds}轮` : ""}
                    </span>
                  )}
                  <div
                    className="relative"
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) setOpenStatusMenuId(null);
                    }}
                  >
                    <button
                      type="button"
                      aria-label={`更改${app.company}的状态`}
                      aria-expanded={openStatusMenuId === app.id}
                      aria-controls={`tracker-status-${app.id}`}
                      onClick={() => setOpenStatusMenuId((current) => current === app.id ? null : app.id ?? null)}
                      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
                    >
                      <StatusTag status={app.status} />
                      <ChevronDown size={13} className="text-[var(--color-muted)]" />
                    </button>
                    {openStatusMenuId === app.id && (
                      <div id={`tracker-status-${app.id}`} className="absolute right-0 top-full mt-1 z-30 min-w-[140px] rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-1 shadow-[var(--shadow-lg)]">
                        {STATUS_ORDER.map((status) => (
                          <button
                            key={status}
                            type="button"
                            onClick={() => {
                              setOpenStatusMenuId(null);
                              void updateStatus(app, status);
                            }}
                            disabled={updatingId === app.id}
                            className={`block w-full rounded-[var(--radius-sm)] px-3 py-1.5 text-left text-sm transition-colors ${
                              status === app.status
                                ? "bg-[var(--color-primary-muted)] text-[var(--color-text)]"
                                : "text-[var(--color-text-soft)] hover:bg-[var(--color-divider)]"
                            }`}
                          >
                            {STATUS_LABELS[status]}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {getTrackerNextActions(app).slice(0, 1).map((action) => {
                    const Icon = action.icon;
                    return (
                      <button
                        key={action.id}
                        onClick={() => runNextAction(app, action)}
                        disabled={updatingId === app.id}
                        className="hidden sm:flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--color-primary-muted)] px-2.5 py-1 text-xs text-[var(--color-primary)] hover:bg-[var(--color-primary-soft)] disabled:opacity-50"
                        title={action.label}
                      >
                        <Icon size={13} />
                        <span>{action.label}</span>
                      </button>
                    );
                  })}
                  <button
                    aria-label={`查看投递详情：${app.company} ${app.role}`}
                    onClick={() => setDetailApp(app)}
                    className="p-1 text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors"
                    title="查看详情"
                  >
                    <Info size={16} />
                  </button>
                  <span className="text-xs text-[var(--color-muted)] w-24 text-right">
                    {app.date}
                  </span>
                </div>
              </PaperCard>
            </StaggerItem>
          ))}
        </StaggerList>
      )}

      {/* ── Grouped View ── */}
      {viewMode === "grouped" &&
        grouped.map((group) => (
          <div key={group.status} className="space-y-2">
            <div className="flex items-center gap-3 py-1">
              <StatusTag status={group.status} />
              <span className="text-xs text-[var(--color-muted)]">
                {group.apps.length} 条
              </span>
            </div>
            <StaggerList className="space-y-2">
              {group.apps.map((app) => (
                <StaggerItem key={app.id}>
                  <PaperCard padding="sm" hover="lift">
                    <div className="flex items-center gap-4">
                      <ScoreBadge score={app.score} size="sm" showLabel={false} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-[var(--color-text)]">
                          {app.company}
                        </p>
                        <p className="text-xs text-[var(--color-muted)]">{app.role}</p>
                      </div>
                      {app.status === "interview" && app.interviews && app.interviews.length > 0 && (
                        <span className="text-xs text-[var(--color-primary)] bg-[var(--color-primary-muted)] px-2 py-0.5 rounded-[var(--radius-sm)]">
                          第{app.interviews[app.interviews.length - 1].round}轮
                        </span>
                      )}
                      <button
                        aria-label={`查看投递详情：${app.company} ${app.role}`}
                        onClick={() => setDetailApp(app)}
                        className="p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]"
                      >
                        <Info size={16} />
                      </button>
                      <span className="text-xs text-[var(--color-muted)]">{app.date}</span>
                    </div>
                  </PaperCard>
                </StaggerItem>
              ))}
            </StaggerList>
          </div>
        ))}

      {/* ── Kanban View ── */}
      {viewMode === "kanban" && (
        <div className="flex gap-3 overflow-x-auto pb-4 -mx-4 px-4">
          {kanbanColumns.map((column) => (
            <div
              key={column.status}
              className="flex-shrink-0 w-56"
              onDragOver={(e) => handleDragOver(e, column.status)}
              onDragLeave={handleDragLeave}
              onDrop={(e) => handleDrop(e, column.status)}
            >
              {/* Column header */}
              <div
                className={`flex items-center gap-2 mb-3 px-3 py-2 rounded-[var(--radius-md)] ${
                  dragOverStatus === column.status
                    ? "bg-[var(--color-primary-soft)]"
                    : "bg-[var(--color-divider)]"
                } transition-colors`}
              >
                <StatusTag status={column.status} size="sm" />
                <span className="text-xs text-[var(--color-muted)]">{column.count}</span>
              </div>

              {/* Column cards */}
              <div className="space-y-2 min-h-[120px]">
                <AnimatePresence>
                  {column.apps.map((app) => (
                    <motion.div
                      key={app.id}
                      layout
                      initial={{ opacity: 0, scale: 0.95 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[var(--radius-md)] p-3 shadow-[var(--shadow-sm)] hover:-translate-y-0.5 transition-transform"
                    >
                      <div
                        draggable
                        onDragStart={(e: React.DragEvent<HTMLDivElement>) => handleDragStart(e, app)}
                        className="cursor-grab active:cursor-grabbing"
                      >
                      <div className="flex items-start gap-2">
                        <GripVertical size={12} className="text-[var(--color-muted)] mt-0.5 flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-[var(--color-text)] truncate">
                            {app.company}
                          </p>
                          <p className="text-xs text-[var(--color-muted)] truncate leading-relaxed">
                            {app.role}
                          </p>
                          <div className="flex items-center gap-2 mt-2">
                            <ScoreBadge score={app.score} size="sm" showLabel={false} />
                            {app.interviews && app.interviews.length > 0 && (
                              <span className="text-xs text-[var(--color-primary)]">
                                R{app.interviews[app.interviews.length - 1].round}
                              </span>
                            )}
                          </div>
                          {getTrackerNextActions(app).slice(0, 1).map((action) => {
                            const Icon = action.icon;
                            return (
                              <button
                                key={action.id}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  runNextAction(app, action);
                                }}
                                disabled={updatingId === app.id}
                                className="mt-2 inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--color-primary-muted)] px-2 py-1 text-[11px] text-[var(--color-primary)] hover:bg-[var(--color-primary-soft)] disabled:opacity-50"
                              >
                                <Icon size={12} />
                                {action.label}
                              </button>
                            );
                          })}
                        </div>
                        <button
                          aria-label={`查看投递详情：${app.company} ${app.role}`}
                          onClick={(e) => { e.stopPropagation(); setDetailApp(app); }}
                          className="p-0.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
                        >
                          <Info size={14} />
                        </button>
                      </div>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
                {column.apps.length === 0 && (
                  <div className="h-16 flex items-center justify-center border border-dashed border-[var(--color-border)] rounded-[var(--radius-md)] text-xs text-[var(--color-muted)]">
                    拖拽到此
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Detail Panel (Slide-over,浮层 kit) ── */}
      {detailApp && (
      <Sheet open onOpenChange={(open) => { if (!open) setDetailApp(null); }}>
        <SheetContent side="right" className="w-full max-w-md overflow-y-auto">
          <SheetTitle className="sr-only">投递详情</SheetTitle>
          <div className="p-6 space-y-6">
                {actionError && !showInterviewModal && !reminderForm && <p role="alert" className="text-red-600">{actionError}</p>}
                {/* Close */}
                <div className="flex items-center justify-between">
                  <HandwritingTitle as="h2">投递详情</HandwritingTitle>
                  <button
                    onClick={() => setDetailApp(null)}
                    className="p-2 text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors"
                  >
                    <X size={20} />
                  </button>
                </div>

                {/* Basic Info */}
                <PaperCard padding="md">
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <ScoreBadge score={detailApp.score} size="md" />
                      <div>
                        <h3 className="font-[family-name:var(--font-display)] text-lg font-bold text-[var(--color-text)]">
                          {detailApp.company}
                        </h3>
                        <p className="text-sm text-[var(--color-muted)]">{detailApp.role}</p>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <StatusTag status={detailApp.status} />
                      <span className="text-xs text-[var(--color-muted)] self-center">{detailApp.date}</span>
                    </div>
                  </div>
                </PaperCard>

                {/* Report link */}
                {detailApp.reportPath && (
                  <PaperCard padding="sm">
                    <div className="flex items-center gap-2">
                      <ExternalLink size={16} className="text-[var(--color-primary)]" />
                      {resolveReportDetailUrl(detailApp.reportPath) ? <a
                        href={resolveReportDetailUrl(detailApp.reportPath)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-[var(--color-primary)] hover:underline"
                      >
                        查看评估报告
                      </a> : <span role="status" className="text-sm text-[var(--color-muted)]">报告入口无法识别，请到评估报告列表重新选择。</span>}
                    </div>
                  </PaperCard>
                )}

                {/* Notes */}
                <PaperCard padding="md">
                  <h4 className="text-sm font-medium text-[var(--color-text)] mb-2">备注</h4>
                  <p className="text-sm text-[var(--color-text-soft)]">
                    {detailApp.notes || "暂无备注"}
                  </p>
                </PaperCard>

                <PaperCard padding="md">
                  <h4 className="text-sm font-medium text-[var(--color-text)] mb-3">下一步动作</h4>
                  <div className="grid grid-cols-2 gap-2">
                    {getTrackerNextActions(detailApp).map((action) => {
                      const Icon = action.icon;
                      return (
                        <WarmButton
                          key={action.id}
                          variant={action.variant || "soft"}
                          size="sm"
                          onClick={() => runNextAction(detailApp, action)}
                          disabled={updatingId === detailApp.id}
                        >
                          <Icon size={14} className="mr-1" />
                          {action.label}
                        </WarmButton>
                      );
                    })}
                  </div>
                </PaperCard>

                {/* Interview Records */}
                <PaperCard padding="md">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-sm font-medium text-[var(--color-text)]">面试记录</h4>
                    <WarmButton
                      variant="soft"
                      size="sm"
                      onClick={() => addInterviewRound(detailApp)}
                    >
                      <Calendar size={14} className="mr-1" />
                      添加轮次
                    </WarmButton>
                  </div>
                  {detailApp.interviews && detailApp.interviews.length > 0 ? (
                    <div className="space-y-2">
                      {detailApp.interviews.map((r: InterviewRound, i: number) => (
                        <div
                        key={r.id || i}
                          className="flex items-center gap-3 p-2 bg-[var(--color-primary-muted)] rounded-[var(--radius-sm)] text-sm"
                        >
                          <span className="font-[family-name:var(--font-display)] font-bold text-[var(--color-primary)]">
                            R{r.round}
                          </span>
                          <span className="text-[var(--color-text)]">{r.date}</span>
                          <span>{r.contact} {r.location}</span>
                          <button type="button" onClick={() => { setInterviewForm({ ...r, date: localDateTime(new Date(r.date)) }); setShowInterviewModal(detailApp); }} aria-label={`编辑第${r.round}轮面试`}>编辑</button>
                          {r.notes && (
                            <span className="text-[var(--color-muted)] text-xs">{r.notes}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-[var(--color-muted)]">
                      {detailApp.status === "interview"
                        ? "点击上方面试轮次按钮添加记录"
                        : "尚未进入面试阶段"}
                    </p>
                  )}
                </PaperCard>

                {/* Quick actions */}
                <PaperCard padding="sm">
                  <h3>跟进提醒</h3>
                  {(detailApp.reminders || []).map((reminder) => <div key={reminder.id} className="py-2 text-sm">
                    <span>{reminder.title} · {new Date(reminder.dueAt).toLocaleString()} · {reminder.status === "pending" ? "待跟进" : reminder.status === "cancelled" ? "已取消" : "已完成"}</span>
                    {reminder.status === "pending" && <button type="button" onClick={async () => { try { await saveEntity(detailApp, { action: "cancel_reminder", reminderId: reminder.id }); } catch (error) { setActionError(error instanceof Error ? error.message : "取消失败"); } }}>取消提醒</button>}
                  </div>)}
                  <WarmButton size="sm" variant="soft" onClick={() => setReminderForm({ app: detailApp, requestId: crypto.randomUUID(), dueAt: localDateTime(new Date(Date.now() + 86400_000)), title: "跟进 " + detailApp.company })}>创建跟进提醒</WarmButton>
                </PaperCard>
                <div className="flex gap-2">
                  <WarmButton
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (detailApp.url) window.open(detailApp.url, '_blank');
                    }}
                  >
                    {detailApp.url ? "查看原始JD" : "无JD链接"}
                  </WarmButton>
                  {detailApp.status === "offer" && (
                    <WarmButton
                      variant="soft"
                      size="sm"
                      disabled={updatingId !== null}
                      onClick={() => addComparison(detailApp)}
                    >
                      添加到Offer对比
                    </WarmButton>
                  )}
                </div>
              </div>
        </SheetContent>
      </Sheet>
      )}

      {/* ── Interview Modal(浮层 kit) ── */}
      {showInterviewModal && (
      <Dialog open onOpenChange={(open) => { if (!open) setShowInterviewModal(null); }}>
        <DialogContent className="w-full max-w-sm">
          <DialogTitle className="sr-only">面试轮次</DialogTitle>
          {actionError && <p role="alert" className="text-red-600">{actionError}</p>}
          <HandwritingTitle as="h2" className="mb-4">面试轮次</HandwritingTitle>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm text-[var(--color-text-soft)] mb-1">
                      轮次
                    </label>
                    <input
                      aria-label="面试轮次"
                      type="number"
                      value={interviewForm.round}
                      min={1}
                      max={50}
                      onChange={(e) =>
                        setInterviewForm({ ...interviewForm, round: parseInt(e.target.value) || 1 })
                      }
                      className="w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-[var(--color-text-soft)] mb-1">
                      总轮次（可选）
                    </label>
                    <input
                      aria-label="总轮次"
                      type="number"
                      value={interviewForm.totalRounds || ""}
                      min={1}
                      max={50}
                      onChange={(e) =>
                        setInterviewForm({
                          ...interviewForm,
                          totalRounds: e.target.value ? parseInt(e.target.value) : undefined,
                        })
                      }
                      className="w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-[var(--color-text-soft)] mb-1">
                      面试时间
                    </label>
                    <input
                      aria-label="面试时间"
                      type="datetime-local"
                      value={interviewForm.date}
                      onChange={(e) =>
                        setInterviewForm({ ...interviewForm, date: e.target.value })
                      }
                      className="w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)]"
                    />
                  </div>
                  {(["contact", "location"] as const).map((key) => <div key={key}>
                    <label className="block text-sm mb-1">{key === "contact" ? "联系人" : "地点"}</label>
                    <input aria-label={key === "contact" ? "联系人" : "地点"} className="w-full border rounded px-3 py-2" value={interviewForm[key] || ""} onChange={(event) => setInterviewForm({ ...interviewForm, [key]: event.target.value })} />
                  </div>)}
                  <div>
                    <label className="block text-sm text-[var(--color-text-soft)] mb-1">
                      备注（可选）
                    </label>
                    <input
                      aria-label="面试备注"
                      type="text"
                      value={interviewForm.notes || ""}
                      onChange={(e) =>
                        setInterviewForm({ ...interviewForm, notes: e.target.value })
                      }
                      placeholder="面试方式、面试官等..."
                      className="w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)] placeholder:text-[var(--color-muted)]"
                    />
                  </div>
                  <div className="flex gap-3 pt-2">
                    <WarmButton variant="ghost" size="sm" onClick={() => setShowInterviewModal(null)}>
                      取消
                    </WarmButton>
                    <WarmButton variant="primary" size="sm" disabled={updatingId !== null} onClick={saveInterview}>
                      保存面试记录
                    </WarmButton>
                  </div>
                </div>
        </DialogContent>
      </Dialog>
      )}

      {reminderForm && <Dialog open onOpenChange={(open) => { if (!open) setReminderForm(null); }}>
        <DialogContent aria-label="创建跟进提醒" className="max-w-sm space-y-4">
          <DialogTitle className="sr-only">创建跟进提醒</DialogTitle>
          {actionError && <p role="alert" className="text-red-600">{actionError}</p>}
          <HandwritingTitle as="h2">创建跟进提醒</HandwritingTitle>
          <input aria-label="提醒内容" value={reminderForm.title} onChange={(event) => setReminderForm({ ...reminderForm, title: event.target.value })} className="w-full border rounded px-3 py-2" />
          <input aria-label="提醒时间" type="datetime-local" value={reminderForm.dueAt} onChange={(event) => setReminderForm({ ...reminderForm, dueAt: event.target.value })} className="w-full border rounded px-3 py-2" />
          <WarmButton size="sm" variant="ghost" onClick={() => setReminderForm(null)}>取消</WarmButton>
          <WarmButton size="sm" variant="primary" disabled={updatingId !== null} onClick={saveReminder}>保存提醒</WarmButton>
        </DialogContent>
      </Dialog>}

      {landingCelebration && (
        <LandingCelebration
          company={landingCelebration.company}
          role={landingCelebration.role}
          onClose={() => setLandingCelebration(null)}
        />
      )}
    </div>
  );
}
