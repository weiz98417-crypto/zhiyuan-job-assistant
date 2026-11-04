"use client";

import { useState } from "react";

export function GoalHandoffCard({ payload }: { payload: Record<string, unknown> }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    if (pending) return;
    setPending(true); setError("");
    try {
      const response = await fetch(`/api/agent/runs/${encodeURIComponent(String(payload.runId))}/handoff`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true, handoffId: payload.handoffId }),
      });
      const result = await response.json();
      if (!response.ok || !result.success || result.data?.readBackVerified !== true) throw new Error(result.error || "交接暂未确认，请重试。");
      const sessionId = Number(result.data.conversationId);
      if (!Number.isSafeInteger(sessionId) || sessionId < 1) throw new Error("任务已提交，暂时无法打开会话，请刷新重试。");
      // The URL can stay identical; reload so the observer attaches to the new Run.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/agent?sessionId=${sessionId}`);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "交接暂未确认，请重试。"); setPending(false); }
  }
  return <div className="space-y-2 rounded-xl border border-[var(--color-divider)] p-3 text-xs">
    <p>{String(payload.reason || "新目标需要独立任务")}</p>
    <p className="text-[var(--color-text)]">{String(payload.goal || "")}</p>
    <button type="button" disabled={pending} onClick={() => { void confirm(); }} className="rounded-md bg-[var(--color-primary)] px-3 py-2 text-white disabled:opacity-50">
      {pending ? "正在切换…" : "确认暂停当前任务并开始新任务"}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
