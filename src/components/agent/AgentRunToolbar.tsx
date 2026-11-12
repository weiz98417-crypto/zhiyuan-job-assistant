"use client";

/**
 * Run 工具条与撤销横幅(0.11.0-D 任务 5.3:页面巨石缩减的第一步)。
 *
 * 从 page.tsx 原样迁出的运行控制 UI;动作回调仍由页面持有
 * (resume/pause/cancel/rollback 是 durable Run 语义,不下沉)。
 */

import { Play, Pause, RotateCcw, XCircle, X, Save, History } from "lucide-react";
import { useState } from "react";
import type { AgentArtifactRef } from "@/lib/agent/task-journey";

const RESUME_SECTION_LABELS: Record<string, string> = {
  summary: "个人简介",
  experience: "工作经历",
  projects: "项目经历",
  education: "教育经历",
  skills: "技能",
};

function proposalRelativeTime(updatedAt?: string): string {
  if (!updatedAt) return "";
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return "";
  const diffMins = Math.floor((Date.now() - date.getTime()) / 60000);
  const diffHours = Math.floor(diffMins / 60);
  if (diffMins < 1) return "刚刚";
  if (diffMins < 60) return `${diffMins} 分钟前`;
  if (diffHours < 24) return `${diffHours} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
}

function runStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    queued: "排队中",
    planned: "已计划",
    running: "运行中",
    waiting_user: "等待用户",
    paused: "已暂停",
    recovering: "恢复中",
    cancel_requested: "取消中",
    verifying: "自检中",
    repairing: "自愈中",
    recovered: "已恢复",
    needs_engineering: "需工程处理",
    succeeded: "成功",
    failed: "失败",
    rolled_back: "已回滚",
    cancelled: "已取消",
  };
  return labels[status] || status || "未知";
}

function runPhaseLabel(phase: string): string {
  const labels: Record<string, string> = {
    understanding: "理解意图",
    executing: "执行工具",
    verifying: "自检验证",
    repairing: "自愈修复",
    responding: "生成回复",
    "image-intake": "图片识别",
  };
  return labels[phase] || phase || "未知阶段";
}

export interface AgentRunToolbarProps {
  status: string;
  phase?: string;
  artifacts?: AgentArtifactRef[];
  action: "resume" | "pause" | "cancel" | null;
  onResume: () => void;
  onPause: () => void;
  onCancel: () => void;
}

export function AgentRunToolbar({ status, phase, artifacts, action, onResume, onPause, onCancel }: AgentRunToolbarProps) {
  return (
    <div data-testid="agent-run-toolbar" className="mt-2 flex w-full max-w-full flex-shrink-0 flex-col items-stretch gap-2 overflow-hidden text-xs text-[var(--color-muted)] sm:h-8 sm:w-fit sm:flex-row sm:items-center sm:gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--radius-sm)] bg-[var(--color-bg)] px-3 py-1.5 sm:rounded-full sm:py-0">
        <span className="min-w-0 font-medium text-[var(--color-text)]">
          {status === "waiting_user"
            ? "等待你的回复"
            : status === "paused"
              ? "任务已暂停"
              : "纸鸢正在处理"}
        </span>
        <span>{runStatusLabel(status)}</span>
        {phase && <span>{runPhaseLabel(phase)}</span>}
        {artifacts && artifacts.length > 0 && <span>材料 {artifacts.length}</span>}
      </div>
      <div className="flex items-center justify-end gap-1 sm:justify-start">
        {status === "paused" ? (
          <button
            type="button"
            onClick={onResume}
            disabled={action !== null}
            title="恢复运行"
            className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play size={13} />
            {action === "resume" ? "恢复中" : "恢复"}
          </button>
        ) : (
          <button
            type="button"
            onClick={onPause}
            disabled={action !== null}
            title="暂停运行"
            className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Pause size={13} />
            {action === "pause" ? "暂停中" : "暂停"}
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          disabled={action !== null}
          title="取消运行"
          className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-red-700 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950/30"
        >
          <XCircle size={13} />
          {action === "cancel" ? "取消中" : "取消"}
        </button>
      </div>
    </div>
  );
}

export interface AgentChannelHealthStripProps {
  health: "reconnecting" | "stalled";
  action: "resume" | "pause" | "cancel" | null;
  onRefresh: () => void;
  onCancel: () => void;
}

// Ticket 10 Q5: 45s without any channel frame surfaces here instead of an endless
// spinner; "stalled" offers explicit refresh/cancel affordances.
export function AgentChannelHealthStrip({ health, action, onRefresh, onCancel }: AgentChannelHealthStripProps) {
  const stalled = health === "stalled";
  return (
    <div
      data-testid="agent-channel-health-strip"
      role={stalled ? "alert" : "status"}
      className={`mt-2 flex flex-shrink-0 flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs ${stalled
        ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
        : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"}`}
    >
      <span className="min-w-0 flex-1">
        {stalled ? "连接已中断，任务状态可能不是最新。" : "连接不稳定，正在自动重连…"}
      </span>
      {stalled && (
        <>
          <button
            type="button"
            onClick={onRefresh}
            disabled={action !== null}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-current/30 px-2 transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw size={13} />
            刷新
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={action !== null}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-current/30 px-2 transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <XCircle size={13} />
            {action === "cancel" ? "取消中" : "取消"}
          </button>
        </>
      )}
    </div>
  );
}

