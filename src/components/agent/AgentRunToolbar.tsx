"use client";

/**
 * Run 工具条与撤销横幅(0.11.0-D 任务 5.3:页面巨石缩减的第一步)。
 *
 * 从 page.tsx 原样迁出的运行控制 UI;动作回调仍由页面持有
 * (resume/pause/cancel/rollback 是 durable Run 语义,不下沉)。
 */

import { Play, Pause, RotateCcw, X, XCircle } from "lucide-react";
import type { AgentArtifactRef } from "@/lib/agent/task-journey";
import type { AgentRunRecoveryAction } from "@/lib/agent/runtime/durable-agent-run";

function runStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    queued: "排队中",
    planned: "已计划",
    running: "运行中",
    waiting_user: "等待用户",
    blocked: "需要处理",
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
  action: "resume" | "pause" | "cancel" | AgentRunRecoveryAction | null;
  onResume: () => void;
  onPause: () => void;
  onCancel: () => void;
  onRecovery?: (action: AgentRunRecoveryAction) => void;
}

export function AgentRunToolbar({ status, phase, artifacts, action, onResume, onPause, onCancel, onRecovery }: AgentRunToolbarProps) {
  const cancelRequested = status === "cancel_requested";
  return (
    <div data-testid="agent-run-toolbar" className="mt-2 flex w-full max-w-full flex-shrink-0 flex-col items-stretch gap-2 overflow-hidden text-xs text-[var(--color-muted)] sm:h-8 sm:w-fit sm:flex-row sm:items-center sm:gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--radius-sm)] bg-[var(--color-bg)] px-3 py-1.5 sm:rounded-full sm:py-0">
        <span className="min-w-0 font-medium text-[var(--color-text)]">
          {status === "waiting_user"
            ? "等待你的回复"
            : status === "blocked"
              ? "需要处理"
              : status === "paused"
              ? "任务已暂停"
              : cancelRequested
                ? "正在停止任务"
                : "纸鸢正在处理"}
        </span>
        <span>{runStatusLabel(status)}</span>
        {phase && <span>{runPhaseLabel(phase)}</span>}
        {artifacts && artifacts.length > 0 && <span>材料 {artifacts.length}</span>}
      </div>
      <div className="flex items-center justify-end gap-1 sm:justify-start">
        {status === "blocked" ? (
          <>
            <button
              type="button"
              onClick={() => onRecovery?.("retry_reconcile")}
              disabled={action !== null}
              title="重新核对未确认的操作是否已生效"
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw size={13} />
              {action === "retry_reconcile" ? "对账中" : "重试对账"}
            </button>
            <button
              type="button"
              onClick={() => onRecovery?.("abandon_and_continue")}
              disabled={action !== null}
              title="放弃未确认的操作并继续当前任务"
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {action === "abandon_and_continue" ? "继续中" : "放弃并继续"}
            </button>
            <button
              type="button"
              onClick={() => onRecovery?.("manual_resolve")}
              disabled={action !== null}
              title="我已人工核对过，继续当前任务"
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {action === "manual_resolve" ? "继续中" : "我已核对，继续"}
            </button>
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
          </>
        ) : status === "waiting_user" ? (
          // N-05: waiting_user 表示等用户回答，不能继续显示“暂停/取消运行”的控制语义。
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
        ) : cancelRequested ? (
          <button
            type="button"
            disabled
            title="正在停止运行"
            className="inline-flex h-7 cursor-not-allowed items-center gap-1 rounded-full px-2 text-[var(--color-text)] opacity-50"
          >
            <XCircle size={13} />
            取消中
          </button>
        ) : (
          <>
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
          </>
        )}
      </div>
    </div>
  );
}

export interface RollbackProposalBannerProps {
  sectionId?: string;
  updatedAt?: string;
  rollingBack: boolean;
  disabled: boolean;
  onRollback: () => void;
  /** 关闭这条撤销提示（本次修改仍可撤销，只是不再占用界面）。 */
  onDismiss?: () => void;
}

export function RollbackProposalBanner({ sectionId, rollingBack, disabled, onRollback, onDismiss }: RollbackProposalBannerProps) {
  return (
    <div className="mt-2 flex flex-shrink-0 flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
      <div className="min-w-0 flex-1">
        <span className="font-medium">最近简历修改可撤销</span>
        {sectionId && <span className="ml-2">部分：{sectionId}</span>}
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
          aria-label="关闭撤销提示"
          title="关闭这条提示（不影响撤销）"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-amber-800 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-200 dark:hover:bg-amber-900/40"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
