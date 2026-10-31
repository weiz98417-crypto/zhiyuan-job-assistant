"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Candidate {
  id: number;
  kind: string;
  canonicalText: string;
  sourceType: string;
  sourceId: string;
  createdAt: string;
  expiresAt: string;
  status: string;
  sensitivity: "none" | "job_sensitive";
}

interface ActiveFact {
  id: number;
  canonicalText: string;
  subject: string;
  predicate: string;
  partition: string;
  sourceType: string | null;
  sourceId: string | null;
  validAt: string;
}

interface MemoryData {
  candidates: Candidate[];
  facts: ActiveFact[];
  discovery: { enabled: boolean; noticeAcknowledged: boolean };
}
type ReadState = "loading" | "ready" | "unavailable";
type MemorySection = keyof MemoryData;

const EMPTY: MemoryData = { candidates: [], facts: [], discovery: { enabled: true, noticeAcknowledged: false } };

export default function MemoryPage() {
  const [data, setData] = useState<MemoryData>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [readState, setReadState] = useState<Record<MemorySection, ReadState>>({ candidates: "loading", facts: "loading", discovery: "loading" });
  const readGeneration = useRef(0);

  const load = useCallback(async () => {
    const generation = ++readGeneration.current;
    const sections: MemorySection[] = ["candidates", "facts", "discovery"];
    const loaded: MemoryData = { ...EMPTY };
    setReadState({ candidates: "loading", facts: "loading", discovery: "loading" });
    const results = await Promise.all(sections.map(async section => {
      try {
        const response = await fetch(`/api/memory/candidates?section=${section}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        const value = payload.data?.[section];
        const valid = section === "discovery" ? typeof value?.enabled === "boolean" && typeof value?.noticeAcknowledged === "boolean" : Array.isArray(value);
        if (!response.ok || !payload.success || !valid) throw new Error("Memory read unavailable");
        if (generation !== readGeneration.current) return false;
        loaded[section] = value;
        setData(current => ({ ...current, [section]: value }));
        setReadState(current => ({ ...current, [section]: "ready" }));
        return true;
      } catch {
        if (generation !== readGeneration.current) return false;
        setReadState(current => ({ ...current, [section]: "unavailable" }));
        return false;
      }
    }));
    return generation === readGeneration.current && results.every(Boolean) ? loaded : null;
  }, []);

  useEffect(() => { void load(); return () => { readGeneration.current++; }; }, [load]);

  async function candidateAction(id: number, action: "confirm" | "reject") {
    const candidate = data.candidates.find((item) => item.id === id);
    if (!candidate || readState.candidates !== "ready" || (action === "confirm" && readState.facts !== "ready") || busy) return;
    const confirmPurpose = () => window.confirm(`这条记忆包含求职敏感偏好：\n\n${candidate.canonicalText}\n\n确认仅用于你的求职筛选和建议，并保存到私人记忆吗？`);
    let confirmedJobUse = action === "confirm" && candidate.sensitivity === "job_sensitive"
      ? confirmPurpose()
      : false;
    if (action === "confirm" && candidate.sensitivity === "job_sensitive" && !confirmedJobUse) return;
    setBusy(`candidate:${id}:${action}`);
    setMessage("");
    try {
      const submit = () => fetch("/api/memory/candidates", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action, confirmedJobUse }),
      });
      let response = await submit();
      let payload = await response.json().catch(() => ({}));
      if (action === "confirm" && !confirmedJobUse && [400, 422].includes(response.status)
        && (payload.code === "sensitive_job_use_confirmation_required" || payload.error === "job-seeking use confirmation required")) {
        if (!confirmPurpose()) return;
        confirmedJobUse = true;
        response = await submit();
        payload = await response.json().catch(() => ({}));
      }
      if (!response.ok || !payload.success) {
        if (response.status === 409 && payload.code === "memory_candidate_action_conflict") await load();
        throw new Error(payload.error || "操作失败");
      }
      const resolved = payload.data?.candidate;
      const readBack = await load();
      if (resolved?.id !== id || resolved.status !== (action === "confirm" ? "confirmed" : "rejected")) {
        throw new Error(action === "confirm" && resolved?.id === id && resolved.status === "rejected"
          ? "候选已被拒绝，未确认生效。请核对当前记忆状态。"
          : "服务端未确认本次候选操作，请核对当前记忆状态。");
      }
      if (!readBack) throw new Error("操作已提交，但记忆读回暂不可用，请重试核对结果。");
      if (readBack.candidates.some(item => item.id === id)
        || (action === "confirm" && !readBack.facts.some(item => item.id === resolved.factId))) {
        throw new Error("操作回执与记忆读回不一致，请重试核对结果。");
      }
      setMessage(action === "confirm" ? "已确认记忆" : "已拒绝候选");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function setDiscovery(enabled: boolean) {
    if (readState.discovery !== "ready" || (!enabled && readState.candidates !== "ready") || busy) return;
    setBusy("discovery");
    setMessage("");
    try {
      const response = await fetch("/api/memory/discovery", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled, acknowledgeNotice: true }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || "设置失败");
      const readBack = await load();
      if (!readBack) throw new Error("操作已提交，但记忆读回暂不可用，请重试核对结果。");
      if (payload.data?.enabled !== enabled || readBack.discovery.enabled !== enabled
        || (!enabled && readBack.candidates.some(item => ["conversation", "behavior"].includes(item.kind)))) {
        throw new Error("操作回执与记忆读回不一致，请重试核对结果。");
      }
      setMessage(enabled ? "已开启自动发现" : "已关闭自动发现，未确认闲聊候选已清除");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function eraseFact(id: number) {
    if (readState.facts !== "ready" || busy) return;
    setBusy(`erase:${id}`);
    setMessage("");
    try {
      const preparedResponse = await fetch("/api/memory/erasure", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetType: "fact", targetId: id }),
      });
      const prepared = await preparedResponse.json().catch(() => ({}));
      if (!preparedResponse.ok || !prepared.success) throw new Error(prepared.error || "无法准备清除范围");
      const requestId = prepared.data?.request?.id;
      if (!Number.isSafeInteger(requestId) || requestId <= 0 || prepared.data.request.targetType !== "fact"
        || prepared.data.request.targetId !== id || prepared.data.request.status !== "pending_confirmation") {
        throw new Error("无法确认清除范围，请重新读取记忆后再操作。");
      }
      const confirmed = window.confirm(`将清除以下记忆及其派生副本：\n\n${prepared.data.canonicalText}\n\n原始对话、简历和报告会保留。确认继续？`);
      if (!confirmed) {
        try {
          const response = await fetch("/api/memory/erasure", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ requestId, action: "cancel" }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok || !payload.success || payload.data?.requestId !== requestId || payload.data?.status !== "cancelled") {
            throw new Error("Cancellation not acknowledged");
          }
        } catch {
          throw new Error("取消清除未确认，请重试核对清除请求状态。");
        }
        const readBack = await load();
        if (!readBack) throw new Error("已取消清除，但记忆读回暂不可用，请重试核对结果。");
        if (!readBack.facts.some(item => item.id === id)) throw new Error("取消已确认，但当前记忆状态已变化，请核对结果。");
        setMessage("已取消清除，记忆保留。");
        return;
      }
      const response = await fetch("/api/memory/erasure", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId, action: "confirm" }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || "清除未完成");
      const readBack = await load();
      if (payload.data?.id !== requestId || payload.data?.status !== "completed") throw new Error("清除请求尚未完成，请重试核对处理状态。");
      if (!readBack) throw new Error("操作已提交，但记忆读回暂不可用，请重试核对结果。");
      if (readBack.facts.some(item => item.id === id)) throw new Error("操作回执与记忆读回不一致，请重试核对结果。");
      setMessage("清除请求已完成并读回确认");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function correctFact(fact: ActiveFact) {
    if (readState.facts !== "ready" || busy) return;
    const replacement = window.prompt("请输入纠正后的事实：", fact.canonicalText)?.trim();
    if (!replacement || replacement === fact.canonicalText) return;
    const sourceText = window.prompt("请说明这次纠正的依据：", replacement)?.trim();
    if (!sourceText) return;
    setBusy(`correct:${fact.id}`);
    setMessage("");
    try {
      const correction = {
        targetFactId: fact.id,
        canonicalText: replacement,
        sourceText,
        object: { value: replacement },
      };
      const submit = (confirmedJobUse = false) => fetch("/api/memory/correction", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...correction, confirmedJobUse }),
      });
      let response = await submit();
      let payload = await response.json().catch(() => ({}));
      if (response.status === 422 && payload.code === "sensitive_job_use_confirmation_required") {
        if (!window.confirm(`这条纠正包含敏感求职信息：\n\n${replacement}\n\n依据：${sourceText}\n\n确认仅用于你的求职筛选和建议，并保存到私人记忆吗？`)) return;
        response = await submit(true);
        payload = await response.json().catch(() => ({}));
      }
      if (!response.ok || !payload.success) throw new Error(payload.error || "纠正未完成");
      const readBack = await load();
      if (!readBack) throw new Error("操作已提交，但记忆读回暂不可用，请重试核对结果。");
      const recorded = payload.data?.recorded;
      if (!Array.isArray(recorded) || readBack.facts.some(item => item.id === fact.id)
        || !readBack.facts.some(item => item.canonicalText === replacement && recorded.some(result => result.factId === item.id))) {
        throw new Error("操作回执与记忆读回不一致，请重试核对结果。");
      }
      setMessage("已写入纠正后的事实，旧事实已失效");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6">
      <header>
        <h1 className="page-heading text-2xl font-semibold text-[var(--color-text)]">我的记忆</h1>
        <p className="mt-2 text-sm text-[var(--color-muted)]">查看来源和状态，分别确认、纠正或清除记忆。未确认的闲聊候选不会影响推荐。</p>
      </header>
      {message && <div role="status" className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm">{message}</div>}
      {Object.values(readState).includes("unavailable") && (
        <div role="alert" className="space-y-3 rounded-[var(--radius-sm)] border border-amber-300 bg-[var(--color-surface)] p-3 text-sm">
          <p>记忆读取暂不可用，标记为不可用的分区尚未确认数量。请重试后再操作。</p>
          <button type="button" disabled={busy !== null} onClick={() => void load()} className="rounded-[var(--radius-sm)] border border-[var(--color-border)] px-3 py-1.5">重试读取记忆</button>
        </div>
      )}
      {Object.values(readState).includes("loading") && <p role="status" className="text-sm text-[var(--color-muted)]">正在读取记忆…</p>}

      <section className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-medium text-[var(--color-text)]">自动发现记忆候选</h2>
            <p className="mt-1 text-xs text-[var(--color-muted)]">关闭后会立即清除尚未确认的闲聊候选；你仍可单次明确请求“请记住”。</p>
          </div>
          <button type="button" disabled={busy !== null || readState.discovery !== "ready" || (data.discovery.enabled && readState.candidates !== "ready")} onClick={() => void setDiscovery(!data.discovery.enabled)} className="rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-3 py-2 text-sm text-white disabled:opacity-50">
            {readState.discovery === "ready" ? (data.discovery.enabled ? "关闭自动发现" : "开启自动发现") : "自动发现状态待确认"}
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium text-[var(--color-text)]">待确认候选（{readState.candidates === "ready" ? data.candidates.length : readState.candidates === "loading" ? "读取中" : "不可用"}）</h2>
        {readState.candidates === "ready" && (data.candidates.length === 0 ? <Empty text="暂无待确认候选。" /> : data.candidates.map((candidate) => (
          <article key={candidate.id} className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
            <p className="text-sm text-[var(--color-text)]">{candidate.canonicalText}</p>
            {candidate.sensitivity === "job_sensitive" && <p className="mt-2 text-xs text-amber-700">求职敏感内容：确认前会要求你同意仅用于求职辅助。</p>}
            <p className="mt-2 text-xs text-[var(--color-muted)]">来源：{candidate.sourceType} / {candidate.sourceId} · 到期：{new Date(candidate.expiresAt).toLocaleDateString()}</p>
            <div className="mt-3 flex gap-2">
              <button type="button" disabled={busy !== null || readState.facts !== "ready"} onClick={() => void candidateAction(candidate.id, "confirm")} className="rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-3 py-1.5 text-xs text-white disabled:opacity-50">确认记住</button>
              <button type="button" disabled={busy !== null} onClick={() => void candidateAction(candidate.id, "reject")} className="rounded-[var(--radius-sm)] border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-soft)]">拒绝</button>
            </div>
          </article>
        )))}
      </section>

      <section className="space-y-3">
        <h2 className="font-medium text-[var(--color-text)]">已生效事实（{readState.facts === "ready" ? data.facts.length : readState.facts === "loading" ? "读取中" : "不可用"}）</h2>
        {readState.facts === "ready" && (data.facts.length === 0 ? <Empty text="暂无可显示的私人事实。" /> : data.facts.map((fact) => (
          <article key={fact.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
            <div>
              <p className="text-sm text-[var(--color-text)]">{fact.canonicalText}</p>
              <p className="mt-1 text-xs text-[var(--color-muted)]">分区：{fact.partition} · 来源：{fact.sourceType || "未知"} / {fact.sourceId || "未知"}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={busy !== null} onClick={() => void correctFact(fact)} className="rounded-[var(--radius-sm)] border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-soft)]">纠正</button>
              <button type="button" disabled={busy !== null} onClick={() => void eraseFact(fact.id)} className="rounded-[var(--radius-sm)] border border-red-200 px-3 py-1.5 text-xs text-red-600">清除记忆</button>
            </div>
          </article>
        )))}
      </section>
    </main>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border)] p-5 text-sm text-[var(--color-muted)]">{text}</div>;
}
