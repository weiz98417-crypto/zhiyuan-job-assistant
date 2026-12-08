"use client";

import { useState } from "react";
import { Link2, Loader2, Save, Upload } from "lucide-react";
import { PaperCard, WarmButton } from "@/components/design";

type Mode = "paste" | "link" | "image";

export function JdQuickSaveCard({ onSaved }: { onSaved?: () => void }) {
  const [mode, setMode] = useState<Mode>("paste");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [imageData, setImageData] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function save(payload: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/data/jds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || "JD 保存失败");
      setMessage(`已保存 JD #${result.id}（${result.reused ? "已存在，未重复写入" : "新入库"}），已读回校验；未生成评估报告。`);
      setText("");
      setUrl("");
      setImageData("");
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "JD 保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleImage(file: File) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const dataUri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("图片读取失败"));
        reader.readAsDataURL(file);
      });
      setImageData(dataUri);
      const intake = await fetch("/api/agent/image-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images: [dataUri], preferredDocumentType: "jd" }),
      }).then((response) => response.json()).catch(() => ({}));
      if (!intake.success) throw new Error(intake.error || "截图识别失败");
      const structured = intake.data?.structured && typeof intake.data.structured === "object" ? intake.data.structured : {};
      const body = String(structured.body || intake.data?.extractedText || "").trim();
      if (body.length < 50) throw new Error("没有从截图中识别到足够的 JD 正文，请换一张清晰截图或直接粘贴文字");
      setText(body);
      if (typeof structured.company === "string") setCompany(structured.company);
      if (typeof structured.role === "string") setRole(structured.role);
      setMode("paste");
      setMessage("截图已识别为下方正文，请确认后点击保存。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "截图识别失败");
    } finally {
      setBusy(false);
    }
  }

  const canSave = mode === "paste" ? text.trim().length >= 50 : mode === "link" ? url.trim().length > 0 : false;

  return (
    <PaperCard padding="md" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Save size={18} className="text-[var(--color-primary)]" />
        <p className="font-medium text-sm text-[var(--color-text)]">只保存 JD，不评估</p>
        <span className="text-xs text-[var(--color-muted)]">进入 JD 库，不生成报告</span>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        {([
          ["paste", "粘贴文本"],
          ["link", "链接"],
          ["image", "截图 OCR"],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => { setMode(value); setError(""); setMessage(""); }}
            className={`rounded-full border px-3 py-1 ${mode === value ? "border-[var(--color-primary)] text-[var(--color-primary)]" : "border-[var(--color-border)] text-[var(--color-muted)]"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "paste" && (
        <>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={5}
            placeholder="粘贴完整 JD（至少 50 字）"
            className="w-full rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm"
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <input value={company} onChange={(event) => setCompany(event.target.value)} placeholder="公司（可选，自动识别）" className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm" />
            <input value={role} onChange={(event) => setRole(event.target.value)} placeholder="岗位（可选，自动识别）" className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm" />
          </div>
          <WarmButton variant="soft" size="sm" disabled={busy || !canSave} onClick={() => { void save({ body: text, company, role, sourceType: "paste" }); }}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} 仅保存到 JD 库
          </WarmButton>
        </>
      )}

      {mode === "link" && (
        <>
          <div className="flex items-center gap-2">
            <Link2 size={14} className="text-[var(--color-muted)]" />
            <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://…（公开 JD 链接）" className="flex-1 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm" />
          </div>
          <WarmButton variant="soft" size="sm" disabled={busy || !canSave} onClick={() => { void save({ url, sourceType: "url" }); }}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} 抓取并仅保存
          </WarmButton>
        </>
      )}

      {mode === "image" && (
        <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--color-muted)]">
          <Upload size={14} />
          <span>选择 JD 截图（PNG/JPG/WebP）</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleImage(file);
            }}
          />
        </label>
      )}

      {busy && <p className="text-xs text-[var(--color-muted)]">处理中…</p>}
      {message && <p className="text-xs text-emerald-600">{message}</p>}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </PaperCard>
  );
}