export interface RollbackProposalBannerProps {
  sectionId?: string;
  updatedAt?: string;
  rollingBack: boolean;
  disabled: boolean;
  onRollback: () => void;
  onDismiss?: () => void;
}

export function RollbackProposalBanner({ sectionId, updatedAt, rollingBack, disabled, onRollback, onDismiss }: RollbackProposalBannerProps) {
  const sectionLabel = sectionId ? RESUME_SECTION_LABELS[sectionId] || sectionId : "";
  const timeLabel = proposalRelativeTime(updatedAt);
  return (
    <div className="mt-2 flex flex-shrink-0 flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
      <div className="min-w-0 flex-1">
        <span className="font-medium">最近简历修改可撤销</span>
        {sectionLabel && <span className="ml-2">「{sectionLabel}」段落</span>}
        {timeLabel && <span className="ml-2">{timeLabel}</span>}
      </div>
      <button
        type="button"
        onClick={onRollback}
        disabled={disabled}
        title="撤销最近一次已应用的简历修改"
        className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-amber-300 bg-[var(--color-surface)] px-2 text-amber-900 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100 dark:hover:bg-amber-900/40"
      >
        <RotateCcw size={13} />
        {rollingBack ? "撤销中" : "撤销"}
      </button>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          disabled={disabled}
          title="关闭提示（本会话不再显示）"
          aria-label="关闭撤销提示"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-amber-900 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-100 dark:hover:bg-amber-900/40"
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export interface PositioningSaveBannerProps {
  summary?: string;
  saving: boolean;
  disabled: boolean;
  onSave: () => void;
  onDismiss?: () => void;
}

/** 票22 步骤4（Q24/Q27/Q29）：定位审阅给出确定性「保存画像」按钮，点击即授权并走确认→交接写入。 */
export function PositioningSaveBanner({ summary, saving, disabled, onSave, onDismiss }: PositioningSaveBannerProps) {
  return (
    <div className="mt-2 flex flex-shrink-0 flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-divider)] bg-[var(--color-surface-soft)] px-3 py-2 text-xs text-[var(--color-text)]">
      <div className="min-w-0 flex-1">
        <span className="font-medium">定位结果待保存</span>
        {summary && <span className="ml-2 text-[var(--color-muted)] line-clamp-1">{summary}</span>}
      </div>
      <button
        type="button"
        onClick={onSave}
        disabled={disabled}
        title="把这次定位结果保存到求职画像（写入并通过读回核对后生效）"
        className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Save size={13} />
        {saving ? "保存中" : "保存画像"}
      </button>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          disabled={disabled}
          title="关闭提示（本会话不再显示）"
          aria-label="关闭保存提示"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-muted)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export interface PositioningRecoverButtonProps {
  conversationId: number;
  disabled?: boolean;
  onRecovered?: (data: { alreadyEstablished: boolean; scopedMessageCount: number }) => void;
}

/** 票22 步骤9（Q28）：用户显式触发历史定位会话的一次性补救（建立场次边界并重放）。 */
export function PositioningRecoverButton({ conversationId, disabled, onRecovered }: PositioningRecoverButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const recover = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/profile/positioning/recover", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success && json.data) onRecovered?.(json.data);
      else setError(typeof json?.error === "string" ? json.error : "恢复历史定位失败");
    } catch {
      setError("恢复历史定位失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <button
        type="button"
        onClick={recover}
        disabled={disabled || busy}
        title="为历史定位会话建立场次边界并重放定位消息（不带入面试语料）"
        className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        <History size={13} />
        {busy ? "恢复中" : "恢复历史定位"}
      </button>
      {error && <span role="alert" className="text-red-700 dark:text-red-300">{error}</span>}
    </div>
  );
}
